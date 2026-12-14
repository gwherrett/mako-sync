import { withTimeout } from '@/utils/promiseUtils';
import type { LocalTrack } from './trackMatchingEngine';

/**
 * Rules shared by every review source: how engine results and saved decisions sort into
 * review groups, and which Tier 1 results get auto-confirmed. Spotify decisions live in
 * `track_matches` (ManualMatchService) and vinyl decisions in `vinyl_track_matches`
 * (VinylMatchService); both tables use the same row semantics:
 *
 *   is_confirmed true  = confirmed match, or confirmed missing when mp3_id IS NULL
 *   is_confirmed false = rejected candidate
 *   is_confirmed null  = engine suggestion, not yet reviewed
 *
 * Vinyl rows add `not_wanted` (MAK-239): a confirmed row with no file and `not_wanted` true is a
 * track the person doesn't want locally. Spotify rows don't have the column.
 */

/** Rows per upsert. Bigger batches time out on large libraries (CLAUDE.md, Batch Processing). */
export const DB_BATCH_SIZE = 100;
const WRITE_TIMEOUT_MS = 30000;

/** The `match_method` values the review flow writes. */
export type MatchMethod = 'tier1_exact' | 'tier2_core' | 'tier3_fuzzy' | 'manual';

/** Who created a decision row. */
export type MatchSource = 'engine' | 'human';

/** The match_method for a result from each engine tier. */
export const TIER_MATCH_METHOD: Record<1 | 2 | 3, MatchMethod> = {
  1: 'tier1_exact',
  2: 'tier2_core',
  3: 'tier3_fuzzy',
};

export interface ConfirmMatchOptions {
  method: MatchMethod;
  /** Tier 3 similarity in percent. Leave out for other tiers and manual picks. */
  confidence?: number | null;
  source: MatchSource;
}

export interface RejectCandidateOptions {
  /** The tier that suggested the rejected file, so the row records which tier got it wrong. */
  method: MatchMethod;
  /** Why the engine got it wrong. Same vocabulary as `FailureCategory` in the eval fixtures. */
  failureCategory?: string | null;
  notes?: string | null;
}

export interface ConfirmMissingOptions {
  failureCategory?: string | null;
  notes?: string | null;
}

/** The columns of a decision row that grouping reads. Both decision tables have them. */
export interface ReviewDecision {
  id: string;
  mp3_id: string | null;
  is_confirmed: boolean | null;
  reviewed_at: string | null;
  failure_category: string | null;
  notes: string | null;
  /** Vinyl only. True on a confirmed row with no file: the person doesn't want the track. */
  not_wanted?: boolean | null;
  /** Which tier or action made the row. `tier1_exact` on a confirmed row means auto-confirm saved it. */
  match_method?: string | null;
}

/** The parts of the engine's verdict that grouping reads. */
export interface EngineVerdict {
  matched: boolean;
  tier: 1 | 2 | 3 | null;
  matchedLocalTrack?: LocalTrack;
  /** Every local file with the track's core title, best mix first: the next suggestions after a reject. */
  coreTitleMatches?: LocalTrack[];
  similarity?: number;
}

/**
 * One source track to group. `subject` holds the track (`{ spotifyTrack }` or `{ vinylTrack }`)
 * and is copied into whichever group row the track lands in. `key` finds its decisions.
 */
export interface GroupInput<S extends object> {
  subject: S;
  key: string;
  match: EngineVerdict;
}

/** A Tier 1 result. The engine is trusted at this tier, so it isn't queued for review. */
export type AutoConfirmedOf<S extends object> = S & {
  localTrack: LocalTrack;
  /** The confirmed row, or null until auto-confirm writes it. */
  trackMatchId: string | null;
};

/** A track that still needs a decision. */
export type ReviewItemOf<S extends object> = S & {
  /** The engine's suggestion. Null when the engine found none or the person rejected it. */
  candidate: LocalTrack | null;
  /** The tier that suggested `candidate`, or null when there is no candidate. */
  tier: 2 | 3 | null;
  /** Title similarity in percent, for Tier 3 candidates. */
  similarity?: number;
  /** Local files already rejected for this track, so a picker can leave them out. */
  rejectedMp3Ids: string[];
};

/** A track the person confirmed has no local copy. */
export type ConfirmedMissingOf<S extends object> = S & {
  /** The confirmed-missing row in the source's decision table. */
  trackMatchId: string;
  failureCategory: string | null;
  notes: string | null;
  reviewedAt: string | null;
};

