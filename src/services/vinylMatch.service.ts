import { supabase } from '@/integrations/supabase/client';
import type { Tables, TablesInsert } from '@/integrations/supabase/types';
import {
  TrackMatchingService,
  fetchAllPages,
  flattenVinylRecords,
  matchVinylTracks,
  type VinylFlatTrack,
  type VinylMatchFilters,
  type VinylMatchResult,
} from './trackMatching.service';
import type { LocalTrack } from './trackMatchingEngine';
import {
  DB_BATCH_SIZE,
  TIER_MATCH_METHOD,
  groupDecisionsByKey,
  groupForReview,
  nowIso,
  tier1ToConfirm,
  timedWrite,
  trackReviewStatus,
  upsertInBatches,
  type AutoConfirmedOf,
  type ConfirmMatchOptions,
  type ConfirmMissingOptions,
  type ConfirmedMissingOf,
  type GroupInput,
  type NotWantedOf,
  type RejectCandidateOptions,
  type ReviewGroups,
  type ReviewItemOf,
  type TrackReviewStatus,
} from './reviewDecisions';
import type { PhysicalMediaRecord } from '@/types/discogs';

/**
 * Reads and writes review decisions for vinyl tracks in `vinyl_track_matches`
 * (docs/plans/vinyl-review-matches.md, decisions 2 and 3). Same rules as ManualMatchService:
 * the grouping lives in reviewDecisions.ts and is shared.
 *
 * A vinyl track is its record id plus `track_index`, the entry's index in the record's saved
 * tracklist, counted before side headings are skipped.
 */

export type VinylTrackMatchDecision = Tables<'vinyl_track_matches'>;
type VinylTrackMatchInsert = TablesInsert<'vinyl_track_matches'>;

/** What every vinyl review row carries. */
export interface VinylSubject {
  vinylTrack: VinylFlatTrack;
}

export type VinylAutoConfirmedMatch = AutoConfirmedOf<VinylSubject>;
export type VinylReviewItem = ReviewItemOf<VinylSubject>;
export type VinylConfirmedMissingTrack = ConfirmedMissingOf<VinylSubject>;
export type VinylNotWantedTrack = NotWantedOf<VinylSubject>;

export interface VinylReviewCandidates extends ReviewGroups<VinylSubject> {
  /** Every local track the user has, for search-and-pick. */
  localTracks: LocalTrack[];
}

/**
 * What a write needs to name a vinyl track. Position and title are copied onto the row for
 * display, and so a changed tracklist can be spotted.
 */
export type VinylTrackRef = Pick<VinylFlatTrack, 'recordId' | 'trackIndex' | 'position' | 'title'>;

/** One track on a record, with where it stands in review. */
export interface VinylTrackReview {
  vinylTrack: VinylFlatTrack;
  review: TrackReviewStatus;
}

/** The key a vinyl track's decisions are grouped under. */
export function vinylTrackKey(recordId: string, trackIndex: number): string {
  return `${recordId}:${trackIndex}`;
}

interface VinylReviewState {
  inputs: GroupInput<VinylSubject>[];
  localTracks: LocalTrack[];
  decisionsByTrack: Map<string, VinylTrackMatchDecision[]>;
}

/** Group a user's vinyl decisions by track, keeping only the tracks in `keys`. */
async function fetchVinylDecisions(
  userId: string,
  keys: Set<string>
): Promise<Map<string, VinylTrackMatchDecision[]>> {
  if (keys.size === 0) return new Map();

  // One paginated read, joined to physical_media for the user filter (as fetchDecisions does
  // for Spotify). RLS limits rows to the user's records too.
  const rows = await fetchAllPages<VinylTrackMatchDecision>(
    (from, to) =>
      supabase
        .from('vinyl_track_matches')
        .select(
          'id, physical_media_id, track_index, track_position, track_title, mp3_id, is_confirmed, match_method, match_confidence, matched_at, source, reviewed_at, failure_category, notes, not_wanted, physical_media!inner(user_id)'
        )
        .eq('physical_media.user_id', userId)
        .order('id')
        .range(from, to)
        .then(r => r),
    'fetch vinyl track matches'
  );

  return groupDecisionsByKey(rows, row => vinylTrackKey(row.physical_media_id, row.track_index), keys);
}

function toGroupInput(result: VinylMatchResult): GroupInput<VinylSubject> {
  const { vinylTrack } = result;
  return { subject: { vinylTrack }, key: vinylTrackKey(vinylTrack.recordId, vinylTrack.trackIndex), match: result };
}

async function loadVinylReviewState(
  userId: string,
  filters: VinylMatchFilters,
  localTracks?: LocalTrack[]
): Promise<VinylReviewState> {
  const { results, allLocalTracks } = await TrackMatchingService.getVinylMatchCandidates(userId, filters, localTracks);
  const inputs = results.map(toGroupInput);
  const decisionsByTrack = await fetchVinylDecisions(userId, new Set(inputs.map(input => input.key)));
  return { inputs, localTracks: allLocalTracks, decisionsByTrack };
}

