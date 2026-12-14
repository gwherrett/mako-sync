import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  TrackMatchingService,
  flattenVinylRecords,
  groupVinylGaps,
  matchVinylTracks,
  summarizeVinylMatches,
} from '../trackMatching.service';
import { buildLocalIndex, matchAgainstIndex, type LocalTrack, type SpotifyTrack } from '../trackMatchingEngine';
import { supabase } from '@/integrations/supabase/client';
import { DANCE_ALL_VALUE, DANCE_SUPER_GENRES } from '@/types/genreMapping';

type QueryCall = { table: string; method: string; args: unknown[] };

/**
 * Stand-in for the supabase query builder. Filter calls are recorded, not applied: each test
 * passes the rows the database would return for its filters. `range()` serves those rows one
 * page at a time, like PostgREST.
 */
function mockTables(
  rowsByTable: Record<string, unknown[]>,
  errorByTable: Record<string, { message: string }> = {}
): QueryCall[] {
  const calls: QueryCall[] = [];
  vi.mocked(supabase.from).mockImplementation(((table: string) => {
    const rows = rowsByTable[table] ?? [];
    const error = errorByTable[table];
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'in', 'not', 'contains', 'order']) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return builder;
      };
    }
    builder.range = (from: number, to: number) => {
      calls.push({ table, method: 'range', args: [from, to] });
      return Promise.resolve(
        error ? { data: null, error } : { data: rows.slice(from, to + 1), error: null }
      );
    };
    return builder;
  }) as unknown as typeof supabase.from);
  return calls;
}

function argsOf(calls: QueryCall[], table: string, method: string): unknown[][] {
  return calls.filter(c => c.table === table && c.method === method).map(c => c.args);
}

function local(id: string, title: string | null, artist: string | null, extra: Partial<LocalTrack> = {}): LocalTrack {
  return { id, title, artist, primary_artist: artist, album: 'Album', genre: null, file_path: `/music/${id}.mp3`, ...extra };
}

function spotify(id: string, title: string, artist: string, extra: Partial<SpotifyTrack> = {}): SpotifyTrack {
  return {
    id, spotify_id: `sp-${id}`, title, artist, primary_artist: artist, album: 'Album', genre: null,
    super_genre: 'House', super_genre_manual_override: false, ...extra,
  };
}

function manySpotify(count: number): SpotifyTrack[] {
  return Array.from({ length: count }, (_, i) => spotify(`s${i}`, `Track ${i}`, `Artist ${i}`));
}

