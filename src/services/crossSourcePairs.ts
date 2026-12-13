import { normalize, normalizeArtist, type LocalTrack } from './trackMatchingEngine';
import { TIER_MATCH_METHOD, type ConfirmMatchOptions, type ConfirmMissingOptions, type RejectCandidateOptions } from './reviewDecisions';
import {
  queueTrackKey,
  queueTrackRef,
  type QueueDecisionRef,
  type QueueReviewItem,
  type QueueRow,
  type QueueTrackRef,
  type TrackSource,
} from './reviewQueue.service';

/**
 * Songs that are in both sources (docs/plans/vinyl-review-matches.md, decision 5).
 *
 * "Same song" means the same artist and the same full title, bracketed mix text included, after
 * the engine's `normalize()` and `normalizeArtist()`. That is the key the engine's exact tier
 * (Tier 1) matches on, so a core-title match doesn't count: "Plastic Dreams (Original 12″ Mix)"
 * on a record and "Plastic Dreams" on Spotify are different songs. Decisions stay per source
 * track; a pair is only used to mark rows, to apply one decision to both copies, and to push and
 * export the song once.
 */

export function otherSource(source: TrackSource): TrackSource {
  return source === 'spotify' ? 'vinyl' : 'spotify';
}

/**
 * The song a row is, as the engine's exact key. A Spotify like uses its primary artist, a record
 * track its record artist, as the engine does. Null when the title or the artist normalizes to
 * nothing, so two blank rows are never a pair.
 */
export function songKey(row: QueueRow): string | null {
  const [title, artist] =
    row.source === 'spotify'
      ? [row.spotifyTrack.title, row.spotifyTrack.primary_artist || row.spotifyTrack.artist]
      : [row.vinylTrack.title, row.vinylTrack.recordArtist];
  const normalizedTitle = normalize(title);
  const normalizedArtist = normalizeArtist(artist);
  return normalizedTitle && normalizedArtist ? `${normalizedTitle}_${normalizedArtist}` : null;
}

function rowKey(row: QueueRow): string {
  return queueTrackKey(queueTrackRef(row));
}

/** Rows grouped by song, split by source. Rows with no song key are left out. */
function bySong<R extends QueueRow>(rows: R[]): Map<string, Record<TrackSource, R[]>> {
  const songs = new Map<string, Record<TrackSource, R[]>>();
  for (const row of rows) {
    const key = songKey(row);
    if (!key) continue;
    let song = songs.get(key);
    if (!song) {
      song = { spotify: [], vinyl: [] };
      songs.set(key, song);
    }
    song[row.source].push(row);
  }
  return songs;
}

/**
 * For every row whose song is also in the other source, the other source's copies, by
 * `queueTrackKey`. Rows are only paired across sources: two likes of a song are not a pair.
 */
export function pairAcrossSources<R extends QueueRow>(rows: R[]): Map<string, R[]> {
  const pairs = new Map<string, R[]>();
  for (const { spotify, vinyl } of bySong(rows).values()) {
    if (spotify.length === 0 || vinyl.length === 0) continue;
    for (const row of spotify) pairs.set(rowKey(row), vinyl);
    for (const row of vinyl) pairs.set(rowKey(row), spotify);
  }
  return pairs;
}

/** A song to push or export once, with every source it came from. */
export interface FoldedTrack<R> {
  track: R;
  sources: TrackSource[];
}

/**
 * Fold each vinyl copy of a song into a Spotify copy, so the song is pushed and exported once.
 * Copies fold one to one, in order: a song liked once and on two records gives two entries, one
 * of them from both sources. The entry keeps the Spotify copy, which has an album and a genre,
 * in the Spotify copy's place. Everything else keeps its order.
 */
