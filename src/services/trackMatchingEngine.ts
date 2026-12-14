/**
 * Pure Track Matching Engine
 *
 * Stateless, IO-free matching logic extracted from TrackMatchingService.
 * Used by both the live matching service and the eval test suite.
 */

import { NormalizationService } from './normalization.service';

// ---- Types ----

export interface LocalTrack {
  id: string;
  title: string | null;
  artist: string | null;
  primary_artist: string | null;
  album: string | null;
  genre: string | null;
  file_path: string;
  /** The audio's length. Null or absent when the scan couldn't read it. */
  duration_seconds?: number | null;
}

export interface SpotifyTrack {
  /** `spotify_liked.id`, the row's uuid. */
  id: string;
  /** Spotify's own track id, which the Spotify Web API takes. */
  spotify_id: string;
  title: string;
  artist: string;
  primary_artist: string | null;
  album: string | null;
  genre: string | null;
  super_genre: string | null;
  super_genre_manual_override: boolean;
  /** The track's length from Spotify. Null or absent until a sync saves it (MAK-242). */
  duration_ms?: number | null;
}

export interface MatchResult {
  matched: boolean;
  /** Which tier matched (1=exact, 2=core title, 3=fuzzy), null if no match */
  tier: 1 | 2 | 3 | null;
  spotifyTrack: SpotifyTrack;
  matchedLocalTrack?: LocalTrack;
  /** Every local file with the same core title and artist, best mix first. See EngineMatch. */
  coreTitleMatches?: LocalTrack[];
  /** Similarity percentage for tier 3 matches */
  similarity?: number;
  normalizedSpotifyTitle: string;
  normalizedSpotifyArtist: string;
  normalizedLocalTitle?: string;
  normalizedLocalArtist?: string;
}

/** A local track with the normalized fields the engine matches on. */
export interface IndexedLocalTrack {
  track: LocalTrack;
  title: string;
  coreTitle: string;
  artist: string;
  /** The words of the mix name, from `mixWords`. Empty for an original. */
  mix: string[];
}

export interface LocalIndex {
  exactSet: Set<string>;
  coreSet: Set<string>;
  /** Same keys as exactSet, mapped to every local track with the key, in input order. */
  exactMap: Map<string, IndexedLocalTrack[]>;
  /** Same keys as coreSet, mapped to every local track with the key, in input order. */
  coreMap: Map<string, IndexedLocalTrack[]>;
  normalized: IndexedLocalTrack[];
}

// ---- Constants ----

export const FUZZY_MATCH_THRESHOLD = 85;

/**
 * Two lengths this close, in seconds, are taken to be the same recording. Spotify's length and a
 * file's differ by a second or two for the same master, more with silence padding.
 */
export const LENGTH_AGREES_SECONDS = 5;

/**
 * Two lengths further apart than this, in seconds, are flagged in Review: likely a different
 * mix or edit. Between this and LENGTH_AGREES_SECONDS a pair is neither preferred nor flagged.
 */
export const LENGTH_MISMATCH_SECONDS = 15;

// ---- Singleton normalization service ----

const normalizationService = new NormalizationService();

// ---- Pure functions ----

/**
 * Normalize a string for comparison using the full NormalizationService pipeline:
 * NFKC unicode normalization, diacritics removal, then strip remaining punctuation.
 */
export function normalize(str: string | null): string {
  if (!str) return '';
  // Use NormalizationService for NFKC + diacritics + punctuation unification
  let normalized = normalizationService.normalize(str);
  // Strip URL-like junk (e.g., "www.djsoundtop.com")
  normalized = normalized.replace(/\bwww\.\S+/gi, '');
  // Strip feat/ft/featuring clauses (e.g., "feat Palmer Brown", "feat. Ras Stimulant")
  normalized = normalized.replace(/\s+feat\.?\s+.*$/i, '');
  normalized = normalized.replace(/\s+ft\.?\s+.*$/i, '');
  normalized = normalized.replace(/\s+featuring\s+.*$/i, '');
  // Strip trailing standalone BPM numbers (e.g., " 131" at end after mix info)
  normalized = normalized.replace(/\s+\d{2,3}\s*$/, '');
  // Strip remaining punctuation for comparison keys (keep only word chars + spaces)
  normalized = normalized.replace(/[^\w\s]/g, '');
  return normalized.replace(/\s+/g, ' ').trim();
}

