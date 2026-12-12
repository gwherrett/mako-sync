import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ReviewQueueService,
  mergeBySource,
  queueFilterOptions,
  queueTrackKey,
  queueTrackRef,
  sourcesFor,
  type QueueTrackRef,
} from '../reviewQueue.service';
import { TrackMatchingService } from '../trackMatching.service';
import type { LocalTrack, SpotifyTrack } from '../trackMatchingEngine';
import { argsOf, mockSupabase, queriesOn, type QueryCall } from './supabaseQuery.mock';

/** Tests for the combined review queue across Spotify and vinyl (MAK-222). */

const NOW = '2026-12-12T12:00:00.000Z';

function local(id: string, title: string, artist: string): LocalTrack {
  return { id, title, artist, primary_artist: artist, album: 'Album', genre: null, file_path: `/music/${id}.mp3` };
}

function spotify(id: string, title: string, artist: string): SpotifyTrack {
  return {
    id, spotify_id: `sp-${id}`, title, artist, primary_artist: artist, album: 'Album', genre: 'deep house',
    super_genre: 'House', super_genre_manual_override: false,
  };
}

function record(id: string, artist: string, tracklist: { position: string; title: string }[]) {
  return { id, user_id: 'user-1', artist, title: `Record ${id}`, super_genre: 'House', styles: ['Deep House'], tracklist };
}

const LIBRARY = {
  local_mp3s: [local('l1', 'Track One', 'Artist A'), local('l2', 'Track Name (Original Mix)', 'Artist A')],
  spotify_liked: [
    spotify('s1', 'Track One', 'Artist A'),                // tier 1
    spotify('s2', 'Track Name (Extended Mix)', 'Artist A'), // tier 2
  ],
  physical_media: [
    record('r1', 'Artist A', [
      { position: 'A1', title: 'Track One' },    // tier 1
      { position: 'B1', title: 'Vinyl Only' },   // no match
    ]),
  ],
  track_matches: [],
  vinyl_track_matches: [],
};

function reads(calls: QueryCall[], table: string): QueryCall[] {
  return calls.filter(call => call.table === table && !call.ops.some(op => ['upsert', 'insert', 'update', 'delete'].includes(op.method)));
}

const SPOTIFY_TRACK: QueueTrackRef = { source: 'spotify', spotifyLikedId: 's2' };
const VINYL_TRACK: QueueTrackRef = {
  source: 'vinyl',
  vinylTrack: { recordId: 'r1', trackIndex: 1, position: 'B1', title: 'Vinyl Only' },
};

