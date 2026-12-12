import { supabase } from '@/integrations/supabase/client';
import type { Tables, TablesInsert } from '@/integrations/supabase/types';
import {
  TrackMatchingService,
  fetchAllPages,
  type MatchCandidateFilters,
} from './trackMatching.service';
import type { LocalTrack, MatchResult, SpotifyTrack } from './trackMatchingEngine';
import {
  TIER_MATCH_METHOD,
  groupDecisionsByKey,
  groupForReview,
  nowIso,
  tier1ToConfirm,
  timedWrite,
  upsertInBatches,
  type AutoConfirmedOf,
  type ConfirmMatchOptions,
  type ConfirmMissingOptions,
  type ConfirmedMissingOf,
  type GroupInput,
  type RejectCandidateOptions,
  type ReviewGroups,
  type ReviewItemOf,
} from './reviewDecisions';

/**
 * Reads and writes manual match review decisions for Spotify tracks in `track_matches`
 * (docs/plans/manual-match-review.md, Part 1, Phase 3). The grouping rules and row semantics
 * are shared with vinyl, in reviewDecisions.ts.
 *
 * Every `spotifyLikedId` is `spotify_liked.id` (the uuid `track_matches.spotify_track_id`
 * points at), never Spotify's own `spotify_id`.
 */

export {
  DB_BATCH_SIZE,
  TIER_MATCH_METHOD,
  type ConfirmMatchOptions,
  type ConfirmMissingOptions,
  type MatchMethod,
  type MatchSource,
  type RejectCandidateOptions,
} from './reviewDecisions';

export type TrackMatchDecision = Tables<'track_matches'>;
type TrackMatchInsert = TablesInsert<'track_matches'>;

/** What every Spotify review row carries. */
export interface SpotifySubject {
  spotifyTrack: SpotifyTrack;
}

/** A Spotify Tier 1 result. */
export type AutoConfirmedMatch = AutoConfirmedOf<SpotifySubject>;

/** A Spotify track that still needs a decision. */
export type ReviewItem = ReviewItemOf<SpotifySubject>;

/** A Spotify track the person confirmed has no local copy. */
export type ConfirmedMissingTrack = ConfirmedMissingOf<SpotifySubject>;

export interface ReviewCandidates extends ReviewGroups<SpotifySubject> {
  /**
   * Every local track the user has, for search-and-pick. Not scoped to the filters like the
   * engine's candidates: a manual pick is most needed when the file's artist tag differs
   * from Spotify's, and that file is outside the artist-overlap scope.
   */
  localTracks: LocalTrack[];
}

/** Engine results for the filters, plus every decision already saved for those tracks. */
interface ReviewState {
  inputs: GroupInput<SpotifySubject>[];
  localTracks: LocalTrack[];
  decisionsByTrack: Map<string, TrackMatchDecision[]>;
}

/** Group a user's decisions by Spotify track, keeping only the tracks in `spotifyLikedIds`. */
async function fetchDecisions(
  userId: string,
  spotifyLikedIds: Set<string>
): Promise<Map<string, TrackMatchDecision[]>> {
  if (spotifyLikedIds.size === 0) return new Map();

  // One paginated read of the user's decisions. Filtering by id list instead would need one
  // request per few hundred ids to keep the URL short, which is slower for a full library.
  const rows = await fetchAllPages<TrackMatchDecision>(
    (from, to) =>
      supabase
        .from('track_matches')
        .select(
          'id, spotify_track_id, mp3_id, is_confirmed, match_method, match_confidence, matched_at, source, reviewed_at, failure_category, notes, spotify_liked!inner(user_id)'
        )
        .eq('spotify_liked.user_id', userId)
        .order('id')
        .range(from, to)
        .then(r => r),
    'fetch track matches'
  );

  return groupDecisionsByKey(rows, row => row.spotify_track_id, spotifyLikedIds);
}

function toGroupInput(result: MatchResult): GroupInput<SpotifySubject> {
  return { subject: { spotifyTrack: result.spotifyTrack }, key: result.spotifyTrack.id, match: result };
}

async function loadReviewState(
  userId: string,
  filters: MatchCandidateFilters,
  localTracks?: LocalTrack[]
): Promise<ReviewState> {
  const { results, allLocalTracks } = await TrackMatchingService.getMatchCandidates(userId, filters, localTracks);
  const decisionsByTrack = await fetchDecisions(
    userId,
    new Set(results.map(result => result.spotifyTrack.id))
  );
  return { inputs: results.map(toGroupInput), localTracks: allLocalTracks, decisionsByTrack };
}

async function upsertDecision(row: TrackMatchInsert, label: string): Promise<string> {
  const { data, error } = await timedWrite(
    supabase
      .from('track_matches')
      .upsert(row, { onConflict: 'spotify_track_id,mp3_id' })
      .select('id')
      .single()
      .then(r => r),
    label
  );
  if (error) throw new Error(`Failed to ${label}: ${error.message}`);
  return data.id;
}

/**
 * Mark every unreviewed suggestion for a track as rejected, so "shown but not chosen" is
 * recorded without a reject click. `match_method` is left alone: it records which tier made
 * the suggestion.
 */
async function rejectUnreviewedSuggestions(spotifyLikedId: string, reviewedAt: string): Promise<void> {
  const { error } = await timedWrite(
    supabase
      .from('track_matches')
      .update({ is_confirmed: false, reviewed_at: reviewedAt })
      .eq('spotify_track_id', spotifyLikedId)
      .is('is_confirmed', null)
      .then(r => r),
    'reject unreviewed suggestions'
  );
  if (error) {
    throw new Error(`Saved the decision, but failed to reject the other suggestions: ${error.message}`);
  }
}