/** Extract core title without mix/version info */
export function extractCoreTitle(title: string | null): string {
  if (!title) return '';
  // Strip URL junk before version extraction so it doesn't pollute the core
  const cleaned = title.replace(/\bwww\.\S+/gi, '').trim();
  const { core } = normalizationService.extractVersionInfo(cleaned);
  // Also strip trailing "Original Mix" / "Extended Mix" that may remain unparenthesized
  const coreClean = core.replace(/\s+original\s+mix\s*$/i, '').replace(/\s+extended\s+mix\s*$/i, '').trim();
  let coreNormalized = normalize(coreClean);
  // Strip "radio edit" and remaster variants that appear without delimiters.
  // Delimited forms (parentheses/brackets/hyphen) are already handled by extractVersionInfo.
  coreNormalized = coreNormalized.replace(/\s+radio\s+edit$/, '').trim();
  coreNormalized = coreNormalized.replace(/\s+\d{4}\s+remaster(?:ed)?$/, '').trim();
  coreNormalized = coreNormalized.replace(/\s+remaster(?:ed)?(?:\s+\d{4})?$/, '').trim();
  return coreNormalized;
}

/**
 * Normalize an artist name: full normalization pipeline + strip "The " prefix.
 */
export function normalizeArtist(artist: string | null): string {
  if (!artist) return '';

  let normalized = normalize(artist);

  if (normalized.startsWith('the ')) {
    normalized = normalized.slice(4);
  }

  return normalized;
}

/**
 * Words that say a title is a mix without saying which one. "Original Mix" and "Album Version"
 * leave no words, so they rank as the original, the same as a title with no mix name.
 */
const GENERIC_MIX_WORDS = new Set(['original', 'album', 'mix', 'remix', 'version', 'edit']);

/**
 * The words of a title's mix name: the normalized title's words that aren't in its core title,
 * less the generic ones. "Gunman (Gun Groove Club Mix)" gives gun, groove, club.
 */
export function mixWords(title: string | null, coreTitle: string): string[] {
  const coreWords = new Set(coreTitle.split(' '));
  const words = normalize(title)
    .split(' ')
    .filter(word => word && !coreWords.has(word) && !GENERIC_MIX_WORDS.has(word));
  return [...new Set(words)];
}

/** How alike two mix names are, from 0 to 1: the share of their words they have in common. */
export function mixSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const bWords = new Set(b);
  const shared = a.filter(word => bWords.has(word)).length;
  return shared / (a.length + b.length - shared);
}

/**
 * Order local files that share a core title for a track with mix `trackMix` and length
 * `trackLength`: files whose length agrees with the track first, then the most alike mix name,
 * then an original before other mixes, then input order. Length comes first because it tells an
 * Extended Mix from a Radio Edit even when the tags don't name the mix (MAK-242).
 */
function rankByMix(locals: IndexedLocalTrack[], trackMix: string[], trackLength?: number | null): LocalTrack[] {
  return locals
    .map((local, order) => ({
      local,
      order,
      agrees: lengthsAgree(trackLength, local.track.duration_seconds),
      score: mixSimilarity(trackMix, local.mix),
    }))
    .sort((a, b) =>
      Number(b.agrees) - Number(a.agrees) ||
      b.score - a.score ||
      Number(a.local.mix.length > 0) - Number(b.local.mix.length > 0) ||
      a.order - b.order
    )
    .map(({ local }) => local.track);
}

/**
 * How far apart two lengths are, in seconds, or null when either is missing. A length of 0 is
 * treated as missing: a scan that couldn't read the audio can store it.
 */
export function lengthDifference(a: number | null | undefined, b: number | null | undefined): number | null {
  if (!a || !b) return null;
  return Math.abs(a - b);
}

/** Whether both lengths are known and within LENGTH_AGREES_SECONDS of each other. */
export function lengthsAgree(a: number | null | undefined, b: number | null | undefined): boolean {
  const difference = lengthDifference(a, b);
  return difference !== null && difference <= LENGTH_AGREES_SECONDS;
}

/** Whether both lengths are known and more than LENGTH_MISMATCH_SECONDS apart. */
export function lengthsMismatch(a: number | null | undefined, b: number | null | undefined): boolean {
  const difference = lengthDifference(a, b);
  return difference !== null && difference > LENGTH_MISMATCH_SECONDS;
}

