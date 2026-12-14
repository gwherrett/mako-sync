import type { ReviewItem } from '@/services/manualMatch.service';
import {
  queueTrackKey,
  queueTrackRef,
  type QueueReviewItem,
  type QueueRow,
  type SourceFilter,
  type TrackSource,
} from '@/services/reviewQueue.service';
import {
  formatLength,
  lengthsMismatch,
  spotifyLengthSeconds,
  type LocalTrack,
} from '@/services/trackMatchingEngine';

export const SOURCE_LABEL: Record<TrackSource, string> = { spotify: 'Spotify', vinyl: 'Vinyl' };

/** The Source filter's options, in the order the select lists them. */
export const SOURCE_FILTER_OPTIONS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'spotify', label: SOURCE_LABEL.spotify },
  { value: 'vinyl', label: SOURCE_LABEL.vinyl },
];

/**
 * The Source filter a `?source=` value opens. Anything but `spotify` or `vinyl` opens All,
 * including `both` from links made before the Source filter replaced the Both button.
 */
export function parseSourceFilter(value: string | null): SourceFilter {
  return value === 'spotify' || value === 'vinyl' ? value : 'all';
}

/** How a queue row names its track, whichever source it comes from. */
export interface QueueRowDisplay {
  title: string;
  artist: string;
  /** Vinyl only: the track's position and the record title. */
  detail: string | null;
  /** Vinyl only: the record's cover. */
  coverImageUrl: string | null;
  /** The picker lists this artist's files first. */
  preferredArtist: string;
}

export function queueRowDisplay(row: QueueRow): QueueRowDisplay {
  if (row.source === 'spotify') {
    const { title, artist, primary_artist } = row.spotifyTrack;
    return { title, artist, detail: null, coverImageUrl: null, preferredArtist: primary_artist || artist };
  }
  const { title, recordArtist, recordTitle, position, coverImageUrl } = row.vinylTrack;
  return {
    title,
    artist: recordArtist,
    detail: [position, recordTitle].filter(Boolean).join(' · '),
    coverImageUrl,
    preferredArtist: recordArtist,
  };
}

/** A queue row's track length in seconds, or null when its source has none (MAK-242). */
export function queueRowLength(row: QueueRow): number | null {
  return row.source === 'spotify' ? spotifyLengthSeconds(row.spotifyTrack) : row.vinylTrack.durationSeconds ?? null;
}

/**
 * The warning on a candidate file whose length is far from the track's, such as
 * "Track 7:12, file 3:30", or null when the lengths are close or either is missing.
 */
export function lengthMismatchWarning(trackLength: number | null, fileLength: number | null | undefined): string | null {
  if (!lengthsMismatch(trackLength, fileLength)) return null;
  return `Track ${formatLength(trackLength)}, file ${formatLength(fileLength)}`;
}

/** A key for a queue row's track that is unique across sources. */
export function queueRowKey(row: QueueRow): string {
  return queueTrackKey(queueTrackRef(row));
}

/**
 * The other source a row's song is also in, or null (MAK-226). Built from the pairs the loaded
 * queue holds, so a row is marked only when its copy in the other source is loaded too.
 */
export type AlsoOn = (row: QueueRow) => TrackSource | null;

export function alsoOnFrom(pairs: ReadonlyMap<string, readonly { source: TrackSource }[]>): AlsoOn {
  return row => pairs.get(queueRowKey(row))?.[0]?.source ?? null;
}

/** The marker on a row whose song is also in the other source. */
export function alsoOnLabel(source: TrackSource): string {
  return source === 'vinyl' ? 'Also on vinyl' : 'Also on Spotify';
}

/** The toast button that applies a decision to the other source's copies of the song. */
export function applyToCopiesLabel(source: TrackSource, count: number): string {
  const name = source === 'vinyl' ? 'vinyl' : 'Spotify';
  return count === 1 ? `Apply to ${name} copy` : `Apply to ${count} ${name} copies`;
}

/** How many rows come from each source. */
export function countBySource(rows: { source: TrackSource }[]): Record<TrackSource, number> {
  const counts: Record<TrackSource, number> = { spotify: 0, vinyl: 0 };
  for (const row of rows) counts[row.source]++;
  return counts;
}

/**
 * The per-source counts for a card description, such as "40 Spotify · 17 Vinyl". Null when only
 * one source is loaded: the card's own total is then that source's count.
 */
export function sourceBreakdown(counts: Record<TrackSource, number>, sources: TrackSource[]): string | null {
  if (sources.length < 2) return null;
  return sources.map(source => `${counts[source]} ${SOURCE_LABEL[source]}`).join(' · ');
}

/** A vinyl row of the review queue. */
export type VinylQueueReviewItem = Extract<QueueReviewItem, { source: 'vinyl' }>;

