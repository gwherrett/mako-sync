/**
 * Tests for trackMatchingEngine.ts
 *
 * Covers the pure functions used in the 3-tier matching pipeline:
 * normalize, extractCoreTitle, normalizeArtist, levenshteinDistance,
 * calculateSimilarity, buildLocalIndex, matchTrack, findMissingTracksPure
 */

import { describe, it, expect } from 'vitest';
import {
  normalize,
  extractCoreTitle,
  normalizeArtist,
  levenshteinDistance,
  calculateSimilarity,
  buildLocalIndex,
  matchTrack,
  matchAgainstIndex,
  mixWords,
  mixSimilarity,
  findMissingTracksPure,
  formatLength,
  lengthDifference,
  lengthsAgree,
  lengthsMismatch,
  spotifyLengthSeconds,
  FUZZY_MATCH_THRESHOLD,
  LENGTH_AGREES_SECONDS,
  LENGTH_MISMATCH_SECONDS,
  type LocalTrack,
  type SpotifyTrack,
} from '../trackMatchingEngine';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeLocal(overrides: Partial<LocalTrack> & { id: string }): LocalTrack {
  return {
    title: 'Test Track',
    artist: 'Test Artist',
    primary_artist: null,
    album: 'Test Album',
    genre: null,
    file_path: `/music/${overrides.id}.mp3`,
    ...overrides,
  };
}

function makeSpotify(overrides: Partial<SpotifyTrack> & { id: string }): SpotifyTrack {
  return {
    spotify_id: `sp-${overrides.id}`,
    super_genre_manual_override: false,
    title: 'Test Track',
    artist: 'Test Artist',
    primary_artist: null,
    album: 'Test Album',
    genre: null,
    super_genre: null,
    ...overrides,
  };
}

// ─── normalize ────────────────────────────────────────────────────────────────

describe('trackMatchingEngine – normalize()', () => {
  it('returns empty string for null', () => {
    expect(normalize(null)).toBe('');
  });

  it('lowercases text', () => {
    expect(normalize('HELLO WORLD')).toBe('hello world');
  });

  it('removes diacritics', () => {
    expect(normalize('Beyoncé')).toBe('beyonce');
    expect(normalize('Sigur Rós')).toBe('sigur ros');
  });

  it('strips feat. clause', () => {
    expect(normalize('Blue Monday feat. John Doe')).toBe('blue monday');
    expect(normalize('Blue Monday feat John Doe')).toBe('blue monday');
  });

  it('strips ft. clause', () => {
    expect(normalize('Song ft. Artist B')).toBe('song');
    expect(normalize('Song ft Artist B')).toBe('song');
  });

  it('strips featuring clause', () => {
    expect(normalize('Track featuring Vocalist')).toBe('track');
  });

  it('strips URL junk via extractCoreTitle (www.djsoundtop.com is stripped before normalization)', () => {
    // URL stripping in normalize() runs after punctuation unification converts dots to spaces,
    // so the www regex does not match at that stage. extractCoreTitle() strips URLs pre-normalization.
    const core = extractCoreTitle('Some Track www.djsoundtop.com');
    expect(core).not.toContain('djsoundtop');
    expect(core).toContain('some track');
  });

  it('strips trailing BPM numbers', () => {
    // Trailing 2-3 digit number after a space is stripped
    const result = normalize('Track Name 128');
    expect(result).not.toContain('128');
  });

  it('strips remaining punctuation, keeps word chars and spaces', () => {
    const result = normalize('Track! (Mix)');
    expect(result).not.toContain('!');
    expect(result).not.toContain('(');
  });

  it('collapses multiple spaces', () => {
    const result = normalize('Track   Name');
    expect(result).toBe('track name');
  });

  it('handles empty string', () => {
    expect(normalize('')).toBe('');
  });
});

// ─── extractCoreTitle ─────────────────────────────────────────────────────────

