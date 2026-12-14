import { supabase } from '@/integrations/supabase/client';
import { withTimeout } from '@/utils/promiseUtils';
import {
  normalizeArtist,
  buildLocalIndex,
  findMissingTracksPure,
  matchAgainstIndex,
  type EngineMatch,
  type LocalTrack,
  type MatchResult,
  type SpotifyTrack,
} from './trackMatchingEngine';
import type { PhysicalMediaRecord } from '@/types/discogs';
import { applySuperGenreFilter } from '@/types/genreMapping';
import { isVinylTrack, parseTrackLength } from '@/utils/vinylTracklist';

// Supabase caps every response at 1000 rows, whatever .limit() asks for.
const PAGE_SIZE = 1000;
const PAGE_TIMEOUT_MS = 30000;

type PageResult<T> = { data: T[] | null; error: { message: string } | null };

/**
 * Fetch every row of a query, one PAGE_SIZE page at a time. `fetchPage` builds a fresh,
 * ordered query for each range, so pages don't overlap or skip rows.
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  label: string
): Promise<T[]> {
  const rows: T[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await withTimeout(
      Promise.resolve(fetchPage(offset, offset + PAGE_SIZE - 1)),
      PAGE_TIMEOUT_MS,
      `${label} page timed out`
    );

    if (error) {
      throw new Error(`Failed to ${label}: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    rows.push(...data);
    offset += data.length;
    if (data.length < PAGE_SIZE) break;
  }

  return rows;
}

/** The artist key the engine matches on, at every tier. */
function artistKey(track: { primary_artist: string | null; artist: string | null }): string {
  return normalizeArtist(track.primary_artist || track.artist);
}

export interface MatchCandidateFilters {
  superGenre?: string;
  genre?: string;
  artist?: string;
}

export interface MatchCandidates {
  /** One result per Spotify track in the filtered subset, matched and unmatched. */
  results: MatchResult[];
  /** Local tracks whose artist appears in the filtered Spotify subset. */
  localTracks: LocalTrack[];
  /** Every local track the user has, whatever its artist. */
  allLocalTracks: LocalTrack[];
}

/** A genre and an artist that appear together on at least one liked song. */
export interface GenreArtistPair {
  genre: string | null;
  artist: string;
}

/** A Discogs style and a record artist that appear together on at least one record. */
export interface StyleArtistPair {
  style: string | null;
  artist: string;
}

export interface VinylFlatTrack {
  recordId: string;
  recordTitle: string;
  recordArtist: string;
  /** The record's cover, for a thumbnail beside the track. */
  coverImageUrl: string | null;
  super_genre: string | null;
  position: string;
  title: string;
  /** The entry's index in the record's saved tracklist, counted before headings are skipped. */
  trackIndex: number;
  /** The track's length from Discogs, or null when the tracklist has none (MAK-242, MAK-243). */
  durationSeconds?: number | null;
}

export interface VinylGapRecord {
  record: PhysicalMediaRecord;
  missing: { position: string; title: string }[];
  matched: LocalTrack[];
}

/** Filters on the record a vinyl track is on. */
export interface VinylMatchFilters {
  /** A supergenre, the SuperDJ sentinel (DANCE_ALL_VALUE), or 'all'. */
  superGenre?: string;
  /** A Discogs style, or 'all'. */
  style?: string;
  /** The record artist, or 'all'. */
  artist?: string;
}

/** The engine's verdict for one vinyl track. */
export interface VinylMatchResult extends EngineMatch {
  vinylTrack: VinylFlatTrack;
}

export interface VinylMatchCandidates {
  /** The records in the filtered subset, with or without a missing track. */
  records: PhysicalMediaRecord[];
  /** One result per vinyl track in the filtered subset, matched and unmatched. */
  results: VinylMatchResult[];
  /** Every local track the user has, for the file picker. */
  allLocalTracks: LocalTrack[];
}

/** One row per track on each record. Side headings and index titles are skipped. */
export function flattenVinylRecords(records: PhysicalMediaRecord[]): VinylFlatTrack[] {
  const flat: VinylFlatTrack[] = [];
  for (const record of records) {
    (record.tracklist ?? []).forEach((track, trackIndex) => {
      if (!isVinylTrack(track)) return;
      flat.push({
        recordId: record.id,
        recordTitle: record.title,
        recordArtist: record.artist,
        coverImageUrl: record.cover_image_url ?? null,
        super_genre: record.super_genre ?? null,
        position: track.position,
        title: track.title,
        trackIndex,
        durationSeconds: parseTrackLength(track.duration),
      });
    });
  }
  return flat;
}

