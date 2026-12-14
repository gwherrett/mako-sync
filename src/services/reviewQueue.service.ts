import {
  TrackMatchingService,
  type GenreArtistPair,
  type StyleArtistPair,
} from './trackMatching.service';
import type { LocalTrack } from './trackMatchingEngine';
import {
  ManualMatchService,
  type AutoConfirmedMatch,
  type ConfirmedMissingTrack,
  type ReviewItem,
} from './manualMatch.service';
import {
  VinylMatchService,
  type VinylAutoConfirmedMatch,
  type VinylConfirmedMissingTrack,
  type VinylNotWantedTrack,
  type VinylReviewItem,
  type VinylTrackRef,
} from './vinylMatch.service';
import type { ConfirmMatchOptions, ConfirmMissingOptions, RejectCandidateOptions } from './reviewDecisions';

/**
 * One review queue across sources (docs/plans/vinyl-review-matches.md, decisions 1, 4 and 5).
 * Every row carries its `source`, and each write goes to that source's decision table.
 * Decisions stay per source track: a Spotify like and a record track are never merged.
 */

/** Where a track in the review queue comes from. */
export type TrackSource = 'spotify' | 'vinyl';

/** The source filter: one source, or both. */
export type SourceFilter = 'all' | TrackSource;

export interface ReviewQueueFilters {
  /** Default 'all'. */
  source?: SourceFilter;
  /** A supergenre, the SuperDJ sentinel, or 'all'. Applies to both sources. */
  superGenre?: string;
  /** Spotify's artist or the record artist, or 'all'. Applies to both sources. */
  artist?: string;
  /** A Spotify genre. Used only when `source` is 'spotify' (decision 4). */
  genre?: string;
  /** A Discogs style. Used only when `source` is 'vinyl' (decision 4). */
  style?: string;
}

type Tagged<T, K extends TrackSource> = T & { source: K };

export type QueueAutoConfirmed = Tagged<AutoConfirmedMatch, 'spotify'> | Tagged<VinylAutoConfirmedMatch, 'vinyl'>;
export type QueueReviewItem = Tagged<ReviewItem, 'spotify'> | Tagged<VinylReviewItem, 'vinyl'>;
export type QueueConfirmedMissing =
  | Tagged<ConfirmedMissingTrack, 'spotify'>
  | Tagged<VinylConfirmedMissingTrack, 'vinyl'>;
/** Only vinyl tracks can be not wanted (MAK-239): a liked song is one you want. */
export type QueueNotWanted = Tagged<VinylNotWantedTrack, 'vinyl'>;

export interface ReviewQueue {
  autoConfirmed: QueueAutoConfirmed[];
  toReview: QueueReviewItem[];
  confirmedMissing: QueueConfirmedMissing[];
  /** Vinyl tracks the person doesn't want locally. Never missing, exported or pushed. */
  notWanted: QueueNotWanted[];
  /** Every local track the user has, for search-and-pick. */
  localTracks: LocalTrack[];
}

/** Rows written by auto-confirm, per source. A source the filter left out wrote 0. */
export type AutoConfirmCounts = Record<TrackSource, number>;

/** What a write needs to name a track in its own source's table. */
export type QueueTrackRef =
  | { source: 'spotify'; spotifyLikedId: string }
  | { source: 'vinyl'; vinylTrack: VinylTrackRef };

/** A decision row in its source's table. */
export interface QueueDecisionRef {
  source: TrackSource;
  trackMatchId: string;
}

/** The sources a filter loads. */
export function sourcesFor(source: SourceFilter = 'all'): TrackSource[] {
  return source === 'all' ? ['spotify', 'vinyl'] : [source];
}

/** The write reference for a queue row. */
export function queueTrackRef(row: QueueRow): QueueTrackRef {
  return row.source === 'spotify'
    ? { source: 'spotify', spotifyLikedId: row.spotifyTrack.id }
    : { source: 'vinyl', vinylTrack: row.vinylTrack };
}