describe('ReviewQueueService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getQueue', () => {
    it('returns rows from both sources for All, each with its source', async () => {
      const calls = mockSupabase(LIBRARY);

      const queue = await ReviewQueueService.getQueue('user-1');

      expect(queue.autoConfirmed.map(row => `${row.source}:${queueTrackKey(queueTrackRef(row))}`)).toEqual([
        'spotify:spotify:s1',
        'vinyl:vinyl:r1:0',
      ]);
      expect(queue.toReview.map(row => queueTrackKey(queueTrackRef(row)))).toEqual(['spotify:s2', 'vinyl:r1:1']);
      expect(queue.toReview.map(row => row.source)).toEqual(['spotify', 'vinyl']);
      expect(queue.localTracks.map(t => t.id)).toEqual(['l1', 'l2']);
      // Local tracks are read once and shared by both sources.
      expect(reads(calls, 'local_mp3s')).toHaveLength(1);
    });

    it('loads only Spotify for the Spotify filter, and applies the genre there', async () => {
      const calls = mockSupabase(LIBRARY);

      const queue = await ReviewQueueService.getQueue('user-1', { source: 'spotify', genre: 'deep house', style: 'Deep House' });

      expect(queue.toReview.every(row => row.source === 'spotify')).toBe(true);
      expect(reads(calls, 'physical_media')).toEqual([]);
      expect(reads(calls, 'vinyl_track_matches')).toEqual([]);
      const [spotifyRead] = reads(calls, 'spotify_liked');
      expect(argsOf(spotifyRead, 'eq')).toContainEqual(['genre', 'deep house']);
    });

    it('loads only vinyl for the Vinyl filter, and applies the style there', async () => {
      const calls = mockSupabase(LIBRARY);

      const queue = await ReviewQueueService.getQueue('user-1', { source: 'vinyl', genre: 'deep house', style: 'Deep House' });

      expect(queue.toReview.every(row => row.source === 'vinyl')).toBe(true);
      expect(reads(calls, 'spotify_liked')).toEqual([]);
      expect(reads(calls, 'track_matches')).toEqual([]);
      const [vinylRead] = reads(calls, 'physical_media');
      expect(argsOf(vinylRead, 'contains')).toEqual([['styles', ['Deep House']]]);
    });

    it('ignores genre and style for All, and applies supergenre and artist to both sources', async () => {
      const calls = mockSupabase(LIBRARY);

      await ReviewQueueService.getQueue('user-1', {
        source: 'all', superGenre: 'House', artist: 'Artist A', genre: 'deep house', style: 'Deep House',
      });

      const [spotifyRead] = reads(calls, 'spotify_liked');
      const [vinylRead] = reads(calls, 'physical_media');
      expect(argsOf(spotifyRead, 'eq')).toEqual([['user_id', 'user-1'], ['super_genre', 'House'], ['artist', 'Artist A']]);
      expect(argsOf(vinylRead, 'eq')).toEqual([['user_id', 'user-1'], ['super_genre', 'House'], ['artist', 'Artist A']]);
      expect(argsOf(vinylRead, 'contains')).toEqual([]);
    });
  });

  describe('bulkAutoConfirmTier1', () => {
    it('confirms Tier 1 results in both tables and returns a count per source', async () => {
      const calls = mockSupabase(LIBRARY);

      const counts = await ReviewQueueService.bulkAutoConfirmTier1('user-1');

      expect(counts).toEqual({ spotify: 1, vinyl: 1 });
      expect(queriesOn(calls, 'track_matches', 'upsert')).toHaveLength(1);
      expect(queriesOn(calls, 'vinyl_track_matches', 'upsert')).toHaveLength(1);
      expect(reads(calls, 'local_mp3s')).toHaveLength(1);
    });

    it('counts 0 for a source the filter leaves out, and writes nothing there', async () => {
      const calls = mockSupabase(LIBRARY);

      const counts = await ReviewQueueService.bulkAutoConfirmTier1('user-1', { source: 'spotify' });

      expect(counts).toEqual({ spotify: 1, vinyl: 0 });
      expect(calls.filter(call => call.table === 'vinyl_track_matches')).toEqual([]);
    });
  });

  describe('writes go to the table for the row source', () => {
    const cases: { name: string; run: (track: QueueTrackRef) => Promise<unknown>; method: string }[] = [
      { name: 'confirmMatch', run: t => ReviewQueueService.confirmMatch(t, 'l2', { method: 'manual', source: 'human' }), method: 'upsert' },
      { name: 'rejectCandidate', run: t => ReviewQueueService.rejectCandidate(t, 'l2', { method: 'tier2_core' }), method: 'upsert' },
      { name: 'confirmTrueMissing', run: t => ReviewQueueService.confirmTrueMissing(t), method: 'insert' },
    ];

    for (const { name, run, method } of cases) {
      it(`${name}: Spotify rows write track_matches`, async () => {
        const calls = mockSupabase({});
        await run(SPOTIFY_TRACK);
        expect(queriesOn(calls, 'track_matches', method)).toHaveLength(1);
        expect(calls.filter(call => call.table === 'vinyl_track_matches')).toEqual([]);
      });

      it(`${name}: vinyl rows write vinyl_track_matches`, async () => {
        const calls = mockSupabase({});
        await run(VINYL_TRACK);
        const [write] = queriesOn(calls, 'vinyl_track_matches', method);
        expect(argsOf(write, method)[0][0]).toMatchObject({ physical_media_id: 'r1', track_index: 1 });
        expect(calls.filter(call => call.table === 'track_matches')).toEqual([]);
      });
    }

    it('undoDecision deletes from the table named by the source', async () => {
      const calls = mockSupabase({});

      await ReviewQueueService.undoDecision({ source: 'spotify', trackMatchId: 'tm1' });
      await ReviewQueueService.undoDecision({ source: 'vinyl', trackMatchId: 'vm1' });

      expect(argsOf(queriesOn(calls, 'track_matches', 'delete')[0], 'eq')).toEqual([['id', 'tm1']]);
      expect(argsOf(queriesOn(calls, 'vinyl_track_matches', 'delete')[0], 'eq')).toEqual([['id', 'vm1']]);
    });
  });
});