/** A track the person doesn't want locally (vinyl only, MAK-239). */
export type NotWantedOf<S extends object> = S & {
  /** The not-wanted row in the source's decision table. */
  trackMatchId: string;
  reviewedAt: string | null;
};

export interface ReviewGroups<S extends object> {
  autoConfirmed: AutoConfirmedOf<S>[];
  toReview: ReviewItemOf<S>[];
  confirmedMissing: ConfirmedMissingOf<S>[];
  /** Always empty for Spotify, whose decisions can't be not wanted. */
  notWanted: NotWantedOf<S>[];
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Run a write with withTimeout. Pass the query already converted with `.then(r => r)`; its type
 * is PromiseLike, so it is wrapped in a real Promise here.
 */
export function timedWrite<T>(query: PromiseLike<T>, label: string): Promise<T> {
  return withTimeout(Promise.resolve(query), WRITE_TIMEOUT_MS, `${label} timed out`);
}

/** Group decision rows by track key, keeping only the keys in `keys`. */
export function groupDecisionsByKey<D>(
  rows: D[],
  keyOf: (row: D) => string,
  keys: Set<string>
): Map<string, D[]> {
  const byKey = new Map<string, D[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!keys.has(key)) continue;
    const decisions = byKey.get(key);
    if (decisions) decisions.push(row);
    else byKey.set(key, [row]);
  }
  return byKey;
}

function rejectedMp3Ids(decisions: ReviewDecision[]): Set<string> {
  const ids = new Set<string>();
  for (const decision of decisions) {
    if (decision.is_confirmed === false && decision.mp3_id) ids.add(decision.mp3_id);
  }
  return ids;
}

/** Where one track stands: the engine's verdict with the person's saved decisions applied. */
export type TrackReviewStatus =
  | {
      /** A confirmed match, saved or (for an unsaved Tier 1 result) not yet saved. */
      status: 'matched';
      mp3Id: string;
      /** The confirmed row, or null for a Tier 1 result auto-confirm hasn't written yet. */
      decisionId: string | null;
      /** The engine's Tier 1 file, when it is the matched file. Absent for a person's other pick. */
      tier1Track?: LocalTrack;
    }
  | {
      /** Confirmed as having no local copy. */
      status: 'confirmedMissing';
      decision: ReviewDecision;
    }
  | {
      /** Not wanted locally (vinyl only). Never missing, exported or pushed. */
      status: 'notWanted';
      decision: ReviewDecision;
    }
  | {
      /** Still needs a decision. */
      status: 'review';
      /** The engine's suggestion. Null when the engine found none or the person rejected it. */
      candidate: LocalTrack | null;
      tier: 2 | 3 | null;
      similarity?: number;
      rejectedMp3Ids: string[];
    };

/**
 * The engine's suggestion once rejected files are left out: its own file if that isn't rejected,
 * else the next file with the same core title (as a Tier 2 suggestion), else none.
 */
function openSuggestion(
  match: EngineVerdict,
  rejected: Set<string>
): { candidate: LocalTrack; tier: 1 | 2 | 3 } | null {
  if (!match.matched) return null;
  const engineCandidate = match.matchedLocalTrack;
  if (engineCandidate && match.tier && !rejected.has(engineCandidate.id)) {
    return { candidate: engineCandidate, tier: match.tier };
  }
  const next = match.coreTitleMatches?.find(file => !rejected.has(file.id));
  return next ? { candidate: next, tier: 2 } : null;
}

/**
 * The file a confirmed row shows as auto-confirmed, or undefined. That's the engine's Tier 1
 * pick when it is the confirmed file. For a row auto-confirm saved, it is also the saved file
 * when the engine now picks another one with the same title: it chooses between those by length
 * since MAK-242, so a sync that adds lengths can change its pick. The saved file is in
 * `coreTitleMatches`, which on a Tier 1 result lists every file with the same title.
 */
function autoConfirmedFile(match: EngineVerdict, confirmed: ReviewDecision): LocalTrack | undefined {
  if (match.tier !== 1) return undefined;
  if (match.matchedLocalTrack?.id === confirmed.mp3_id) return match.matchedLocalTrack;
  if (confirmed.match_method !== TIER_MATCH_METHOD[1]) return undefined;
  return match.coreTitleMatches?.find(file => file.id === confirmed.mp3_id);
}