/** A length in seconds as m:ss, or h:mm:ss from an hour. Null when the length is missing. */
export function formatLength(seconds: number | null | undefined): string | null {
  if (!seconds) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * The first local track whose length agrees with `length`, or else the first one. Input order
 * decides between equals, so the same input always gives the same pick.
 */
function preferAgreeingLength<T extends { track: LocalTrack }>(locals: T[], length: number | null | undefined): T {
  return locals.find(local => lengthsAgree(length, local.track.duration_seconds)) ?? locals[0];
}

/** Calculate Levenshtein distance between two strings */
export function levenshteinDistance(str1: string, str2: string): number {
  const matrix = [];
  const len1 = str1.length;
  const len2 = str2.length;

  for (let i = 0; i <= len2; i++) {
    matrix[i] = [i];
  }

  for (let j = 0; j <= len1; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= len2; i++) {
    for (let j = 1; j <= len1; j++) {
      if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }

  return matrix[len2][len1];
}

/** Calculate similarity percentage between two strings */
export function calculateSimilarity(str1: string, str2: string): number {
  const distance = levenshteinDistance(str1, str2);
  const maxLength = Math.max(str1.length, str2.length);
  return maxLength === 0 ? 100 : ((maxLength - distance) / maxLength) * 100;
}

/**
 * Strip artist-name prefix from a title if present.
 * Handles "Artist - Title" pattern where artist is embedded in the title field.
 */
function stripArtistPrefix(title: string | null, artist: string | null, rawArtist?: string | null): string {
  if (!title || !artist) return title || '';
  const titleLower = title.toLowerCase();
  // Try with the provided artist (may be primary_artist, already normalized)
  for (const a of [artist, rawArtist].filter(Boolean)) {
    const prefixPattern = a!.toLowerCase().trim() + ' - ';
    if (titleLower.startsWith(prefixPattern)) {
      return title.slice(prefixPattern.length).trim();
    }
  }
  return title;
}

/**
 * Build lookup structures from local tracks for efficient matching.
 */
export function buildLocalIndex(localTracks: LocalTrack[]): LocalIndex {
  const exactSet = new Set(
    localTracks.map(track => {
      const artist = track.primary_artist || track.artist;
      const title = stripArtistPrefix(track.title, artist, track.artist);
      return `${normalize(title)}_${normalizeArtist(artist)}`;
    })
  );

  const coreSet = new Set(
    localTracks.map(track => {
      const artist = track.primary_artist || track.artist;
      const title = stripArtistPrefix(track.title, artist, track.artist);
      return `${extractCoreTitle(title)}_${normalizeArtist(artist)}`;
    })
  );

  const normalized = localTracks.map((track): IndexedLocalTrack => {
    const artist = track.primary_artist || track.artist;
    const title = stripArtistPrefix(track.title, artist, track.artist);
    const coreTitle = extractCoreTitle(title);
    return {
      track,
      title: normalize(title),
      coreTitle,
      artist: normalizeArtist(artist),
      mix: mixWords(title, coreTitle),
    };
  });

  // The normalized fields build the same keys as exactSet and coreSet. Both maps keep every
  // file with a key, in input order, for matchAgainstIndex to choose between by length and mix.
  const exactMap = new Map<string, IndexedLocalTrack[]>();
  const coreMap = new Map<string, IndexedLocalTrack[]>();
  const add = (map: Map<string, IndexedLocalTrack[]>, key: string, local: IndexedLocalTrack) => {
    const same = map.get(key);
    if (same) same.push(local);
    else map.set(key, [local]);
  };
  for (const local of normalized) {
    add(exactMap, `${local.title}_${local.artist}`, local);
    add(coreMap, `${local.coreTitle}_${local.artist}`, local);
  }

  return { exactSet, coreSet, exactMap, coreMap, normalized };
}

/** The fields the engine matches on. Spotify likes and vinyl tracks both have them. */
export interface MatchableTrack {
  title: string | null;
  artist: string | null;
  primary_artist?: string | null;
  /** The track's length. Missing means the engine matches on title and artist alone. */
  duration_seconds?: number | null;
}

/** The engine's verdict for one track, whatever its source. */
export interface EngineMatch {
  matched: boolean;
  /** Which tier matched (1=exact, 2=core title, 3=fuzzy), null if no match */
  tier: 1 | 2 | 3 | null;
  matchedLocalTrack?: LocalTrack;
  /**
   * Every local file with the track's core title and artist, the most alike mix name first.
   * Set on Tier 1 results and on Tier 2 core-title results, where `matchedLocalTrack` is the
   * first of them. Review suggests the next one when the person rejects a file.
   */
  coreTitleMatches?: LocalTrack[];
  /** Similarity percentage for tier 3 matches */
  similarity?: number;
  normalizedTitle: string;
  normalizedArtist: string;
  normalizedLocalTitle?: string;
  normalizedLocalArtist?: string;
}

/**
 * Match one track against a local index: tier 1 exact, tier 2 core title (and 2b
 * cross-compare), tier 3 fuzzy. Every tier only pairs tracks by the same artist.
 *
 * Length never decides whether a track matches, only which file: within a tier, a file whose
 * length agrees with the track's is chosen over the others (MAK-242).
 */
export function matchAgainstIndex(track: MatchableTrack, localIndex: LocalIndex): EngineMatch {
  const title = normalize(track.title);
  const coreTitle = extractCoreTitle(track.title);
  const artist = normalizeArtist(track.primary_artist || track.artist);

  const length = track.duration_seconds;
  const base = { normalizedTitle: title, normalizedArtist: artist };

  const sameCore = localIndex.coreMap.get(`${coreTitle}_${artist}`);
  const coreTitleMatches = sameCore ? rankByMix(sameCore, mixWords(track.title, coreTitle), length) : undefined;

  // Tier 1: Exact match on full title + artist. Between files with the same title, one whose
  // length agrees wins, or else the first in input order.
  const sameTitle = localIndex.exactMap.get(`${title}_${artist}`);
  if (sameTitle) {
    const exactMatch = preferAgreeingLength(sameTitle, length).track;
    return { ...base, matched: true, tier: 1, matchedLocalTrack: exactMatch, ...(coreTitleMatches ? { coreTitleMatches } : {}) };
  }

  // Tier 2: Core title match (without mix/version) + artist. See rankByMix for the order.
  if (coreTitleMatches) {
    return { ...base, matched: true, tier: 2, matchedLocalTrack: coreTitleMatches[0], coreTitleMatches };
  }

  const sameArtist = localIndex.normalized.filter(local => local.artist === artist);

  // Tier 2b: Cross-compare — full title vs local core title (or vice versa).
  // Handles cases where one side includes mix info that the other stripped.
  // E.g., Spotify "Zombie (THEMBA's Herd Mix)" vs local core "zombie thembas herd mix"
  const crossMatches = sameArtist.filter(local => title === local.coreTitle || coreTitle === local.title);
  if (crossMatches.length > 0) {
    return { ...base, matched: true, tier: 2, matchedLocalTrack: preferAgreeingLength(crossMatches, length).track };
  }

  // Tier 3: Fuzzy matching. Of the local tracks over the threshold, the first whose length
  // agrees wins, or else the first.
  const fuzzyMatches: { track: LocalTrack; local: IndexedLocalTrack; similarity: number }[] = [];
  for (const local of sameArtist) {
    const titleSim = calculateSimilarity(local.title, title);
    const coreSim = calculateSimilarity(local.coreTitle, coreTitle);
    if (titleSim >= FUZZY_MATCH_THRESHOLD || coreSim >= FUZZY_MATCH_THRESHOLD) {
      fuzzyMatches.push({ track: local.track, local, similarity: Math.max(titleSim, coreSim) });
      // With no length to compare, the first is the pick: stop looking.
      if (!length || lengthsAgree(length, local.track.duration_seconds)) break;
    }
  }
  if (fuzzyMatches.length > 0) {
    const { local, similarity } = preferAgreeingLength(fuzzyMatches, length);
    return {
      ...base,
      matched: true,
      tier: 3,
      matchedLocalTrack: local.track,
      similarity,
      normalizedLocalTitle: local.title,
      normalizedLocalArtist: local.artist,
    };
  }

  // No match
  return { ...base, matched: false, tier: null };
}

/** A Spotify track's length in seconds, or null until a sync saves it. */
export function spotifyLengthSeconds(track: Pick<SpotifyTrack, 'duration_ms'>): number | null {
  return track.duration_ms ? track.duration_ms / 1000 : null;
}

/**
 * Match a single Spotify track against a local index.
 * Returns detailed result about which tier matched and why.
 */
export function matchTrack(
  spotifyTrack: SpotifyTrack,
  localIndex: LocalIndex
): MatchResult {
  const { normalizedTitle, normalizedArtist, ...match } = matchAgainstIndex(
    { ...spotifyTrack, duration_seconds: spotifyLengthSeconds(spotifyTrack) },
    localIndex
  );
  return {
    ...match,
    spotifyTrack,
    normalizedSpotifyTitle: normalizedTitle,
    normalizedSpotifyArtist: normalizedArtist,
  };
}

/**
 * Run matching for a batch of Spotify tracks against local tracks.
 * Pure function, no IO.
 */
export function findMissingTracksPure(
  spotifyTracks: SpotifyTrack[],
  localTracks: LocalTrack[]
): MatchResult[] {
  const localIndex = buildLocalIndex(localTracks);
  return spotifyTracks.map(st => matchTrack(st, localIndex));
}