/** The columns that name a vinyl track on a decision row. */
function trackColumns(track: VinylTrackRef) {
  return {
    physical_media_id: track.recordId,
    track_index: track.trackIndex,
    track_position: track.position,
    track_title: track.title,
  };
}

async function upsertVinylDecision(row: VinylTrackMatchInsert, label: string): Promise<string> {
  const { data, error } = await timedWrite(
    supabase
      .from('vinyl_track_matches')
      .upsert(row, { onConflict: 'physical_media_id,track_index,mp3_id' })
      .select('id')
      .single()
      .then(r => r),
    label
  );
  if (error) throw new Error(`Failed to ${label}: ${error.message}`);
  return data.id;
}

/**
 * Mark every unreviewed suggestion for a vinyl track as rejected, so "shown but not chosen" is
 * recorded without a reject click. `match_method` is left alone.
 */
async function rejectUnreviewedSuggestions(track: VinylTrackRef, reviewedAt: string): Promise<void> {
  const { error } = await timedWrite(
    supabase
      .from('vinyl_track_matches')
      .update({ is_confirmed: false, reviewed_at: reviewedAt })
      .eq('physical_media_id', track.recordId)
      .eq('track_index', track.trackIndex)
      .is('is_confirmed', null)
      .then(r => r),
    'reject unreviewed suggestions'
  );
  if (error) {
    throw new Error(`Saved the decision, but failed to reject the other suggestions: ${error.message}`);
  }
}

/** `rejectUnreviewedSuggestions` for several tracks on one record, in one update. */
async function rejectUnreviewedSuggestionsOn(
  recordId: string,
  trackIndexes: number[],
  reviewedAt: string
): Promise<void> {
  const { error } = await timedWrite(
    supabase
      .from('vinyl_track_matches')
      .update({ is_confirmed: false, reviewed_at: reviewedAt })
      .eq('physical_media_id', recordId)
      .in('track_index', trackIndexes)
      .is('is_confirmed', null)
      .then(r => r),
    'reject unreviewed suggestions'
  );
  if (error) {
    throw new Error(`Saved the decision, but failed to reject the other suggestions: ${error.message}`);
  }
}

/** Tracks grouped by record id, in the order they were given. */
function byRecord(tracks: VinylTrackRef[]): Map<string, VinylTrackRef[]> {
  const records = new Map<string, VinylTrackRef[]>();
  for (const track of tracks) {
    const onRecord = records.get(track.recordId);
    if (onRecord) onRecord.push(track);
    else records.set(track.recordId, [track]);
  }
  return records;
}

export class VinylMatchService {
  /**
   * Vinyl engine results for the filters, sorted into review groups using the decisions
   * already saved (see `groupForReview`). Pass `localTracks` to reuse a corpus already loaded.
   */
  static async getCandidatesForReview(
    userId: string,
    filters: VinylMatchFilters = {},
    localTracks?: LocalTrack[]
  ): Promise<VinylReviewCandidates> {
    const { inputs, localTracks: allLocalTracks, decisionsByTrack } =
      await loadVinylReviewState(userId, filters, localTracks);
    const groups = { ...groupForReview(inputs, decisionsByTrack), localTracks: allLocalTracks };
    console.log(
      `🧾 Vinyl review queue: ${groups.toReview.length} to review, ${groups.autoConfirmed.length} exact, ` +
      `${groups.confirmedMissing.length} confirmed missing, ${groups.notWanted.length} not wanted`
    );
    return groups;
  }

  /**
   * Save every vinyl Tier 1 result as a confirmed engine match, in batches of DB_BATCH_SIZE.
   * Skips tracks that already have a confirmed row, and pairs the person rejected.
   * Returns the number of rows written.
   */
  static async bulkAutoConfirmTier1(
    userId: string,
    filters: VinylMatchFilters = {},
    localTracks?: LocalTrack[]
  ): Promise<number> {
    const { inputs, decisionsByTrack } = await loadVinylReviewState(userId, filters, localTracks);

    const rows: VinylTrackMatchInsert[] = tier1ToConfirm(inputs, decisionsByTrack).map(({ input, mp3Id }) => ({
      ...trackColumns(input.subject.vinylTrack),
      mp3_id: mp3Id,
      is_confirmed: true,
      match_method: TIER_MATCH_METHOD[1],
      match_confidence: null,
      source: 'engine',
    }));

    await upsertInBatches(
      rows,
      batch =>
        supabase
          .from('vinyl_track_matches')
          .upsert(batch, { onConflict: 'physical_media_id,track_index,mp3_id' })
          .then(r => r),
      'auto-confirm vinyl Tier 1 matches'
    );

    console.log(`✅ Auto-confirmed ${rows.length} vinyl Tier 1 matches`);
    return rows.length;
  }