/**
 * The one place the review rules live. A saved decision always wins over the engine: a
 * confirmed row decides the track, and a rejected pair is never suggested again; the next
 * file with the same core title is suggested instead. Only a Tier 1 result counts as matched
 * without a decision.
 */
export function trackReviewStatus(match: EngineVerdict, decisions: ReviewDecision[]): TrackReviewStatus {
  const confirmed = decisions.find(decision => decision.is_confirmed === true);
  if (confirmed) {
    if (confirmed.mp3_id === null) {
      return { status: confirmed.not_wanted ? 'notWanted' : 'confirmedMissing', decision: confirmed };
    }
    const tier1Track = autoConfirmedFile(match, confirmed);
    return { status: 'matched', mp3Id: confirmed.mp3_id, decisionId: confirmed.id, ...(tier1Track ? { tier1Track } : {}) };
  }

  const rejected = rejectedMp3Ids(decisions);
  const suggestion = openSuggestion(match, rejected);

  if (suggestion?.tier === 1) {
    return { status: 'matched', mp3Id: suggestion.candidate.id, decisionId: null, tier1Track: suggestion.candidate };
  }

  const tier = suggestion?.tier ?? null;
  return {
    status: 'review',
    candidate: suggestion?.candidate ?? null,
    tier,
    ...(tier === 3 && match.similarity !== undefined ? { similarity: match.similarity } : {}),
    rejectedMp3Ids: [...rejected],
  };
}

/**
 * Sort engine results into review groups, by `trackReviewStatus`:
 * - `autoConfirmed`: Tier 1 results, saved or not yet saved.
 * - `toReview`: Tier 2, Tier 3 and no-match results with no confirmed row. A rejected
 *   candidate is replaced by the next file with the same core title, or by no candidate when
 *   none is left.
 * - `confirmedMissing`: tracks confirmed as having no local copy.
 * - `notWanted`: tracks the person doesn't want locally (vinyl only).
 * A track whose confirmed row is a person's pick of another file is in none of the groups.
 */
export function groupForReview<S extends object>(
  inputs: GroupInput<S>[],
  decisionsByKey: Map<string, ReviewDecision[]>
): ReviewGroups<S> {
  const groups: ReviewGroups<S> = { autoConfirmed: [], toReview: [], confirmedMissing: [], notWanted: [] };

  for (const { subject, key, match } of inputs) {
    const review = trackReviewStatus(match, decisionsByKey.get(key) ?? []);

    if (review.status === 'confirmedMissing') {
      groups.confirmedMissing.push({
        ...subject,
        trackMatchId: review.decision.id,
        failureCategory: review.decision.failure_category,
        notes: review.decision.notes,
        reviewedAt: review.decision.reviewed_at,
      });
    } else if (review.status === 'notWanted') {
      groups.notWanted.push({ ...subject, trackMatchId: review.decision.id, reviewedAt: review.decision.reviewed_at });
    } else if (review.status === 'matched') {
      if (review.tier1Track) {
        groups.autoConfirmed.push({ ...subject, localTrack: review.tier1Track, trackMatchId: review.decisionId });
      }
    } else {
      const { status: _status, ...item } = review;
      groups.toReview.push({ ...subject, ...item });
    }
  }

  return groups;
}

/**
 * The Tier 1 results auto-confirm should save: every one whose track has no confirmed row
 * and whose file the person hasn't rejected.
 */
export function tier1ToConfirm<S extends object>(
  inputs: GroupInput<S>[],
  decisionsByKey: Map<string, ReviewDecision[]>
): { input: GroupInput<S>; mp3Id: string }[] {
  const toConfirm: { input: GroupInput<S>; mp3Id: string }[] = [];
  for (const input of inputs) {
    const review = trackReviewStatus(input.match, decisionsByKey.get(input.key) ?? []);
    if (review.status === 'matched' && review.decisionId === null) toConfirm.push({ input, mp3Id: review.mp3Id });
  }
  return toConfirm;
}

/** Upsert rows in batches of DB_BATCH_SIZE, failing with how many rows were already written. */
export async function upsertInBatches<R>(
  rows: R[],
  upsert: (batch: R[]) => PromiseLike<{ error: { message: string } | null }>,
  label: string
): Promise<void> {
  for (let i = 0; i < rows.length; i += DB_BATCH_SIZE) {
    const { error } = await timedWrite(upsert(rows.slice(i, i + DB_BATCH_SIZE)), `${label} batch`);
    if (error) throw new Error(`Failed to ${label} after ${i} rows: ${error.message}`);
  }
}