export function foldCrossSourceCopies<R extends QueueRow>(rows: R[]): FoldedTrack<R>[] {
  const folded = new Set<R>();
  const both = new Set<R>();
  for (const { spotify, vinyl } of bySong(rows).values()) {
    const pairs = Math.min(spotify.length, vinyl.length);
    for (let i = 0; i < pairs; i++) {
      both.add(spotify[i]);
      folded.add(vinyl[i]);
    }
  }
  return rows
    .filter(row => !folded.has(row))
    .map(row => ({ track: row, sources: both.has(row) ? ['spotify', 'vinyl'] : [row.source] }));
}

/** A decision a person makes on a review queue row. */
export type QueueDecision = { kind: 'file'; file: LocalTrack } | { kind: 'missing' };

/** The writes a decision needs, as the review queue hook offers them. */
export interface QueueDecisionWrites {
  confirmMatch: (variables: { track: QueueTrackRef; mp3Id: string; options: ConfirmMatchOptions }) => Promise<string>;
  rejectCandidate: (variables: { track: QueueTrackRef; mp3Id: string; options: RejectCandidateOptions }) => Promise<string>;
  confirmTrueMissing: (variables: { track: QueueTrackRef; options?: ConfirmMissingOptions }) => Promise<string>;
}

/**
 * Whether a decision can be saved on a row as it stands. A file the person already rejected for
 * the row can't be confirmed for it, so a decision made on one copy isn't applied to a copy that
 * rejected the same file.
 */
export function canApplyDecision(row: Pick<QueueReviewItem, 'rejectedMp3Ids'>, decision: QueueDecision): boolean {
  return decision.kind === 'missing' || !row.rejectedMp3Ids.includes(decision.file.id);
}

/**
 * Save a decision on one row, the way the row's own buttons do:
 * - the row's candidate file: confirmed, with the tier that suggested it.
 * - another file: the candidate (if any) is rejected first, so the row records which tier got it
 *   wrong, then the file is confirmed as a manual pick.
 * - missing: confirmed missing.
 * Returns the rows written, in the order Undo should delete them.
 */
export async function saveDecision(
  row: QueueReviewItem,
  decision: QueueDecision,
  writes: QueueDecisionWrites
): Promise<QueueDecisionRef[]> {
  const track = queueTrackRef(row);
  const refs = (ids: string[]) => ids.map(trackMatchId => ({ source: row.source, trackMatchId }));

  if (decision.kind === 'missing') return refs([await writes.confirmTrueMissing({ track })]);

  const { file } = decision;
  const { candidate, tier } = row;
  const candidateMethod = tier ? TIER_MATCH_METHOD[tier] : 'manual';
  if (candidate?.id === file.id) {
    return refs([
      await writes.confirmMatch({
        track,
        mp3Id: file.id,
        options: { method: candidateMethod, confidence: tier === 3 ? row.similarity ?? null : null, source: 'human' },
      }),
    ]);
  }

  const rejectedId = candidate
    ? await writes.rejectCandidate({ track, mp3Id: candidate.id, options: { method: candidateMethod } })
    : null;
  const confirmedId = await writes.confirmMatch({ track, mp3Id: file.id, options: { method: 'manual', source: 'human' } });
  // Undo deletes the confirm, then the reject.
  return refs(rejectedId ? [confirmedId, rejectedId] : [confirmedId]);
}

/**
 * Apply a decision already saved on one copy to the other source's copies. `copies` are the
 * copies still in the review queue; those the decision can't apply to are skipped. Returns the
 * rows written, then `saved` (the first copy's rows), so one Undo deletes the decision on every
 * copy.
 */
export async function applyDecisionToCopies(
  copies: QueueReviewItem[],
  decision: QueueDecision,
  saved: QueueDecisionRef[],
  writes: QueueDecisionWrites
): Promise<QueueDecisionRef[]> {
  const written: QueueDecisionRef[] = [];
  for (const copy of copies) {
    if (!canApplyDecision(copy, decision)) continue;
    written.push(...(await saveDecision(copy, decision, writes)));
  }
  return [...written, ...saved];
}