/**
 * Match vinyl tracks against local tracks with the shared engine. A vinyl track's artist is
 * its record's artist.
 *
 * Local tracks are narrowed to the vinyl tracks' artists before the index is built. The
 * engine only pairs same-artist tracks at every tier, and the narrowing keeps input order,
 * so it changes no result.
 */
export function matchVinylTracks(vinylTracks: VinylFlatTrack[], localTracks: LocalTrack[]): VinylMatchResult[] {
  const artists = new Set(vinylTracks.map(t => normalizeArtist(t.recordArtist)));
  const localIndex = buildLocalIndex(localTracks.filter(track => artists.has(artistKey(track))));
  return vinylTracks.map(vinylTrack => ({
    ...matchAgainstIndex(
      { title: vinylTrack.title, artist: vinylTrack.recordArtist, duration_seconds: vinylTrack.durationSeconds },
      localIndex
    ),
    vinylTrack,
  }));
}

/** Split vinyl results into the matched local files and the missing tracks. */
export function summarizeVinylMatches(results: VinylMatchResult[]): {
  matched: LocalTrack[];
  missing: { position: string; title: string }[];
} {
  const matched: LocalTrack[] = [];
  const missing: { position: string; title: string }[] = [];
  for (const result of results) {
    if (result.matched && result.matchedLocalTrack) matched.push(result.matchedLocalTrack);
    else missing.push({ position: result.vinylTrack.position, title: result.vinylTrack.title });
  }
  return { matched, missing };
}

/** Group vinyl results by record, keeping only records with a missing track. */
export function groupVinylGaps(records: PhysicalMediaRecord[], results: VinylMatchResult[]): VinylGapRecord[] {
  const byRecord = new Map<string, VinylMatchResult[]>(records.map(r => [r.id, []]));
  for (const result of results) byRecord.get(result.vinylTrack.recordId)?.push(result);
  return records
    .map(record => ({ record, ...summarizeVinylMatches(byRecord.get(record.id) ?? []) }))
    .filter(gap => gap.missing.length > 0);
}

// Debug mode - set to true to log detailed matching info for specific tracks
const DEBUG_MATCHING = true;
// Add artist/title substrings to debug specific tracks (case-insensitive)
const DEBUG_TRACKS: string[] = ['armando', 'disin'];

function shouldDebug(title: string | null, artist: string | null): boolean {
  if (!DEBUG_MATCHING || DEBUG_TRACKS.length === 0) return false;
  const combined = `${title || ''} ${artist || ''}`.toLowerCase();
  return DEBUG_TRACKS.some(term => combined.includes(term.toLowerCase()));
}

// Log the engine's verdict for the Spotify tracks named in DEBUG_TRACKS.
function logDebugResults(results: MatchResult[], localTracks: LocalTrack[]): void {
  for (const result of results) {
    const { spotifyTrack } = result;
    if (!shouldDebug(spotifyTrack.title, spotifyTrack.primary_artist || spotifyTrack.artist)) continue;

    console.log(`🔍 DEBUG: "${spotifyTrack.title}" by "${spotifyTrack.artist}"`);
    console.log(`     Normalized: "${result.normalizedSpotifyTitle}" / "${result.normalizedSpotifyArtist}"`);
    if (result.matched) {
      const similarity = result.similarity !== undefined ? ` (${result.similarity.toFixed(1)}%)` : '';
      console.log(`  ✅ Tier ${result.tier} match${similarity}: "${result.matchedLocalTrack?.title}" (${result.matchedLocalTrack?.file_path})`);
      continue;
    }

    const sameArtist = localTracks.filter(t => artistKey(t) === result.normalizedSpotifyArtist);
    console.log(`  🚫 MISSING. Local tracks by this artist: ${sameArtist.length}`);
    sameArtist.slice(0, 5).forEach(t => console.log(`     - "${t.title}"`));
  }
}

export class TrackMatchingService {

  // Fetch local tracks for user with pagination to handle large collections
  static async fetchLocalTracks(userId: string): Promise<LocalTrack[]> {
    const tracks = await fetchAllPages<LocalTrack>(
      (from, to) =>
        supabase
          .from('local_mp3s')
          .select('id, title, artist, primary_artist, album, genre, file_path, duration_seconds')
          .eq('user_id', userId)
          .order('id')
          .range(from, to)
          .then(r => r),
      'fetch local tracks'
    );

    console.log(`📀 Fetched ${tracks.length} local tracks for matching`);
    return tracks;
  }