describe('mergeBySource', () => {
  const s = (id: string, artist: string, title: string) =>
    ({ source: 'spotify' as const, spotifyTrack: spotify(id, title, artist), localTrack: null as never, trackMatchId: null });
  const v = (trackIndex: number, artist: string, title: string) => ({
    source: 'vinyl' as const,
    vinylTrack: {
      recordId: 'r', recordTitle: 'R', recordArtist: artist, coverImageUrl: null, super_genre: null,
      position: 'A1', title, trackIndex,
    },
    localTrack: null as never,
    trackMatchId: null,
  });
  const keys = (rows: { source: string }[]) => rows.map(row => queueTrackKey(queueTrackRef(row as never)));

  it('mixes the sources by artist, then title, ignoring case and accents', () => {
    const merged = mergeBySource<ReturnType<typeof s> | ReturnType<typeof v>>(
      [s('1', 'Moodymann', 'Shades'), s('2', 'aphex twin', 'Xtal')],
      [v(0, 'Âphex Twin', 'Ageispolis'), v(1, 'Kerri Chandler', 'Rain')]
    );
    expect(keys(merged)).toEqual(['vinyl:r:0', 'spotify:2', 'vinyl:r:1', 'spotify:1']);
  });

  it('keeps Spotify first on a tie', () => {
    const merged = mergeBySource<ReturnType<typeof s> | ReturnType<typeof v>>(
      [s('1', 'Kerri Chandler', 'Rain')],
      [v(0, 'Kerri Chandler', 'rain')]
    );
    expect(keys(merged)).toEqual(['spotify:1', 'vinyl:r:0']);
  });

  it('keeps one source in its own order', () => {
    const spotifyOnly = [s('1', 'Zed', 'B'), s('2', 'Abe', 'A')];
    expect(mergeBySource(spotifyOnly, [])).toBe(spotifyOnly);
    const vinylOnly = [v(1, 'Zed', 'B'), v(0, 'Abe', 'A')];
    expect(mergeBySource([], vinylOnly)).toBe(vinylOnly);
  });
});

describe('sourcesFor', () => {
  it('reads All, a missing filter, and a single source', () => {
    expect(sourcesFor('all')).toEqual(['spotify', 'vinyl']);
    expect(sourcesFor()).toEqual(['spotify', 'vinyl']);
    expect(sourcesFor('vinyl')).toEqual(['vinyl']);
  });
});

describe('queueFilterOptions', () => {
  const genrePairs = [
    { genre: 'deep house', artist: 'Kerri Chandler' },
    { genre: 'garage', artist: 'Todd Edwards' },
    { genre: null, artist: 'No Genre Artist' },
  ];
  const stylePairs = [
    { style: 'Deep House', artist: 'Kerri Chandler' },
    { style: 'Garage House', artist: 'Masters At Work' },
    { style: null, artist: 'No Style Artist' },
  ];

  it('offers genres only for Spotify, narrowing the artists by genre', () => {
    expect(queueFilterOptions('spotify', genrePairs, stylePairs, { genre: 'garage', style: 'Deep House' })).toEqual({
      genres: ['deep house', 'garage'],
      styles: [],
      artists: ['Todd Edwards'],
    });
  });

  it('offers styles only for Vinyl, narrowing the artists by style', () => {
    expect(queueFilterOptions('vinyl', genrePairs, stylePairs, { genre: 'garage', style: 'Deep House' })).toEqual({
      genres: [],
      styles: ['Deep House', 'Garage House'],
      artists: ['Kerri Chandler'],
    });
  });

  it('offers artists from both sources for All, once each, and no genre or style', () => {
    expect(queueFilterOptions('all', genrePairs, stylePairs, { genre: 'garage', style: 'Deep House' })).toEqual({
      genres: [],
      styles: [],
      artists: ['Kerri Chandler', 'Masters At Work', 'No Genre Artist', 'No Style Artist', 'Todd Edwards'],
    });
  });
});

describe('TrackMatchingService.fetchStyleArtistPairs', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns each distinct (style, artist) pair once, with null for records with no styles', async () => {
    const calls = mockSupabase({
      physical_media: [
        { styles: ['Deep House', 'Garage House'], artist: 'Kerri Chandler' },
        { styles: ['Deep House'], artist: 'Kerri Chandler' },
        { styles: [], artist: 'Moodymann' },
        { styles: null, artist: 'Theo Parrish' },
      ],
    });

    const pairs = await TrackMatchingService.fetchStyleArtistPairs('user-1', 'House');

    expect(pairs).toEqual([
      { style: 'Deep House', artist: 'Kerri Chandler' },
      { style: 'Garage House', artist: 'Kerri Chandler' },
      { style: null, artist: 'Moodymann' },
      { style: null, artist: 'Theo Parrish' },
    ]);
    const [read] = calls;
    expect(argsOf(read, 'select')).toEqual([['styles, artist']]);
    expect(argsOf(read, 'eq')).toEqual([['user_id', 'user-1'], ['super_genre', 'House']]);
    expect(argsOf(read, 'not')).toEqual([['tracklist', 'is', null]]);
  });
});