export class ManualMatchService {
  /**
   * Engine results for the filters, sorted into review groups using the decisions already
   * saved (see `groupForReview` for the rules). Pass `localTracks` to reuse a corpus already
   * loaded.
   */
  static async getCandidatesForReview(
    userId: string,
    filters: MatchCandidateFilters = {},
    localTracks?: LocalTrack[]
  ): Promise<ReviewCandidates> {
    const { inputs, localTracks: allLocalTracks, decisionsByTrack } = await loadReviewState(userId, filters, localTracks);
    const groups = { ...groupForReview(inputs, decisionsByTrack), localTracks: allLocalTracks };
    console.log(
      `🧾 Review queue: ${groups.toReview.length} to review, ${groups.autoConfirmed.length} exact, ` +
      `${groups.confirmedMissing.length} confirmed missing`
    );
    return groups;
  }

  /**
   * Save every Tier 1 result as a confirmed engine match, in batches of DB_BATCH_SIZE.
   * Skips tracks that already have a confirmed row, and pairs the person rejected.
   * Returns the number of rows written.
   */
  static async bulkAutoConfirmTier1(
    userId: string,
    filters: MatchCandidateFilters = {},
    localTracks?: LocalTrack[]
  ): Promise<number> {
    const { inputs, decisionsByTrack } = await loadReviewState(userId, filters, localTracks);

    const rows: TrackMatchInsert[] = tier1ToConfirm(inputs, decisionsByTrack).map(({ input, mp3Id }) => ({
      spotify_track_id: input.key,
      mp3_id: mp3Id,
      is_confirmed: true,
      match_method: TIER_MATCH_METHOD[1],
      match_confidence: null,
      source: 'engine',
    }));

    await upsertInBatches(
      rows,
      batch => supabase.from('track_matches').upsert(batch, { onConflict: 'spotify_track_id,mp3_id' }).then(r => r),
      'auto-confirm Tier 1 matches'
    );

    console.log(`✅ Auto-confirmed ${rows.length} Tier 1 matches`);
    return rows.length;
  }

  /**
   * Confirm `mp3Id` as the local copy of a Spotify track, then reject the track's other
   * unreviewed suggestions. Fails if the track already has a confirmed row: undo that first.
   * Returns the confirmed row's id.
   */
  static async confirmMatch(
    spotifyLikedId: string,
    mp3Id: string,
    { method, confidence = null, source }: ConfirmMatchOptions
  ): Promise<string> {
    const reviewedAt = nowIso();
    const id = await upsertDecision(
      {
        spotify_track_id: spotifyLikedId,
        mp3_id: mp3Id,
        is_confirmed: true,
        match_method: method,
        match_confidence: confidence,
        source,
        reviewed_at: reviewedAt,
      },
      'confirm match'
    );
    await rejectUnreviewedSuggestions(spotifyLikedId, reviewedAt);
    return id;
  }

  /** Record that `mp3Id` is not the local copy of a Spotify track. Returns the row's id. */
  static async rejectCandidate(
    spotifyLikedId: string,
    mp3Id: string,
    { method, failureCategory = null, notes = null }: RejectCandidateOptions
  ): Promise<string> {
    return upsertDecision(
      {
        spotify_track_id: spotifyLikedId,
        mp3_id: mp3Id,
        is_confirmed: false,
        match_method: method,
        source: 'human',
        reviewed_at: nowIso(),
        failure_category: failureCategory,
        notes,
      },
      'reject candidate'
    );
  }

  /**
   * Confirm that a Spotify track has no local copy, then reject the track's other unreviewed
   * suggestions. Fails if the track already has a confirmed row. Returns the new row's id.
   */
  static async confirmTrueMissing(
    spotifyLikedId: string,
    { failureCategory = null, notes = null }: ConfirmMissingOptions = {}
  ): Promise<string> {
    const reviewedAt = nowIso();
    // A plain insert: mp3_id is NULL, and NULLs never conflict on (spotify_track_id, mp3_id).
    const { data, error } = await timedWrite(
      supabase
        .from('track_matches')
        .insert({
          spotify_track_id: spotifyLikedId,
          mp3_id: null,
          is_confirmed: true,
          match_method: 'manual',
          source: 'human',
          reviewed_at: reviewedAt,
          failure_category: failureCategory,
          notes,
        })
        .select('id')
        .single()
        .then(r => r),
      'confirm missing'
    );
    if (error) throw new Error(`Failed to confirm missing: ${error.message}`);

    await rejectUnreviewedSuggestions(spotifyLikedId, reviewedAt);
    return data.id;
  }

  /**
   * Delete a decision a person made (any row with `reviewed_at` set), so the track goes back
   * to the queue. Tier 1 rows from `bulkAutoConfirmTier1` can't be undone: reject them instead.
   */
  static async undoDecision(trackMatchId: string): Promise<void> {
    const { error, count } = await timedWrite(
      supabase
        .from('track_matches')
        .delete({ count: 'exact' })
        .eq('id', trackMatchId)
        .not('reviewed_at', 'is', null)
        .then(r => r),
      'undo decision'
    );
    if (error) throw new Error(`Failed to undo decision: ${error.message}`);
    if (count === 0) throw new Error(`No reviewed decision found with id ${trackMatchId}`);
  }
}