describe('TrackMatchingService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  describe('fetchLocalTracks', () => {
    it('should fetch local tracks for a user', async () => {
      const tracks = [local('1', 'Track 1', 'Artist 1'), local('2', 'Track 2', 'Artist 2')];
      const calls = mockTables({ local_mp3s: tracks });

      const result = await TrackMatchingService.fetchLocalTracks('user-123');

      expect(result).toEqual(tracks);
      expect(supabase.from).toHaveBeenCalledWith('local_mp3s');
      expect(argsOf(calls, 'local_mp3s', 'eq')).toEqual([['user_id', 'user-123']]);
    });

    it('reads each file\'s length, for the engine to choose between files (MAK-242)', async () => {
      const calls = mockTables({ local_mp3s: [] });
      await TrackMatchingService.fetchLocalTracks('user-123');
      expect(String(argsOf(calls, 'local_mp3s', 'select')[0][0])).toContain('duration_seconds');
    });

    it('pages past the 1000-row cap, ordered by id', async () => {
      const tracks = Array.from({ length: 2500 }, (_, i) => local(`l${i}`, `Track ${i}`, 'Artist'));
      const calls = mockTables({ local_mp3s: tracks });

      const result = await TrackMatchingService.fetchLocalTracks('user-123');

      expect(result).toHaveLength(2500);
      expect(argsOf(calls, 'local_mp3s', 'range')).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
      expect(argsOf(calls, 'local_mp3s', 'order')).toEqual([['id'], ['id'], ['id']]);
    });

    it('asks for one more page after a full last page', async () => {
      const tracks = Array.from({ length: 1000 }, (_, i) => local(`l${i}`, `Track ${i}`, 'Artist'));
      const calls = mockTables({ local_mp3s: tracks });

      const result = await TrackMatchingService.fetchLocalTracks('user-123');

      expect(result).toHaveLength(1000);
      expect(argsOf(calls, 'local_mp3s', 'range')).toEqual([[0, 999], [1000, 1999]]);
    });

    it('should return empty array when no tracks found', async () => {
      mockTables({ local_mp3s: [] });

      const result = await TrackMatchingService.fetchLocalTracks('user-123');

      expect(result).toEqual([]);
    });

    it('should throw error when fetch fails', async () => {
      mockTables({}, { local_mp3s: { message: 'Database error' } });

      await expect(TrackMatchingService.fetchLocalTracks('user-123'))
        .rejects.toThrow('Failed to fetch local tracks: Database error');
    });
  });

  describe('fetchSpotifyTracks', () => {
    it('should fetch spotify tracks for a user', async () => {
      const tracks = [spotify('1', 'Spotify Track 1', 'Artist 1')];
      const calls = mockTables({ spotify_liked: tracks });

      const result = await TrackMatchingService.fetchSpotifyTracks('user-123');

      expect(result).toEqual(tracks);
      expect(supabase.from).toHaveBeenCalledWith('spotify_liked');
      expect(argsOf(calls, 'spotify_liked', 'eq')).toEqual([['user_id', 'user-123']]);
    });

    it('reads each like\'s length (MAK-242)', async () => {
      const calls = mockTables({ spotify_liked: [] });
      await TrackMatchingService.fetchSpotifyTracks('user-123');
      expect(String(argsOf(calls, 'spotify_liked', 'select')[0][0])).toContain('duration_ms');
    });

    it('applies the supergenre → genre → artist cascade', async () => {
      const calls = mockTables({ spotify_liked: [spotify('1', 'Track', 'Kerri Chandler')] });

      await TrackMatchingService.fetchSpotifyTracks('user-123', 'House', 'deep house', 'Kerri Chandler');

      expect(argsOf(calls, 'spotify_liked', 'eq')).toEqual([
        ['user_id', 'user-123'],
        ['super_genre', 'House'],
        ['genre', 'deep house'],
        ['artist', 'Kerri Chandler'],
      ]);
    });

    it('should not filter when filters are "all"', async () => {
      const calls = mockTables({ spotify_liked: [spotify('1', 'Track', 'Artist')] });

      const result = await TrackMatchingService.fetchSpotifyTracks('user-123', 'all', 'all', 'all');

      expect(result).toHaveLength(1);
      expect(argsOf(calls, 'spotify_liked', 'eq')).toEqual([['user_id', 'user-123']]);
    });

    it('expands the SuperDJ filter to every dance supergenre', async () => {
      const calls = mockTables({ spotify_liked: [] });

      await TrackMatchingService.fetchSpotifyTracks('user-123', DANCE_ALL_VALUE);

      expect(argsOf(calls, 'spotify_liked', 'in')).toEqual([['super_genre', DANCE_SUPER_GENRES]]);
    });

    it('pages past the 1000-row cap and keeps the filters on every page', async () => {
      const calls = mockTables({ spotify_liked: manySpotify(5482) });

      const result = await TrackMatchingService.fetchSpotifyTracks('user-123', 'House');

      expect(result).toHaveLength(5482);
      expect(argsOf(calls, 'spotify_liked', 'range')).toEqual([
        [0, 999], [1000, 1999], [2000, 2999], [3000, 3999], [4000, 4999], [5000, 5999],
      ]);
      expect(argsOf(calls, 'spotify_liked', 'eq').filter(([column]) => column === 'super_genre')).toHaveLength(6);
      expect(argsOf(calls, 'spotify_liked', 'order')).toEqual(Array(6).fill(['id']));
    });

    it('should throw error when fetch fails', async () => {
      mockTables({}, { spotify_liked: { message: 'API error' } });

      await expect(TrackMatchingService.fetchSpotifyTracks('user-123'))
        .rejects.toThrow('Failed to fetch Spotify tracks: API error');
    });
  });

  describe('fetchGenreArtistPairs', () => {
    it('returns each genre and artist pair once', async () => {
      const calls = mockTables({
        spotify_liked: [
          { genre: 'deep house', artist: 'Kerri Chandler' },
          { genre: 'deep house', artist: 'Kerri Chandler' },
          { genre: 'garage house', artist: 'Kerri Chandler' },
          { genre: null, artist: 'Moodymann' },
        ],
      });

      const pairs = await TrackMatchingService.fetchGenreArtistPairs('user-123', 'House');

      expect(pairs).toEqual([
        { genre: 'deep house', artist: 'Kerri Chandler' },
        { genre: 'garage house', artist: 'Kerri Chandler' },
        { genre: null, artist: 'Moodymann' },
      ]);
      expect(argsOf(calls, 'spotify_liked', 'eq')).toEqual([
        ['user_id', 'user-123'],
        ['super_genre', 'House'],
      ]);
    });

    it('pages past the 1000-row cap', async () => {
      const rows = Array.from({ length: 2500 }, (_, i) => ({ genre: 'house', artist: `Artist ${i}` }));
      const calls = mockTables({ spotify_liked: rows });

      const pairs = await TrackMatchingService.fetchGenreArtistPairs('user-123');

      expect(pairs).toHaveLength(2500);
      expect(argsOf(calls, 'spotify_liked', 'range')).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    });

    it('throws when the fetch fails', async () => {
      mockTables({}, { spotify_liked: { message: 'API error' } });

      await expect(TrackMatchingService.fetchGenreArtistPairs('user-123'))
        .rejects.toThrow('Failed to fetch filter options: API error');
    });
  });

  describe('fetchSuperGenres', () => {
    it('should fetch unique super genres for a user', async () => {
      const mockData = [
        { super_genre: 'Rock' },
        { super_genre: 'Pop' },
        { super_genre: 'Rock' }, // Duplicate
        { super_genre: 'Jazz' },
      ];

      vi.mocked(supabase.from).mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue({ data: mockData, error: null })
            })
          })
        })
      } as unknown as ReturnType<typeof supabase.from>);

      const result = await TrackMatchingService.fetchSuperGenres('user-123');

      expect(result).toEqual(['Jazz', 'Pop', 'Rock']); // Sorted and unique
    });

    it('should return empty array when no genres found', async () => {
      vi.mocked(supabase.from).mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue({ data: null, error: null })
            })
          })
        })
      } as unknown as ReturnType<typeof supabase.from>);

      const result = await TrackMatchingService.fetchSuperGenres('user-123');

      expect(result).toEqual([]);
    });

    it('should throw error when fetch fails', async () => {
      vi.mocked(supabase.from).mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue({ data: null, error: { message: 'Query failed' } })
            })
          })
        })
      } as unknown as ReturnType<typeof supabase.from>);

      await expect(TrackMatchingService.fetchSuperGenres('user-123'))
        .rejects.toThrow('Failed to fetch super genres: Query failed');
    });
  });

  // ---------------------------------------------------------------------------
  // getMatchCandidates
  // ---------------------------------------------------------------------------

  describe('getMatchCandidates', () => {
    it('returns matched and unmatched results, one per Spotify track, in order', async () => {
      mockTables({
        local_mp3s: [
          local('l1', 'Track One', 'Artist A'),
          local('l2', 'Track Name (Original Mix)', 'Artist A'),
          local('l3', 'Another Song', 'Artist B'),
        ],
        spotify_liked: [
          spotify('s1', 'Track One', 'Artist A'),
          spotify('s2', 'Track Name (Extended Mix)', 'Artist A'),
          spotify('s3', 'Anothr Song', 'Artist B'),
          spotify('s4', 'Missing Track', 'Artist A'),
        ],
      });

      const { results } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(results.map(r => ({
        spotify: r.spotifyTrack.id,
        matched: r.matched,
        tier: r.tier,
        local: r.matchedLocalTrack?.id,
      }))).toEqual([
        { spotify: 's1', matched: true, tier: 1, local: 'l1' },
        { spotify: 's2', matched: true, tier: 2, local: 'l2' },
        { spotify: 's3', matched: true, tier: 3, local: 'l3' },
        { spotify: 's4', matched: false, tier: null, local: undefined },
      ]);
    });

    it('leaves out local tracks whose artist is not in the Spotify subset', async () => {
      mockTables({
        local_mp3s: [
          local('l1', 'Track One', 'Artist A'),
          local('l2', 'Heroes', 'David Bowie'),
          local('l3', 'Other Track', 'Artist A'),
        ],
        spotify_liked: [spotify('s1', 'Track One', 'Artist A')],
      });

      const { localTracks } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(localTracks.map(t => t.id)).toEqual(['l1', 'l3']);
    });

    it('also returns every local track, whatever its artist', async () => {
      mockTables({
        local_mp3s: [
          local('l1', 'Track One', 'Artist A'),
          local('l2', 'Heroes', 'David Bowie'),
          local('l3', 'Untagged', null),
        ],
        spotify_liked: [spotify('s1', 'Track One', 'Artist A')],
      });

      const { allLocalTracks } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(allLocalTracks.map(t => t.id)).toEqual(['l1', 'l2', 'l3']);
    });

    it('compares artists the same way the engine does', async () => {
      mockTables({
        local_mp3s: [
          local('l1', 'Song', 'The Beatles'),
          local('l2', 'Song C', 'Artist C', { primary_artist: null }),
          local('l3', 'Song D', 'Artist D feat. Someone', { primary_artist: 'Artist D' }),
          local('l4', 'Untagged', null),
        ],
        spotify_liked: [
          spotify('s1', 'Song', 'Beatles'),
          spotify('s2', 'Song C', 'ARTIST C', { primary_artist: null }),
          spotify('s3', 'Song D', 'Artist D'),
        ],
      });

      const { results, localTracks } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(localTracks.map(t => t.id)).toEqual(['l1', 'l2', 'l3']);
      expect(results.every(r => r.matched)).toBe(true);
    });

    it('passes the filters to the Spotify fetch', async () => {
      const calls = mockTables({ local_mp3s: [], spotify_liked: [] });

      await TrackMatchingService.getMatchCandidates('user-123', {
        superGenre: 'House',
        genre: 'deep house',
        artist: 'Kerri Chandler',
      });

      expect(argsOf(calls, 'spotify_liked', 'eq')).toEqual([
        ['user_id', 'user-123'],
        ['super_genre', 'House'],
        ['genre', 'deep house'],
        ['artist', 'Kerri Chandler'],
      ]);
    });

    it('returns no results and no in-scope local tracks for an empty Spotify subset', async () => {
      const library = [local('l1', 'Track', 'Artist')];
      mockTables({ local_mp3s: library, spotify_liked: [] });

      const candidates = await TrackMatchingService.getMatchCandidates('user-123');

      expect(candidates).toEqual({ results: [], localTracks: [], allLocalTracks: library });
    });

    it('matches Spotify tracks past the first 1000 rows', async () => {
      const spotifyTracks = manySpotify(1500);
      mockTables({
        local_mp3s: [local('l1', 'Track 1400', 'Artist 1400')],
        spotify_liked: spotifyTracks,
      });

      const { results } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(results).toHaveLength(1500);
      expect(results.filter(r => r.matched).map(r => r.spotifyTrack.id)).toEqual(['s1400']);
    });

    it('leaves the same tracks unmatched as the old inline tier logic for a mixed library', async () => {
      // Expected misses were recorded by running this fixture against the inline tier logic
      // this service had before it called the engine.
      mockTables({
        local_mp3s: [
          local('l1', 'Track One', 'Artist A'),
          local('l2', 'Track Name (Original Mix)', 'Artist A'),
          local('l3', 'Another Song', 'Artist B'),
          local('l4', 'Song', 'The Beatles'),
          local('l5', 'Heroes', 'David Bowie'),
          local('l6', null, null),
          local('l7', 'Song C', 'Artist C', { primary_artist: null }),
        ],
        spotify_liked: [
          spotify('s1', 'Track One', 'Artist A'),                // tier 1
          spotify('s2', 'Track Name (Extended Mix)', 'Artist A'), // tier 2
          spotify('s3', 'Anothr Song', 'Artist B'),              // tier 3
          spotify('s4', 'Song', 'Beatles'),                      // tier 1, "The" stripped
          spotify('s5', 'Heroes', 'Peter Gabriel'),              // same title, other artist
          spotify('s6', 'Missing Track', 'Artist A'),
          spotify('s7', 'Some Track', 'Unknown Artist'),
          spotify('s8', 'Song C', 'Artist C', { primary_artist: null }),
        ],
      });

      const { results } = await TrackMatchingService.getMatchCandidates('user-123');

      expect(results.filter(r => !r.matched).map(r => r.spotifyTrack.id)).toEqual(['s5', 's6', 's7']);
    });

    it('propagates fetch errors', async () => {
      mockTables({ spotify_liked: [] }, { local_mp3s: { message: 'Database error' } });

      await expect(TrackMatchingService.getMatchCandidates('user-123'))
        .rejects.toThrow('Failed to fetch local tracks: Database error');
    });
  });

  // ---------------------------------------------------------------------------
  // Vinyl
  // ---------------------------------------------------------------------------

  function vinylRecord(
    id: string,
    artist: string,
    tracklist: unknown[] | null,
    extra: Record<string, unknown> = {}
  ) {
    return { id, title: `Record ${id}`, artist, super_genre: 'House', styles: ['Deep House'], tracklist, ...extra };
  }

  describe('fetchVinylTracks', () => {
    it('flattens tracks, skipping side headings and index titles, and keeps the raw tracklist index', async () => {
      mockTables({
        physical_media: [
          vinylRecord('r1', 'Artist', [
            { position: '', title: 'This Side' },
            { position: 'A1', title: 'First' },
            { position: '', title: 'Medley', type_: 'index' },
            { position: 'B1', title: 'Second', type_: 'track', duration: '6:32' },
          ]),
          vinylRecord('r2', 'Artist', null),
        ],
      });

      const { records, flat } = await TrackMatchingService.fetchVinylTracks('user-1');

      expect(records).toHaveLength(2);
      expect(flat).toEqual([
        { recordId: 'r1', recordTitle: 'Record r1', recordArtist: 'Artist', coverImageUrl: null, super_genre: 'House', position: 'A1', title: 'First', trackIndex: 1, durationSeconds: null },
        { recordId: 'r1', recordTitle: 'Record r1', recordArtist: 'Artist', coverImageUrl: null, super_genre: 'House', position: 'B1', title: 'Second', trackIndex: 3, durationSeconds: 392 },
      ]);
    });

    it('pages past the 1000-row cap, ordered by id', async () => {
      const records = Array.from({ length: 1500 }, (_, i) => vinylRecord(`r${i}`, 'Artist', [{ position: 'A1', title: `T${i}` }]));
      const calls = mockTables({ physical_media: records });

      const { flat } = await TrackMatchingService.fetchVinylTracks('user-1');

      expect(flat).toHaveLength(1500);
      expect(argsOf(calls, 'physical_media', 'order')).toEqual([['id'], ['id']]);
      expect(argsOf(calls, 'physical_media', 'range')).toEqual([[0, 999], [1000, 1999]]);
    });

    it('only reads records with a tracklist, for the user', async () => {
      const calls = mockTables({ physical_media: [] });
      await TrackMatchingService.fetchVinylTracks('user-1');
      expect(argsOf(calls, 'physical_media', 'eq')).toEqual([['user_id', 'user-1']]);
      expect(argsOf(calls, 'physical_media', 'not')).toEqual([['tracklist', 'is', null]]);
    });

    it('filters by super genre, expanding SuperDJ', async () => {
      let calls = mockTables({ physical_media: [] });
      await TrackMatchingService.fetchVinylTracks('user-1', { superGenre: 'Techno' });
      expect(argsOf(calls, 'physical_media', 'eq')).toEqual([['user_id', 'user-1'], ['super_genre', 'Techno']]);

      calls = mockTables({ physical_media: [] });
      await TrackMatchingService.fetchVinylTracks('user-1', { superGenre: DANCE_ALL_VALUE });
      expect(argsOf(calls, 'physical_media', 'in')).toEqual([['super_genre', DANCE_SUPER_GENRES]]);
    });

    it('filters by Discogs style and record artist', async () => {
      const calls = mockTables({ physical_media: [] });
      await TrackMatchingService.fetchVinylTracks('user-1', { style: 'Acid House', artist: 'Phuture' });
      expect(argsOf(calls, 'physical_media', 'contains')).toEqual([['styles', ['Acid House']]]);
      expect(argsOf(calls, 'physical_media', 'eq')).toEqual([['user_id', 'user-1'], ['artist', 'Phuture']]);
    });

    it('applies no filter for "all"', async () => {
      const calls = mockTables({ physical_media: [] });
      await TrackMatchingService.fetchVinylTracks('user-1', { superGenre: 'all', style: 'all', artist: 'all' });
      expect(argsOf(calls, 'physical_media', 'eq')).toEqual([['user_id', 'user-1']]);
      expect(argsOf(calls, 'physical_media', 'in')).toEqual([]);
      expect(argsOf(calls, 'physical_media', 'contains')).toEqual([]);
    });

    it('throws when the query fails', async () => {
      mockTables({}, { physical_media: { message: 'boom' } });
      await expect(TrackMatchingService.fetchVinylTracks('user-1')).rejects.toThrow('Failed to fetch vinyl tracks: boom');
    });
  });

  describe('getVinylMatchCandidates', () => {
    async function candidates(tracklist: unknown[], localTracks: LocalTrack[], artist = 'Artist') {
      mockTables({ physical_media: [vinylRecord('r1', artist, tracklist)], local_mp3s: localTracks });
      return TrackMatchingService.getVinylMatchCandidates('user-1');
    }

    it('tier 1: exact title and artist, with the candidate file', async () => {
      const file = local('1', 'Bohemian Rhapsody', 'Queen');
      const { results } = await candidates([{ position: 'A1', title: 'Bohemian Rhapsody' }], [file], 'Queen');
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ matched: true, tier: 1, matchedLocalTrack: file });
      expect(results[0].vinylTrack).toMatchObject({ recordId: 'r1', trackIndex: 0, position: 'A1', title: 'Bohemian Rhapsody' });
    });

    it('tier 2: core title when the mix differs', async () => {
      const file = local('1', 'Acid Rain (Original Mix)', 'Objekt');
      const { results } = await candidates([{ position: 'A1', title: 'Acid Rain (Dub Mix)' }], [file], 'Objekt');
      expect(results[0]).toMatchObject({ matched: true, tier: 2, matchedLocalTrack: file });
    });

    it('tier 3: fuzzy, with the similarity', async () => {
      const file = local('1', 'Blue in Greem', 'Miles Davis');
      const { results } = await candidates([{ position: 'B2', title: 'Blue In Green' }], [file], 'Miles Davis');
      expect(results[0]).toMatchObject({ matched: true, tier: 3, matchedLocalTrack: file });
      expect(results[0].similarity).toBeGreaterThanOrEqual(85);
    });

    it('no match: a different artist never matches', async () => {
      const { results } = await candidates([{ position: 'A1', title: 'Heroes' }], [local('1', 'Heroes', 'David Bowie')], 'Peter Gabriel');
      expect(results[0]).toMatchObject({ matched: false, tier: null });
      expect(results[0].matchedLocalTrack).toBeUndefined();
    });

    it('skips side headings and index titles', async () => {
      const { results } = await candidates(
        [
          { position: '', title: 'This Side' },
          { position: 'A1', title: 'Track A' },
          { position: '', title: 'Medley', type_: 'index' },
        ],
        []
      );
      expect(results.map(r => r.vinylTrack.title)).toEqual(['Track A']);
    });

    it('returns every local track for the file picker, not just same-artist ones', async () => {
      const files = [local('1', 'Track A', 'Artist'), local('2', 'Other', 'Someone Else')];
      const { allLocalTracks } = await candidates([{ position: 'A1', title: 'Track A' }], files);
      expect(allLocalTracks).toEqual(files);
    });

    it('reuses a local corpus passed in instead of fetching it', async () => {
      const file = local('1', 'Track A', 'Artist');
      mockTables({ physical_media: [vinylRecord('r1', 'Artist', [{ position: 'A1', title: 'Track A' }])] });

      const { results } = await TrackMatchingService.getVinylMatchCandidates('user-1', {}, [file]);

      expect(supabase.from).not.toHaveBeenCalledWith('local_mp3s');
      expect(results[0]).toMatchObject({ matched: true, tier: 1, matchedLocalTrack: file });
    });

    it('passes the filters to the record query', async () => {
      const calls = mockTables({ physical_media: [], local_mp3s: [] });
      await TrackMatchingService.getVinylMatchCandidates('user-1', { superGenre: 'House', style: 'Deep House', artist: 'Larry Heard' });
      expect(argsOf(calls, 'physical_media', 'eq')).toEqual([['user_id', 'user-1'], ['super_genre', 'House'], ['artist', 'Larry Heard']]);
      expect(argsOf(calls, 'physical_media', 'contains')).toEqual([['styles', ['Deep House']]]);
    });
  });

  describe('vinyl result helpers', () => {
    const file = local('1', 'Track A', 'Artist');
    const recordA = vinylRecord('a', 'Artist', [{ position: 'A1', title: 'Track A' }, { position: 'A2', title: 'Something Else' }]);
    const recordB = vinylRecord('b', 'Artist', [{ position: 'A1', title: 'Track A' }]);

    it('summarizeVinylMatches splits matched files from missing tracks', () => {
      const results = matchVinylTracks(flattenVinylRecords([recordA as never]), [file]);
      expect(summarizeVinylMatches(results)).toEqual({
        matched: [file],
        missing: [{ position: 'A2', title: 'Something Else' }],
      });
    });

    it('groupVinylGaps keeps only records with a missing track', () => {
      const records = [recordA, recordB] as never[];
      const gaps = groupVinylGaps(records, matchVinylTracks(flattenVinylRecords(records), [file]));
      expect(gaps).toHaveLength(1);
      expect(gaps[0].record).toBe(recordA);
      expect(gaps[0].missing).toEqual([{ position: 'A2', title: 'Something Else' }]);
    });

    it('matchVinylTracks passes the vinyl track length to the engine (MAK-242)', () => {
      const short = { ...local('short', 'Track A', 'Artist'), duration_seconds: 200 };
      const long = { ...local('long', 'Track A', 'Artist'), duration_seconds: 392 };
      const record = vinylRecord('c', 'Artist', [{ position: 'A1', title: 'Track A', duration: '6:32' }]);
      const [result] = matchVinylTracks(flattenVinylRecords([record as never]), [short, long]);
      expect(result.matchedLocalTrack?.id).toBe('long');
    });

    it('matchVinylTracks gives the same result as matching against every local track', () => {
      const files = [local('x', 'Track A', 'Someone Else'), file, local('y', 'Track A (Dub)', 'Artist')];
      const flat = flattenVinylRecords([recordA as never]);
      const narrowed = matchVinylTracks(flat, files);
      const index = buildLocalIndex(files);
      const unnarrowed = flat.map(t => matchAgainstIndex({ title: t.title, artist: t.recordArtist }, index));
      expect(narrowed.map(({ vinylTrack: _vinylTrack, ...m }) => m)).toEqual(unnarrowed);
    });
  });
});