describe('trackMatchingEngine – extractCoreTitle()', () => {
  it('returns empty string for null', () => {
    expect(extractCoreTitle(null)).toBe('');
  });

  it('strips (Radio Edit) suffix', () => {
    const core = extractCoreTitle('Blue Monday (Radio Edit)');
    expect(core).not.toContain('radio edit');
    expect(core).toContain('blue monday');
  });

  it('strips (Extended Mix) suffix', () => {
    const core = extractCoreTitle('Losing My Religion (Extended Mix)');
    expect(core).not.toContain('extended mix');
  });

  it('strips "Original Mix" suffix when unparenthesized', () => {
    const core = extractCoreTitle('Track Name Original Mix');
    expect(core).not.toContain('original mix');
  });

  it('strips (Club Mix) suffix', () => {
    const core = extractCoreTitle('Energy (Club Mix)');
    expect(core).not.toContain('club mix');
  });

  it('preserves title when there is no version info', () => {
    const core = extractCoreTitle('Simple Song');
    expect(core).toBe('simple song');
  });

  it('strips URL junk before extracting version', () => {
    const core = extractCoreTitle('Track www.site.com (Radio Edit)');
    expect(core).not.toContain('www');
    expect(core).not.toContain('radio edit');
  });
});

// ─── normalizeArtist ──────────────────────────────────────────────────────────

describe('trackMatchingEngine – normalizeArtist()', () => {
  it('returns empty string for null', () => {
    expect(normalizeArtist(null)).toBe('');
  });

  it('strips "The " prefix', () => {
    expect(normalizeArtist('The Chemical Brothers')).toBe('chemical brothers');
  });

  it('does not strip "the" mid-name', () => {
    const result = normalizeArtist('Artists of the World');
    expect(result).toContain('the world');
  });

  it('lowercases artist name', () => {
    expect(normalizeArtist('DJ SHADOW')).toBe('dj shadow');
  });

  it('removes diacritics from artist name', () => {
    expect(normalizeArtist('Sigur Rós')).toBe('sigur ros');
  });

  it('handles artist name with no prefix', () => {
    expect(normalizeArtist('Aphex Twin')).toBe('aphex twin');
  });
});

// ─── levenshteinDistance ─────────────────────────────────────────────────────

describe('trackMatchingEngine – levenshteinDistance()', () => {
  it('returns 0 for identical strings', () => {
    expect(levenshteinDistance('hello', 'hello')).toBe(0);
  });

  it('returns length of string for empty other', () => {
    expect(levenshteinDistance('hello', '')).toBe(5);
    expect(levenshteinDistance('', 'hello')).toBe(5);
  });

  it('returns 0 for two empty strings', () => {
    expect(levenshteinDistance('', '')).toBe(0);
  });

  it('calculates single substitution', () => {
    expect(levenshteinDistance('cat', 'bat')).toBe(1);
  });

  it('calculates single insertion', () => {
    expect(levenshteinDistance('cat', 'cast')).toBe(1);
  });

  it('calculates single deletion', () => {
    expect(levenshteinDistance('cast', 'cat')).toBe(1);
  });

  it('is symmetric', () => {
    const d1 = levenshteinDistance('kitten', 'sitting');
    const d2 = levenshteinDistance('sitting', 'kitten');
    expect(d1).toBe(d2);
  });

  it('classic kitten→sitting distance is 3', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
  });
});

// ─── calculateSimilarity ─────────────────────────────────────────────────────

describe('trackMatchingEngine – calculateSimilarity()', () => {
  it('returns 100 for identical strings', () => {
    expect(calculateSimilarity('hello', 'hello')).toBe(100);
  });

  it('returns 100 for two empty strings', () => {
    expect(calculateSimilarity('', '')).toBe(100);
  });

  it('returns 0 for completely different strings of same length', () => {
    // 'abcd' vs 'wxyz' — 4 substitutions, maxLength 4
    expect(calculateSimilarity('abcd', 'wxyz')).toBe(0);
  });

  it('returns a value between 0 and 100 for partial match', () => {
    const sim = calculateSimilarity('hello', 'helo');
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(100);
  });

  it('returns >= FUZZY_MATCH_THRESHOLD for near-identical strings', () => {
    // One character difference in a long string
    const sim = calculateSimilarity('blue monday radio edit', 'blue monday radio ediy');
    expect(sim).toBeGreaterThanOrEqual(FUZZY_MATCH_THRESHOLD);
  });

  it('FUZZY_MATCH_THRESHOLD constant is 85', () => {
    expect(FUZZY_MATCH_THRESHOLD).toBe(85);
  });
});

// ─── buildLocalIndex ──────────────────────────────────────────────────────────

