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
  /** Same keys as exactSet, mapped to the local track that produced the key. */
  exactMap: Map<string, LocalTrack>;
  /** Same keys as coreSet, mapped to every local track with the key, in input order. */
  coreMap: Map<string, IndexedLocalTrack[]>;
  normalized: IndexedLocalTrack[];
}

// ---- Constants ----

export const FUZZY_MATCH_THRESHOLD = 85;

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
 * Order local files that share a core title for a track with mix `trackMix`: the most alike mix
 * name first, then an original before other mixes, then input order.
 */
function rankByMix(locals: IndexedLocalTrack[], trackMix: string[]): LocalTrack[] {
  return locals
    .map((local, order) => ({ local, order, score: mixSimilarity(trackMix, local.mix) }))
    .sort((a, b) =>
      b.score - a.score ||
      Number(a.local.mix.length > 0) - Number(b.local.mix.length > 0) ||
      a.order - b.order
    )
    .map(({ local }) => local.track);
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

  // The normalized fields build the same keys as exactSet and coreSet. When two local files
  // share an exact key, the first one in input order wins, so the same input always yields the
  // same matchedLocalTrack. A core key keeps every file, for matchAgainstIndex to rank by mix.
  const exactMap = new Map<string, LocalTrack>();
  const coreMap = new Map<string, IndexedLocalTrack[]>();
  for (const local of normalized) {
    const exactKey = `${local.title}_${local.artist}`;
    const coreKey = `${local.coreTitle}_${local.artist}`;
    if (!exactMap.has(exactKey)) exactMap.set(exactKey, local.track);
    const sameCore = coreMap.get(coreKey);
    if (sameCore) sameCore.push(local);
    else coreMap.set(coreKey, [local]);
  }

  return { exactSet, coreSet, exactMap, coreMap, normalized };
}

/** The fields the engine matches on. Spotify likes and vinyl tracks both have them. */
export interface MatchableTrack {
  title: string | null;
  artist: string | null;
  primary_artist?: string | null;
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
 */
export function matchAgainstIndex(track: MatchableTrack, localIndex: LocalIndex): EngineMatch {
  const title = normalize(track.title);
  const coreTitle = extractCoreTitle(track.title);
  const artist = normalizeArtist(track.primary_artist || track.artist);

  const base = { normalizedTitle: title, normalizedArtist: artist };

  const sameCore = localIndex.coreMap.get(`${coreTitle}_${artist}`);
  const coreTitleMatches = sameCore ? rankByMix(sameCore, mixWords(track.title, coreTitle)) : undefined;

  // Tier 1: Exact match on full title + artist
  const exactMatch = localIndex.exactMap.get(`${title}_${artist}`);
  if (exactMatch) {
    return { ...base, matched: true, tier: 1, matchedLocalTrack: exactMatch, ...(coreTitleMatches ? { coreTitleMatches } : {}) };
  }

  // Tier 2: Core title match (without mix/version) + artist. The closest mix name wins.
  if (coreTitleMatches) {
    return { ...base, matched: true, tier: 2, matchedLocalTrack: coreTitleMatches[0], coreTitleMatches };
  }

  // Tier 2b: Cross-compare — full title vs local core title (or vice versa).
  // Handles cases where one side includes mix info that the other stripped.
  // E.g., Spotify "Zombie (THEMBA's Herd Mix)" vs local core "zombie thembas herd mix"
  for (const local of localIndex.normalized) {
    if (local.artist !== artist) continue;
    if (title === local.coreTitle || coreTitle === local.title) {
      return { ...base, matched: true, tier: 2, matchedLocalTrack: local.track };
    }
  }

  // Tier 3: Fuzzy matching. The first local track over the threshold wins.
  for (const local of localIndex.normalized) {
    if (local.artist !== artist) continue;

    const titleSim = calculateSimilarity(local.title, title);
    const coreSim = calculateSimilarity(local.coreTitle, coreTitle);

    if (titleSim >= FUZZY_MATCH_THRESHOLD || coreSim >= FUZZY_MATCH_THRESHOLD) {
      return {
        ...base,
        matched: true,
        tier: 3,
        matchedLocalTrack: local.track,
        similarity: Math.max(titleSim, coreSim),
        normalizedLocalTitle: local.title,
        normalizedLocalArtist: local.artist,
      };
    }
  }

  // No match
  return { ...base, matched: false, tier: null };
}

/**
 * Match a single Spotify track against a local index.
 * Returns detailed result about which tier matched and why.
 */
export function matchTrack(
  spotifyTrack: SpotifyTrack,
  localIndex: LocalIndex
): MatchResult {
  const { normalizedTitle, normalizedArtist, ...match } = matchAgainstIndex(spotifyTrack, localIndex);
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