/** A key for a track that is unique across sources. */
export function queueTrackKey(ref: QueueTrackRef): string {
  return ref.source === 'spotify'
    ? `spotify:${ref.spotifyLikedId}`
    : `vinyl:${ref.vinylTrack.recordId}:${ref.vinylTrack.trackIndex}`;
}

export interface QueueFilterOptions {
  /** Spotify genres. Empty unless the source filter is Spotify. */
  genres: string[];
  /** Discogs styles. Empty unless the source filter is Vinyl. */
  styles: string[];
  /** Artists from every source the filter loads, narrowed by the chosen genre or style. */
  artists: string[];
}

function sortedDistinct(values: (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v))].sort();
}

/**
 * The filter select options for a source filter, from the (genre, artist) pairs of liked songs
 * and the (style, artist) pairs of records within the chosen supergenre. Genre shows only for
 * Spotify and Style only for Vinyl; with All, the artists cover both sources (decision 4).
 */
export function queueFilterOptions(
  source: SourceFilter,
  genrePairs: GenreArtistPair[],
  stylePairs: StyleArtistPair[],
  { genre = 'all', style = 'all' }: { genre?: string; style?: string } = {}
): QueueFilterOptions {
  const sources = sourcesFor(source);
  const spotifyArtists = sources.includes('spotify')
    ? genrePairs.filter(p => source !== 'spotify' || genre === 'all' || p.genre === genre).map(p => p.artist)
    : [];
  const vinylArtists = sources.includes('vinyl')
    ? stylePairs.filter(p => source !== 'vinyl' || style === 'all' || p.style === style).map(p => p.artist)
    : [];
  return {
    genres: source === 'spotify' ? sortedDistinct(genrePairs.map(p => p.genre)) : [],
    styles: source === 'vinyl' ? sortedDistinct(stylePairs.map(p => p.style)) : [],
    artists: sortedDistinct([...spotifyArtists, ...vinylArtists]),
  };
}

function spotifyFilters({ source, superGenre, artist, genre }: ReviewQueueFilters) {
  return { superGenre, artist, genre: source === 'spotify' ? genre : undefined };
}

function vinylFilters({ source, superGenre, artist, style }: ReviewQueueFilters) {
  return { superGenre, artist, style: source === 'vinyl' ? style : undefined };
}

function tag<T extends object, K extends TrackSource>(source: K) {
  return (row: T): Tagged<T, K> => ({ ...row, source });
}

/** A row of any part of the queue, from either source. */
export type QueueRow = QueueReviewItem | QueueAutoConfirmed | QueueConfirmedMissing | QueueNotWanted;

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function artistAndTitle(row: QueueRow): [string, string] {
  return row.source === 'spotify'
    ? [row.spotifyTrack.artist, row.spotifyTrack.title]
    : [row.vinylTrack.recordArtist, row.vinylTrack.title];
}

/**
 * Rows from both sources, by artist then title, ignoring case and accents. Without this every
 * Spotify row would come before the first vinyl row, so a page of 50 would show one source only.
 * An artist's likes and record tracks also end up side by side. The sort is stable, so ties keep
 * Spotify first.
 */
export function mergeBySource<R extends QueueRow>(spotify: R[], vinyl: R[]): R[] {
  if (spotify.length === 0) return vinyl;
  if (vinyl.length === 0) return spotify;
  const keyed = [...spotify, ...vinyl].map(row => ({ row, key: artistAndTitle(row) }));
  keyed.sort((a, b) => collator.compare(a.key[0], b.key[0]) || collator.compare(a.key[1], b.key[1]));
  return keyed.map(({ row }) => row);
}