describe('trackMatchingEngine – buildLocalIndex()', () => {
  it('returns exactSet, coreSet, exactMap, coreMap, and normalized array', () => {
    const tracks = [makeLocal({ id: '1', title: 'Blue Monday', artist: 'New Order' })];
    const index = buildLocalIndex(tracks);
    expect(index.exactSet).toBeInstanceOf(Set);
    expect(index.coreSet).toBeInstanceOf(Set);
    expect(index.exactMap).toBeInstanceOf(Map);
    expect(index.coreMap).toBeInstanceOf(Map);
    expect(index.normalized).toHaveLength(1);
  });

  it('exactMap and coreMap have the same keys as exactSet and coreSet', () => {
    const tracks = [
      makeLocal({ id: '1', title: 'Blue Monday (Radio Edit)', artist: 'New Order' }),
      makeLocal({ id: '2', title: 'New Order - Ceremony', artist: 'New Order' }),
      makeLocal({ id: '3', title: 'Track', artist: 'Artist feat. Other', primary_artist: 'Artist' }),
    ];
    const index = buildLocalIndex(tracks);
    expect([...index.exactMap.keys()].sort()).toEqual([...index.exactSet].sort());
    expect([...index.coreMap.keys()].sort()).toEqual([...index.coreSet].sort());
  });

  it('exactSet contains normalized title_artist key', () => {
    const tracks = [makeLocal({ id: '1', title: 'Blue Monday', artist: 'New Order' })];
    const index = buildLocalIndex(tracks);
    // normalized: 'blue monday' + '_' + 'new order'
    expect(index.exactSet.has('blue monday_new order')).toBe(true);
  });

  it('coreSet strips mix version from title', () => {
    const tracks = [makeLocal({ id: '1', title: 'Blue Monday (Radio Edit)', artist: 'New Order' })];
    const index = buildLocalIndex(tracks);
    // Core title of 'Blue Monday (Radio Edit)' should be 'blue monday'
    expect(index.coreSet.has('blue monday_new order')).toBe(true);
  });

  it('uses primary_artist over artist when available', () => {
    const tracks = [makeLocal({ id: '1', title: 'Track', artist: 'Artist feat. Other', primary_artist: 'Artist' })];
    const index = buildLocalIndex(tracks);
    expect(index.exactSet.has('track_artist')).toBe(true);
  });

  it('handles empty track list', () => {
    const index = buildLocalIndex([]);
    expect(index.exactSet.size).toBe(0);
    expect(index.normalized).toHaveLength(0);
  });

  it('strips "Artist - " prefix from title before indexing', () => {
    const tracks = [makeLocal({ id: '1', title: 'New Order - Blue Monday', artist: 'New Order' })];
    const index = buildLocalIndex(tracks);
    // Should strip "New Order - " prefix
    expect(index.exactSet.has('blue monday_new order')).toBe(true);
  });
});

// ─── matchTrack ───────────────────────────────────────────────────────────────