  // Fetch Spotify tracks for user with optional cascading filters, with pagination
  static async fetchSpotifyTracks(
    userId: string,
    superGenreFilter?: string,
    genreFilter?: string,
    artistFilter?: string
  ): Promise<SpotifyTrack[]> {
    const buildQuery = () => {
      let query = supabase
        .from('spotify_liked')
        .select('id, spotify_id, title, artist, primary_artist, album, genre, super_genre, super_genre_manual_override, duration_ms')
        .eq('user_id', userId);

      // Apply cascading filters
      query = applySuperGenreFilter(query, superGenreFilter);
      if (genreFilter && genreFilter !== 'all') {
        query = query.eq('genre', genreFilter);
      }
      if (artistFilter && artistFilter !== 'all') {
        query = query.eq('artist', artistFilter);
      }
      return query;
    };

    const tracks = await fetchAllPages<SpotifyTrack>(
      (from, to) => buildQuery().order('id').range(from, to).then(r => r),
      'fetch Spotify tracks'
    );

    // Build filter description for logging
    const filterParts = [];
    if (superGenreFilter && superGenreFilter !== 'all') filterParts.push(`supergenre: ${superGenreFilter}`);
    if (genreFilter && genreFilter !== 'all') filterParts.push(`genre: ${genreFilter}`);
    if (artistFilter && artistFilter !== 'all') filterParts.push(`artist: ${artistFilter}`);
    const filterText = filterParts.length > 0 ? ` (${filterParts.join(', ')})` : '';
    console.log(`🎵 Fetched ${tracks.length} Spotify tracks for matching${filterText}`);
    return tracks;
  }

  /**
   * Match a filtered subset of Spotify tracks against the user's local files with the
   * shared engine. Returns every result, matched and unmatched.
   *
   * Local tracks are scoped by artist overlap with the Spotify subset (Decision 2 in
   * docs/plans/manual-match-review.md). The engine only matches same-artist pairs at every
   * tier, so the scoping drops no match.
   *
   * Pass `corpus` to reuse the local tracks already loaded (the combined review queue loads them once).
   */
  static async getMatchCandidates(
    userId: string,
    filters: MatchCandidateFilters = {},
    corpus?: LocalTrack[]
  ): Promise<MatchCandidates> {
    const [allLocalTracks, spotifyTracks] = await Promise.all([
      corpus ? Promise.resolve(corpus) : this.fetchLocalTracks(userId),
      this.fetchSpotifyTracks(userId, filters.superGenre, filters.genre, filters.artist),
    ]);

    const spotifyArtists = new Set(spotifyTracks.map(artistKey));
    const localTracks = allLocalTracks.filter(track => spotifyArtists.has(artistKey(track)));

    const results = findMissingTracksPure(spotifyTracks, localTracks);

    const tierCounts = { 1: 0, 2: 0, 3: 0 };
    let missing = 0;
    for (const result of results) {
      if (result.tier) tierCounts[result.tier]++;
      else missing++;
    }
    console.log(
      `🎯 Matched ${results.length} Spotify tracks against ${localTracks.length} of ${allLocalTracks.length} local tracks: ` +
      `tier 1: ${tierCounts[1]}, tier 2: ${tierCounts[2]}, tier 3: ${tierCounts[3]}, missing: ${missing}`
    );
    if (DEBUG_MATCHING) logDebugResults(results, localTracks);

    return { results, localTracks, allLocalTracks };
  }

  // Fetch vinyl records with tracklists, flattened to one row per track (side headings and
  // index titles skipped). Filters apply to the record: physical_media.super_genre (from the
  // Discogs genre map, MAK-134), a Discogs style, and the record artist.
  static async fetchVinylTracks(
    userId: string,
    filters: VinylMatchFilters = {}
  ): Promise<{ records: PhysicalMediaRecord[]; flat: VinylFlatTrack[] }> {
    const buildQuery = () => {
      let query = supabase
        .from('physical_media')
        .select('*')
        .eq('user_id', userId)
        .not('tracklist', 'is', null);

      query = applySuperGenreFilter(query, filters.superGenre);
      if (filters.style && filters.style !== 'all') {
        query = query.contains('styles', [filters.style]);
      }
      if (filters.artist && filters.artist !== 'all') {
        query = query.eq('artist', filters.artist);
      }
      return query;
    };

    const records = await fetchAllPages<PhysicalMediaRecord>(
      (from, to) => buildQuery().order('id').range(from, to).then(r => r as PageResult<PhysicalMediaRecord>),
      'fetch vinyl tracks'
    );
    const flat = flattenVinylRecords(records);

    console.log(`🎵 Fetched ${records.length} vinyl records → ${flat.length} flat tracks`);
    return { records, flat };
  }