  /**
   * Where each track on one record stands in review: the engine's verdict against the local
   * files, with the record's saved decisions applied (the same rules as the review queue).
   * Side headings are skipped. Reads only this record's decisions.
   */
  static async getRecordReview(record: PhysicalMediaRecord, localTracks: LocalTrack[]): Promise<VinylTrackReview[]> {
    const results = matchVinylTracks(flattenVinylRecords([record]), localTracks);
    if (results.length === 0) return [];

    const rows = await fetchAllPages<VinylTrackMatchDecision>(
      (from, to) =>
        supabase
          .from('vinyl_track_matches')
          .select(
            'id, physical_media_id, track_index, track_position, track_title, mp3_id, is_confirmed, match_method, match_confidence, matched_at, source, reviewed_at, failure_category, notes, not_wanted'
          )
          .eq('physical_media_id', record.id)
          .order('id')
          .range(from, to)
          .then(r => r),
      'fetch record decisions'
    );
    const decisionsByIndex = groupDecisionsByKey(
      rows,
      row => String(row.track_index),
      new Set(results.map(result => String(result.vinylTrack.trackIndex)))
    );

    return results.map(result => ({
      vinylTrack: result.vinylTrack,
      review: trackReviewStatus(result, decisionsByIndex.get(String(result.vinylTrack.trackIndex)) ?? []),
    }));
  }

  /**
   * Confirm `mp3Id` as the local copy of a vinyl track, then reject the track's other
   * unreviewed suggestions. Fails if the track already has a confirmed row: undo that first.
   * Returns the confirmed row's id.
   */
  static async confirmMatch(
    track: VinylTrackRef,
    mp3Id: string,
    { method, confidence = null, source }: ConfirmMatchOptions
  ): Promise<string> {
    const reviewedAt = nowIso();
    const id = await upsertVinylDecision(
      {
        ...trackColumns(track),
        mp3_id: mp3Id,
        is_confirmed: true,
        match_method: method,
        match_confidence: confidence,
        source,
        reviewed_at: reviewedAt,
      },
      'confirm match'
    );
    await rejectUnreviewedSuggestions(track, reviewedAt);
    return id;
  }

  /** Record that `mp3Id` is not the local copy of a vinyl track. Returns the row's id. */
  static async rejectCandidate(
    track: VinylTrackRef,
    mp3Id: string,
    { method, failureCategory = null, notes = null }: RejectCandidateOptions
  ): Promise<string> {
    return upsertVinylDecision(
      {
        ...trackColumns(track),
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
   * Confirm that a vinyl track has no local copy, then reject the track's other unreviewed
   * suggestions. Fails if the track already has a confirmed row. Returns the new row's id.
   */
  static async confirmTrueMissing(
    track: VinylTrackRef,
    { failureCategory = null, notes = null }: ConfirmMissingOptions = {}
  ): Promise<string> {
    const reviewedAt = nowIso();
    // A plain insert: mp3_id is NULL, and NULLs never conflict on the unique constraint.
    const { data, error } = await timedWrite(
      supabase
        .from('vinyl_track_matches')
        .insert({
          ...trackColumns(track),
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

    await rejectUnreviewedSuggestions(track, reviewedAt);
    return data.id;
  }

  /**
   * Mark vinyl tracks as not wanted locally (MAK-239), then reject their other unreviewed
   * suggestions. One insert for every track, in batches of DB_BATCH_SIZE; fails if a track
   * already has a confirmed row. Returns the new rows' ids, in the order of `tracks`.
   */
  static async markNotWanted(tracks: VinylTrackRef[]): Promise<string[]> {
    if (tracks.length === 0) return [];
    const reviewedAt = nowIso();
    const ids: string[] = [];
    for (let i = 0; i < tracks.length; i += DB_BATCH_SIZE) {
      const batch = tracks.slice(i, i + DB_BATCH_SIZE);
      const { data, error } = await timedWrite(
        supabase
          .from('vinyl_track_matches')
          .insert(
            batch.map(track => ({
              ...trackColumns(track),
              mp3_id: null,
              is_confirmed: true,
              not_wanted: true,
              match_method: 'manual',
              source: 'human',
              reviewed_at: reviewedAt,
            }))
          )
          .select('id')
          .then(r => r),
        'mark not wanted'
      );
      if (error) throw new Error(`Failed to mark not wanted after ${i} tracks: ${error.message}`);
      // Postgres returns inserted rows in the order of the VALUES list.
      ids.push(...(data ?? []).map(row => row.id));
    }

    for (const [recordId, onRecord] of byRecord(tracks)) {
      await rejectUnreviewedSuggestionsOn(recordId, onRecord.map(track => track.trackIndex), reviewedAt);
    }
    return ids;
  }

  /**
   * Delete a decision a person made (any row with `reviewed_at` set), so the track goes back
   * to the queue. Tier 1 rows from `bulkAutoConfirmTier1` can't be undone: reject them instead.
   */
  static async undoDecision(decisionId: string): Promise<void> {
    const { error, count } = await timedWrite(
      supabase
        .from('vinyl_track_matches')
        .delete({ count: 'exact' })
        .eq('id', decisionId)
        .not('reviewed_at', 'is', null)
        .then(r => r),
      'undo decision'
    );
    if (error) throw new Error(`Failed to undo decision: ${error.message}`);
    if (count === 0) throw new Error(`No reviewed decision found with id ${decisionId}`);
  }
}