describe('trackMatchingEngine – matchTrack() tier 1 (exact)', () => {
  it('matches identical title and artist (tier 1)', () => {
    const local = makeLocal({ id: '1', title: 'Blue Monday', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBe(1);
  });

  it('matches case-insensitively (tier 1)', () => {
    const local = makeLocal({ id: '1', title: 'BLUE MONDAY', artist: 'NEW ORDER' });
    const spotify = makeSpotify({ id: 'sp1', title: 'blue monday', artist: 'new order' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBe(1);
  });

  it('matches across diacritics (tier 1)', () => {
    const local = makeLocal({ id: '1', title: 'Beyonce Song', artist: 'Beyonce' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Beyoncé Song', artist: 'Beyoncé' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBe(1);
  });

  it('does not match when artist differs', () => {
    const local = makeLocal({ id: '1', title: 'Blue Monday', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'Wrong Artist' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(false);
  });

  it('returns normalizedSpotifyTitle and normalizedSpotifyArtist in result', () => {
    const local = makeLocal({ id: '1', title: 'Blue Monday', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.normalizedSpotifyTitle).toBe('blue monday');
    expect(result.normalizedSpotifyArtist).toBe('new order');
  });

  it('attaches the matched local file (tier 1)', () => {
    const decoy = makeLocal({ id: 'decoy', title: 'Ceremony', artist: 'New Order' });
    const target = makeLocal({ id: 'target', title: 'Blue Monday', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([decoy, target]);
    const result = matchTrack(spotify, index);
    expect(result.tier).toBe(1);
    expect(result.matchedLocalTrack?.id).toBe('target');
  });
});

describe('trackMatchingEngine – matchTrack() tier 2 (core title)', () => {
  it('matches when local has Radio Edit but Spotify does not (tier 2)', () => {
    const local = makeLocal({ id: '1', title: 'Blue Monday (Radio Edit)', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBe(2);
  });

  it('matches when Spotify has Extended Mix but local does not (tier 2)', () => {
    const local = makeLocal({ id: '1', title: 'Energy', artist: 'Artist' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Energy (Extended Mix)', artist: 'Artist' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBeLessThanOrEqual(2);
  });

  it('matches when Spotify title has (Deluxe Edition) but local does not (tier 2)', () => {
    const local = makeLocal({ id: '1', title: 'Song Title', artist: 'Artist' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Song Title (Deluxe Edition)', artist: 'Artist' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBeLessThanOrEqual(2);
  });

  it('matches when local title has (Deluxe Edition) but Spotify does not (tier 2)', () => {
    const local = makeLocal({ id: '1', title: 'Song Title (Deluxe Edition)', artist: 'Artist' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Song Title', artist: 'Artist' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBeLessThanOrEqual(2);
  });

  it('attaches the matched local file (tier 2)', () => {
    const decoy = makeLocal({ id: 'decoy', title: 'Ceremony', artist: 'New Order' });
    const target = makeLocal({ id: 'target', title: 'Blue Monday (Radio Edit)', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([decoy, target]);
    const result = matchTrack(spotify, index);
    expect(result.tier).toBe(2);
    expect(result.matchedLocalTrack?.id).toBe('target');
  });
});

describe('trackMatchingEngine – matchTrack() tier 2b (cross-compare)', () => {
  it('attaches the matched local file (tier 2b)', () => {
    // From eval-320: the local file has an extra "(Extended Mix)", so neither the full
    // titles nor the core titles agree, but Spotify's full title equals the local core title.
    const decoy = makeLocal({ id: 'decoy', title: 'Lady', artist: 'Themba' });
    const target = makeLocal({
      id: 'target',
      title: "Zombie (THEMBA's Herd Mix) (Extended Mix)",
      artist: 'Themba',
    });
    const spotify = makeSpotify({ id: 'sp1', title: "Zombie (THEMBA's Herd Mix)", artist: 'Themba' });
    const index = buildLocalIndex([decoy, target]);

    // Confirm Tier 1 and Tier 2 miss, so the match below comes from the 2b loop.
    const artist = normalizeArtist(spotify.artist);
    expect(index.exactMap.has(`${normalize(spotify.title)}_${artist}`)).toBe(false);
    expect(index.coreMap.has(`${extractCoreTitle(spotify.title)}_${artist}`)).toBe(false);

    const result = matchTrack(spotify, index);
    expect(result.tier).toBe(2);
    expect(result.matchedLocalTrack?.id).toBe('target');
  });
});

describe('trackMatchingEngine – matchTrack() tier 3 (fuzzy)', () => {
  it('fuzzy-matches near-identical titles (tier 3)', () => {
    // One character typo
    const local = makeLocal({ id: '1', title: 'Summertime Sadnees', artist: 'Lana Del Rey' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Summertime Sadness', artist: 'Lana Del Rey' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(true);
    expect(result.tier).toBe(3);
    expect(result.similarity).toBeDefined();
    expect(result.similarity!).toBeGreaterThanOrEqual(FUZZY_MATCH_THRESHOLD);
  });

  it('does not fuzzy-match when artist differs', () => {
    const local = makeLocal({ id: '1', title: 'Summertime Sadnees', artist: 'Wrong Artist' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Summertime Sadness', artist: 'Lana Del Rey' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(false);
  });

  it('attaches the matched local file (tier 3)', () => {
    const decoy = makeLocal({ id: 'decoy', title: 'Video Games', artist: 'Lana Del Rey' });
    const target = makeLocal({ id: 'target', title: 'Summertime Sadnees', artist: 'Lana Del Rey' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Summertime Sadness', artist: 'Lana Del Rey' });
    const index = buildLocalIndex([decoy, target]);
    const result = matchTrack(spotify, index);
    expect(result.tier).toBe(3);
    expect(result.matchedLocalTrack?.id).toBe('target');
  });
});

describe('trackMatchingEngine – matchTrack() duplicate keys', () => {
  it('picks the first local file in input order when two files share a key', () => {
    const fileA = makeLocal({ id: 'a', title: 'Blue Monday', artist: 'New Order' });
    const fileB = makeLocal({ id: 'b', title: 'Blue Monday', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });

    const resultAB = matchTrack(spotify, buildLocalIndex([fileA, fileB]));
    expect(resultAB.tier).toBe(1);
    expect(resultAB.matchedLocalTrack?.id).toBe('a');

    const resultBA = matchTrack(spotify, buildLocalIndex([fileB, fileA]));
    expect(resultBA.tier).toBe(1);
    expect(resultBA.matchedLocalTrack?.id).toBe('b');
  });

  it('picks the first local file in input order when two versions share a core key', () => {
    const radioEdit = makeLocal({ id: 'radio', title: 'Blue Monday (Radio Edit)', artist: 'New Order' });
    const extended = makeLocal({ id: 'extended', title: 'Blue Monday (Extended Mix)', artist: 'New Order' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });

    const result = matchTrack(spotify, buildLocalIndex([radioEdit, extended]));
    expect(result.tier).toBe(2);
    expect(result.matchedLocalTrack?.id).toBe('radio');

    const reversed = matchTrack(spotify, buildLocalIndex([extended, radioEdit]));
    expect(reversed.tier).toBe(2);
    expect(reversed.matchedLocalTrack?.id).toBe('extended');
  });
});

describe('trackMatchingEngine – core-title matches ranked by mix name (MAK-241)', () => {
  const clubMix = makeLocal({ id: 'club', title: 'Gunman (Gun Groove Club Mix)', artist: '187 Lockdown' });
  const original = makeLocal({ id: 'original', title: 'Gunman', artist: '187 Lockdown' });
  // Club mix first, so load order alone would suggest it.
  const index = buildLocalIndex([clubMix, original]);
  const match = (title: string) => matchAgainstIndex({ title, artist: '187 Lockdown' }, index);

  it('keeps every file with a core key', () => {
    expect(index.coreMap.get('gunman_187 lockdown')?.map(local => local.track.id)).toEqual(['club', 'original']);
  });

  it('suggests the original for an Original Mix, ahead of a club mix loaded first', () => {
    const result = match('Gunman (Original Mix)');
    expect(result).toMatchObject({ matched: true, tier: 2 });
    expect(result.matchedLocalTrack?.id).toBe('original');
    expect(result.coreTitleMatches?.map(t => t.id)).toEqual(['original', 'club']);
  });

  it('suggests the mix whose name shares the most words', () => {
    const result = match("Gunman (Nu-Birth's Gun Groove Dub)");
    expect(result.matchedLocalTrack?.id).toBe('club');
    expect(result.coreTitleMatches?.map(t => t.id)).toEqual(['club', 'original']);
  });

  it('suggests the original when no mix name shares a word', () => {
    expect(match('Gunman (Natural Born Chillers Remix)').matchedLocalTrack?.id).toBe('original');
    expect(match('Gunman (Pointed Radio Edit)').matchedLocalTrack?.id).toBe('original');
  });

  it('lists the core-title files on a Tier 1 result too', () => {
    const result = match('Gunman');
    expect(result).toMatchObject({ tier: 1, matchedLocalTrack: original });
    expect(result.coreTitleMatches?.map(t => t.id)).toEqual(['original', 'club']);
  });

  it('leaves coreTitleMatches out below Tier 2', () => {
    const fuzzy = matchAgainstIndex({ title: 'Gunmann', artist: '187 Lockdown' }, index);
    expect(fuzzy.tier).toBe(3);
    expect(fuzzy.coreTitleMatches).toBeUndefined();
  });
});

describe('trackMatchingEngine – mixWords() and mixSimilarity()', () => {
  it('takes the mix words, less the generic ones', () => {
    expect(mixWords('Gunman (Gun Groove Club Mix)', 'gunman')).toEqual(['gun', 'groove', 'club']);
    expect(mixWords('Gunman (Original Mix)', 'gunman')).toEqual([]);
    expect(mixWords('Gunman', 'gunman')).toEqual([]);
  });

  it('scores two originals as alike and an original against a mix as unlike', () => {
    expect(mixSimilarity([], [])).toBe(1);
    expect(mixSimilarity([], ['club'])).toBe(0);
    expect(mixSimilarity(['gun', 'groove', 'dub'], ['gun', 'groove', 'club'])).toBe(0.5);
  });
});

describe('trackMatchingEngine – matchTrack() no match', () => {
  it('returns matched=false and tier=null when nothing matches', () => {
    const local = makeLocal({ id: '1', title: 'Completely Different', artist: 'Other Artist' });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const index = buildLocalIndex([local]);
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(false);
    expect(result.tier).toBeNull();
  });

  it('returns matched=false for empty local index', () => {
    const index = buildLocalIndex([]);
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist: 'New Order' });
    const result = matchTrack(spotify, index);
    expect(result.matched).toBe(false);
  });
});

// ─── matchAgainstIndex ────────────────────────────────────────────────────────

describe('trackMatchingEngine – matchAgainstIndex()', () => {
  const index = buildLocalIndex([
    makeLocal({ id: 'l1', title: 'Plastic Dreams (Original 12" Mix)', artist: 'Jaydee' }),
    makeLocal({ id: 'l2', title: 'Can You Feel It', artist: 'Mr. Fingers' }),
  ]);

  it('matches a track with no Spotify fields, such as a vinyl track', () => {
    const result = matchAgainstIndex({ title: 'Can You Feel It', artist: 'Mr. Fingers' }, index);
    expect(result).toMatchObject({ matched: true, tier: 1, normalizedTitle: 'can you feel it', normalizedArtist: 'mr fingers' });
    expect(result.matchedLocalTrack?.id).toBe('l2');
  });

  it('uses primary_artist when it is set', () => {
    const result = matchAgainstIndex({ title: 'Can You Feel It', artist: 'Mr. Fingers & Someone', primary_artist: 'Mr. Fingers' }, index);
    expect(result.tier).toBe(1);
  });

  it('matches a different mix at tier 2', () => {
    const result = matchAgainstIndex({ title: 'Plastic Dreams', artist: 'Jaydee' }, index);
    expect(result).toMatchObject({ matched: true, tier: 2 });
    expect(result.matchedLocalTrack?.id).toBe('l1');
  });

  it('gives matchTrack the same verdict, with Spotify field names', () => {
    const spotify = makeSpotify({ id: 's1', title: 'Plastic Dreams', artist: 'Jaydee' });
    const { normalizedTitle, normalizedArtist, ...match } = matchAgainstIndex(spotify, index);
    expect(matchTrack(spotify, index)).toEqual({
      ...match,
      spotifyTrack: spotify,
      normalizedSpotifyTitle: normalizedTitle,
      normalizedSpotifyArtist: normalizedArtist,
    });
  });
});

// ─── findMissingTracksPure ────────────────────────────────────────────────────

describe('trackMatchingEngine – findMissingTracksPure()', () => {
  it('returns one result per Spotify track', () => {
    const spotify = [
      makeSpotify({ id: 'sp1', title: 'Track A', artist: 'Artist A' }),
      makeSpotify({ id: 'sp2', title: 'Track B', artist: 'Artist B' }),
    ];
    const local = [makeLocal({ id: 'l1', title: 'Track A', artist: 'Artist A' })];
    const results = findMissingTracksPure(spotify, local);
    expect(results).toHaveLength(2);
  });

  it('marks matched tracks as matched=true', () => {
    const spotify = [makeSpotify({ id: 'sp1', title: 'Track A', artist: 'Artist' })];
    const local = [makeLocal({ id: 'l1', title: 'Track A', artist: 'Artist' })];
    const results = findMissingTracksPure(spotify, local);
    expect(results[0].matched).toBe(true);
  });

  it('marks unmatched tracks as matched=false', () => {
    const spotify = [makeSpotify({ id: 'sp1', title: 'Missing Track', artist: 'Nobody' })];
    const local = [makeLocal({ id: 'l1', title: 'Other Track', artist: 'Other Artist' })];
    const results = findMissingTracksPure(spotify, local);
    expect(results[0].matched).toBe(false);
  });

  it('returns empty array for empty spotify list', () => {
    const results = findMissingTracksPure([], []);
    expect(results).toHaveLength(0);
  });

  it('all tracks unmatched when local list is empty', () => {
    const spotify = [
      makeSpotify({ id: 'sp1', title: 'A', artist: 'Artist' }),
      makeSpotify({ id: 'sp2', title: 'B', artist: 'Artist' }),
    ];
    const results = findMissingTracksPure(spotify, []);
    expect(results.every(r => !r.matched)).toBe(true);
  });

  it('correctly identifies mixed matched and unmatched', () => {
    const spotify = [
      makeSpotify({ id: 'sp1', title: 'Found Track', artist: 'Artist' }),
      makeSpotify({ id: 'sp2', title: 'Missing Track', artist: 'Artist' }),
    ];
    const local = [makeLocal({ id: 'l1', title: 'Found Track', artist: 'Artist' })];
    const results = findMissingTracksPure(spotify, local);
    const found = results.find(r => r.spotifyTrack.id === 'sp1');
    const missing = results.find(r => r.spotifyTrack.id === 'sp2');
    expect(found?.matched).toBe(true);
    expect(missing?.matched).toBe(false);
  });
});

// ─── Track length (MAK-242) ──────────────────────────────────────────────────

describe('trackMatchingEngine – length helpers (MAK-242)', () => {
  it('gives the difference in seconds, or null when either length is missing or 0', () => {
    expect(lengthDifference(432, 210)).toBe(222);
    expect(lengthDifference(210, 432)).toBe(222);
    expect(lengthDifference(null, 210)).toBeNull();
    expect(lengthDifference(210, undefined)).toBeNull();
    expect(lengthDifference(0, 210)).toBeNull();
  });

  it('agrees within LENGTH_AGREES_SECONDS, inclusive', () => {
    expect(lengthsAgree(300, 300 + LENGTH_AGREES_SECONDS)).toBe(true);
    expect(lengthsAgree(300, 300 + LENGTH_AGREES_SECONDS + 0.1)).toBe(false);
    expect(lengthsAgree(null, 300)).toBe(false);
  });

  it('mismatches past LENGTH_MISMATCH_SECONDS, and never when a length is missing', () => {
    expect(lengthsMismatch(300, 300 + LENGTH_MISMATCH_SECONDS)).toBe(false);
    expect(lengthsMismatch(300, 300 + LENGTH_MISMATCH_SECONDS + 1)).toBe(true);
    expect(lengthsMismatch(300, null)).toBe(false);
  });

  it('formats a length as m:ss, or h:mm:ss from an hour', () => {
    expect(formatLength(432)).toBe('7:12');
    expect(formatLength(65.6)).toBe('1:06');
    expect(formatLength(3725)).toBe('1:02:05');
    expect(formatLength(null)).toBeNull();
    expect(formatLength(0)).toBeNull();
  });

  it('reads a Spotify length from milliseconds', () => {
    expect(spotifyLengthSeconds({ duration_ms: 432_000 })).toBe(432);
    expect(spotifyLengthSeconds({ duration_ms: null })).toBeNull();
    expect(spotifyLengthSeconds({})).toBeNull();
  });
});

describe('trackMatchingEngine – length chooses between candidate files (MAK-242)', () => {
  const artist = 'New Order';

  it('Tier 1: picks the same-title file whose length agrees, over one loaded first', () => {
    const short = makeLocal({ id: 'short', title: 'Blue Monday', artist, duration_seconds: 241 });
    const long = makeLocal({ id: 'long', title: 'Blue Monday', artist, duration_seconds: 449 });
    const index = buildLocalIndex([short, long]);

    expect(matchAgainstIndex({ title: 'Blue Monday', artist, duration_seconds: 448 }, index))
      .toMatchObject({ tier: 1, matchedLocalTrack: long });
    // No length on the track: input order, as before.
    expect(matchAgainstIndex({ title: 'Blue Monday', artist }, index).matchedLocalTrack).toBe(short);
  });

  it('Tier 2: an Extended Mix finds the long file even when the tags name no mix', () => {
    const radio = makeLocal({ id: 'radio', title: 'Blue Monday', artist, duration_seconds: 241 });
    const club = makeLocal({ id: 'club', title: 'Blue Monday (Club Mix)', artist, duration_seconds: 449 });
    const index = buildLocalIndex([radio, club]);

    const withLength = matchAgainstIndex({ title: 'Blue Monday (Extended Mix)', artist, duration_seconds: 450 }, index);
    expect(withLength).toMatchObject({ tier: 2, matchedLocalTrack: club });
    expect(withLength.coreTitleMatches?.map(t => t.id)).toEqual(['club', 'radio']);

    // Without a length the original still comes first (MAK-241).
    const withoutLength = matchAgainstIndex({ title: 'Blue Monday (Extended Mix)', artist }, index);
    expect(withoutLength.matchedLocalTrack).toBe(radio);
  });

  it('Tier 2: length outranks a closer mix name', () => {
    const dub = makeLocal({ id: 'dub', title: 'Gunman (Gun Groove Dub)', artist, duration_seconds: 300 });
    const club = makeLocal({ id: 'club', title: 'Gunman (Club Mix)', artist, duration_seconds: 412 });
    const index = buildLocalIndex([dub, club]);

    const result = matchAgainstIndex({ title: 'Gunman (Gun Groove Mix)', artist, duration_seconds: 410 }, index);
    expect(result.coreTitleMatches?.map(t => t.id)).toEqual(['club', 'dub']);
  });

  it('Tier 2: a file with no length ranks as before, behind one whose length agrees', () => {
    const unknown = makeLocal({ id: 'unknown', title: 'Gunman', artist, duration_seconds: null });
    const agrees = makeLocal({ id: 'agrees', title: 'Gunman (Club Mix)', artist, duration_seconds: 412 });
    const index = buildLocalIndex([unknown, agrees]);

    expect(matchAgainstIndex({ title: 'Gunman (Dub)', artist, duration_seconds: 410 }, index).matchedLocalTrack).toBe(agrees);
  });

  it('Tier 2b: picks the cross-compare file whose length agrees', () => {
    // The track's full title equals each file's core title: no Tier 1 or Tier 2 key is shared.
    const first = makeLocal({ id: 'first', title: 'Zombie Herd Mix (Original Mix)', artist, duration_seconds: 200 });
    const second = makeLocal({ id: 'second', title: 'Zombie Herd Mix (Extended)', artist, duration_seconds: 380 });
    const index = buildLocalIndex([first, second]);
    const track = { title: 'Zombie (Herd Mix)', artist };

    expect(matchAgainstIndex(track, index)).toMatchObject({ tier: 2, matchedLocalTrack: first });
    expect(matchAgainstIndex({ ...track, duration_seconds: 381 }, index)).toMatchObject({ tier: 2, matchedLocalTrack: second });
  });

  it('Tier 3: picks the fuzzy file whose length agrees, with its own similarity', () => {
    const first = makeLocal({ id: 'first', title: 'Bar A Thyme', artist, duration_seconds: 200 });
    const second = makeLocal({ id: 'second', title: 'Bar A Thymm', artist, duration_seconds: 380 });
    const index = buildLocalIndex([first, second]);

    expect(matchAgainstIndex({ title: 'Bar A Thym', artist }, index).matchedLocalTrack).toBe(first);
    const result = matchAgainstIndex({ title: 'Bar A Thym', artist, duration_seconds: 382 }, index);
    expect(result).toMatchObject({ tier: 3, matchedLocalTrack: second, normalizedLocalTitle: 'bar a thymm' });
    expect(result.similarity).toBeCloseTo(calculateSimilarity('bar a thymm', 'bar a thym'));
  });

  it('never unmatches a track: lengths far apart still match, and the flag is left to Review', () => {
    const file = makeLocal({ id: 'file', title: 'Blue Monday', artist, duration_seconds: 241 });
    const result = matchAgainstIndex({ title: 'Blue Monday', artist, duration_seconds: 449 }, buildLocalIndex([file]));
    expect(result).toMatchObject({ matched: true, tier: 1, matchedLocalTrack: file });
  });

  it('matchTrack uses the Spotify length', () => {
    const short = makeLocal({ id: 'short', title: 'Blue Monday', artist, duration_seconds: 241 });
    const long = makeLocal({ id: 'long', title: 'Blue Monday', artist, duration_seconds: 449 });
    const spotify = makeSpotify({ id: 'sp1', title: 'Blue Monday', artist, duration_ms: 449_200 });
    expect(matchTrack(spotify, buildLocalIndex([short, long])).matchedLocalTrack).toBe(long);
  });
});