export class ReviewQueueService {
  /**
   * The review queue for the filters. One source keeps its own order; with both, rows are
   * merged by artist and title (`mergeBySource`). Local tracks are loaded once and shared.
   */
  static async getQueue(userId: string, filters: ReviewQueueFilters = {}): Promise<ReviewQueue> {
    const sources = sourcesFor(filters.source);
    const localTracks = await TrackMatchingService.fetchLocalTracks(userId);

    const [spotify, vinyl] = await Promise.all([
      sources.includes('spotify')
        ? ManualMatchService.getCandidatesForReview(userId, spotifyFilters(filters), localTracks)
        : null,
      sources.includes('vinyl')
        ? VinylMatchService.getCandidatesForReview(userId, vinylFilters(filters), localTracks)
        : null,
    ]);

    return {
      autoConfirmed: mergeBySource<QueueAutoConfirmed>(
        spotify?.autoConfirmed.map(tag<AutoConfirmedMatch, 'spotify'>('spotify')) ?? [],
        vinyl?.autoConfirmed.map(tag<VinylAutoConfirmedMatch, 'vinyl'>('vinyl')) ?? []
      ),
      toReview: mergeBySource<QueueReviewItem>(
        spotify?.toReview.map(tag<ReviewItem, 'spotify'>('spotify')) ?? [],
        vinyl?.toReview.map(tag<VinylReviewItem, 'vinyl'>('vinyl')) ?? []
      ),
      confirmedMissing: mergeBySource<QueueConfirmedMissing>(
        spotify?.confirmedMissing.map(tag<ConfirmedMissingTrack, 'spotify'>('spotify')) ?? [],
        vinyl?.confirmedMissing.map(tag<VinylConfirmedMissingTrack, 'vinyl'>('vinyl')) ?? []
      ),
      notWanted: vinyl?.notWanted.map(tag<VinylNotWantedTrack, 'vinyl'>('vinyl')) ?? [],
      localTracks,
    };
  }

  /** Auto-confirm Tier 1 results for every source the filter loads. Returns a count per source. */
  static async bulkAutoConfirmTier1(userId: string, filters: ReviewQueueFilters = {}): Promise<AutoConfirmCounts> {
    const sources = sourcesFor(filters.source);
    const localTracks = await TrackMatchingService.fetchLocalTracks(userId);

    // One source after the other, so the two batch writers don't compete for connections.
    const spotify = sources.includes('spotify')
      ? await ManualMatchService.bulkAutoConfirmTier1(userId, spotifyFilters(filters), localTracks)
      : 0;
    const vinyl = sources.includes('vinyl')
      ? await VinylMatchService.bulkAutoConfirmTier1(userId, vinylFilters(filters), localTracks)
      : 0;
    return { spotify, vinyl };
  }

  static confirmMatch(track: QueueTrackRef, mp3Id: string, options: ConfirmMatchOptions): Promise<string> {
    return track.source === 'spotify'
      ? ManualMatchService.confirmMatch(track.spotifyLikedId, mp3Id, options)
      : VinylMatchService.confirmMatch(track.vinylTrack, mp3Id, options);
  }

  static rejectCandidate(track: QueueTrackRef, mp3Id: string, options: RejectCandidateOptions): Promise<string> {
    return track.source === 'spotify'
      ? ManualMatchService.rejectCandidate(track.spotifyLikedId, mp3Id, options)
      : VinylMatchService.rejectCandidate(track.vinylTrack, mp3Id, options);
  }

  static confirmTrueMissing(track: QueueTrackRef, options?: ConfirmMissingOptions): Promise<string> {
    return track.source === 'spotify'
      ? ManualMatchService.confirmTrueMissing(track.spotifyLikedId, options)
      : VinylMatchService.confirmTrueMissing(track.vinylTrack, options);
  }

  /** Mark vinyl tracks as not wanted locally. Returns the new rows' ids, in the order given. */
  static markNotWanted(tracks: VinylTrackRef[]): Promise<string[]> {
    return VinylMatchService.markNotWanted(tracks);
  }

  static undoDecision({ source, trackMatchId }: QueueDecisionRef): Promise<void> {
    return source === 'spotify'
      ? ManualMatchService.undoDecision(trackMatchId)
      : VinylMatchService.undoDecision(trackMatchId);
  }
}