  /**
   * Match a filtered subset of vinyl tracks against the user's local files with the shared
   * engine. Returns one result per vinyl track, matched and unmatched, with its tier,
   * similarity and candidate file, plus every local track for the file picker.
   *
   * Pass `localTracks` to reuse a corpus already loaded (the vinyl hooks share one query).
   */
  static async getVinylMatchCandidates(
    userId: string,
    filters: VinylMatchFilters = {},
    localTracks?: LocalTrack[]
  ): Promise<VinylMatchCandidates> {
    const [allLocalTracks, { records, flat }] = await Promise.all([
      localTracks ? Promise.resolve(localTracks) : this.fetchLocalTracks(userId),
      this.fetchVinylTracks(userId, filters),
    ]);

    const results = matchVinylTracks(flat, allLocalTracks);

    const tierCounts = { 1: 0, 2: 0, 3: 0 };
    let missing = 0;
    for (const result of results) {
      if (result.tier) tierCounts[result.tier]++;
      else missing++;
    }
    console.log(
      `🎯 Matched ${results.length} vinyl tracks against ${allLocalTracks.length} local tracks: ` +
      `tier 1: ${tierCounts[1]}, tier 2: ${tierCounts[2]}, tier 3: ${tierCounts[3]}, missing: ${missing}`
    );

    return { records, results, allLocalTracks };
  }

  // Fetch available super genres for filtering
  static async fetchSuperGenres(userId: string): Promise<string[]> {
    const { data, error } = await supabase
      .from('spotify_liked')
      .select('super_genre')
      .eq('user_id', userId)
      .not('super_genre', 'is', null)
      .limit(50000);

    if (error) {
      throw new Error(`Failed to fetch super genres: ${error.message}`);
    }

    const uniqueGenres = [...new Set(data?.map(item => item.super_genre).filter(Boolean) || [])];
    return uniqueGenres.sort();
  }

  /**
   * The distinct (genre, artist) pairs in a user's liked songs, within a supergenre filter.
   * One paginated read feeds both the Genre and the Artist filter selects, so picking a
   * genre narrows the artists without another request.
   */
  static async fetchGenreArtistPairs(userId: string, superGenreFilter?: string): Promise<GenreArtistPair[]> {
    const rows = await fetchAllPages<GenreArtistPair>(
      (from, to) =>
        applySuperGenreFilter(
          supabase.from('spotify_liked').select('genre, artist').eq('user_id', userId),
          superGenreFilter
        )
          .order('id')
          .range(from, to)
          .then(r => r),
      'fetch filter options'
    );

    const pairs = new Map<string, GenreArtistPair>();
    for (const { genre, artist } of rows) {
      pairs.set(JSON.stringify([genre, artist]), { genre, artist });
    }
    return [...pairs.values()];
  }

  /**
   * The distinct (style, artist) pairs on a user's records with tracklists, within a
   * supergenre filter. The vinyl counterpart of `fetchGenreArtistPairs`: one paginated read
   * feeds both the Style and the Artist filter selects. A record with no styles gives one
   * pair with `style: null`.
   */
  static async fetchStyleArtistPairs(userId: string, superGenreFilter?: string): Promise<StyleArtistPair[]> {
    type StyleArtistRow = { styles: string[] | null; artist: string };
    const rows = await fetchAllPages<StyleArtistRow>(
      (from, to) =>
        applySuperGenreFilter(
          supabase
            .from('physical_media')
            .select('styles, artist')
            .eq('user_id', userId)
            .not('tracklist', 'is', null),
          superGenreFilter
        )
          .order('id')
          .range(from, to)
          // physical_media is missing from the generated types, as in fetchVinylTracks.
          .then(r => r as PageResult<StyleArtistRow>),
      'fetch vinyl filter options'
    );

    const pairs = new Map<string, StyleArtistPair>();
    for (const { styles, artist } of rows) {
      for (const style of styles?.length ? styles : [null]) {
        pairs.set(JSON.stringify([style, artist]), { style, artist });
      }
    }
    return [...pairs.values()];
  }
}