/**
 * The tracks of one record still in the review queue, in tracklist order (MAK-240). The queue's
 * filters apply to a whole record (supergenre, style) or to its record artist, so a loaded queue
 * holds every one of a record's tracks that still needs a decision.
 */
export function recordTracksToReview(items: QueueReviewItem[], recordId: string): VinylQueueReviewItem[] {
  return items
    .filter((item): item is VinylQueueReviewItem => item.source === 'vinyl' && item.vinylTrack.recordId === recordId)
    .sort((a, b) => a.vinylTrack.trackIndex - b.vinylTrack.trackIndex);
}

/** How many tracks of each record are still in the review queue, by record id. */
export function toReviewCountByRecord(items: QueueReviewItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.source !== 'vinyl') continue;
    counts.set(item.vinylTrack.recordId, (counts.get(item.vinylTrack.recordId) ?? 0) + 1);
  }
  return counts;
}

/** The fewest tracks a record needs in the queue for Choose mixes to be offered. */
export const CHOOSE_MIXES_MIN_TRACKS = 2;

/** What a person can do on a review queue row. */
export type RowAction = 'confirm' | 'reject' | 'pick' | 'confirmMissing';

export interface TierBadge {
  label: string;
  /** Tailwind classes that give each tier its own look. Applied to the badge, not just computed. */
  className: string;
}

/** The most local files the picker lists at once. Typing narrows the list. */
export const PICKER_RESULT_LIMIT = 50;

/** Badge text and colour for a queue row: Core Title is neutral, Fuzzy is amber, No Match is muted. */
export function getTierBadge(item: Pick<ReviewItem, 'tier' | 'similarity'>): TierBadge {
  if (item.tier === 2) {
    // Not the `secondary` token: it is the theme's red, which would read as a warning.
    return { label: 'Core Title', className: 'border-transparent bg-muted text-foreground' };
  }
  if (item.tier === 3) {
    const percent = item.similarity !== undefined ? ` ${Math.round(item.similarity)}%` : '';
    return { label: `Fuzzy${percent}`, className: 'border-amber-500/50 bg-amber-500/10 text-amber-600' };
  }
  return { label: 'No Match', className: 'border-dashed bg-transparent text-muted-foreground' };
}

/**
 * The actions a row offers. A row with a candidate can confirm it, or reject it and pick
 * another file. A row with no candidate goes straight to the picker.
 */
export function getRowActions(item: Pick<ReviewItem, 'tier' | 'candidate'>): RowAction[] {
  return item.tier && item.candidate
    ? ['confirm', 'reject', 'confirmMissing']
    : ['pick', 'confirmMissing'];
}

/**
 * Split the queue: rows where the engine already found a potential match, and rows with no
 * candidate. Order within each group is kept.
 */
export function splitByCandidate<T extends Pick<ReviewItem, 'candidate'>>(
  items: T[]
): { potentialMatches: T[]; noCandidate: T[] } {
  const potentialMatches: T[] = [];
  const noCandidate: T[] = [];
  for (const item of items) (item.candidate ? potentialMatches : noCandidate).push(item);
  return { potentialMatches, noCandidate };
}


/**
 * The name a local file is shown by: its title tag. A file with no title tag falls back to its
 * file name (no folders, no extension), so it can still be told apart from other untagged files.
 */
export function localTrackTitle(track: Pick<LocalTrack, 'title' | 'file_path'>): string {
  if (track.title?.trim()) return track.title;
  const fileName = track.file_path.split(/[\\/]/).pop() ?? '';
  return fileName.replace(/\.[^.]+$/, '') || 'Untitled';
}

/** The file name is searched too: a file with wrong or empty tags can still be found by name. */
function searchText(track: LocalTrack): string {
  return `${track.title ?? ''} ${track.artist ?? ''} ${track.file_path}`.toLowerCase();
}

/**
 * Local files for the picker, searched by title, artist and file name. Every word typed must appear.
 * Files by `preferredArtist` come first, so with nothing typed the list opens on the most
 * likely picks. `excludeIds` drops files already rejected for this track.
 */
export function searchLocalTracks(
  localTracks: LocalTrack[],
  query: string,
  {
    excludeIds = [],
    preferredArtist = null,
    limit = PICKER_RESULT_LIMIT,
  }: { excludeIds?: Iterable<string>; preferredArtist?: string | null; limit?: number } = {}
): LocalTrack[] {
  const excluded = new Set(excludeIds);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const preferred = preferredArtist?.trim().toLowerCase() || null;

  const sameArtist: LocalTrack[] = [];
  const others: LocalTrack[] = [];
  for (const track of localTracks) {
    if (excluded.has(track.id)) continue;
    const text = searchText(track);
    if (!words.every(word => text.includes(word))) continue;

    const artist = (track.primary_artist || track.artist || '').toLowerCase();
    if (preferred && artist.includes(preferred)) sameArtist.push(track);
    else others.push(track);
  }

  return [...sameArtist, ...others].slice(0, limit);
}
