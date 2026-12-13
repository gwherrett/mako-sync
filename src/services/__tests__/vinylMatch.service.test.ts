import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DB_BATCH_SIZE } from '../reviewDecisions';
import { VinylMatchService, vinylTrackKey, type VinylTrackMatchDecision, type VinylTrackRef } from '../vinylMatch.service';
import type { LocalTrack } from '../trackMatchingEngine';
import { argsOf, mockSupabase, queriesOn, type QueryCall } from './supabaseQuery.mock';

/** Tests for VinylMatchService (MAK-222). They mirror manualMatch.service.test.ts. */

const NOW = '2026-12-12T12:00:00.000Z';
const TABLE = 'vinyl_track_matches';
const ON_CONFLICT = 'physical_media_id,track_index,mp3_id';

/** The vinyl_track_matches queries that called `method`, in order. */
function queriesWith(calls: QueryCall[], method: string): QueryCall[] {
  return queriesOn(calls, TABLE, method);
}

function local(id: string, title: string, artist: string): LocalTrack {
  return { id, title, artist, primary_artist: artist, album: 'Album', genre: null, file_path: `/music/${id}.mp3` };
}

type Entry = { position: string; title: string; type_?: string };

function record(id: string, artist: string, tracklist: Entry[]) {
  return { id, user_id: 'user-1', artist, title: `Record ${id}`, super_genre: 'House', styles: ['Deep House'], tracklist };
}

function decision(
  id: string,
  recordId: string,
  trackIndex: number,
  mp3Id: string | null,
  isConfirmed: boolean | null,
  extra: Partial<VinylTrackMatchDecision> = {}
): VinylTrackMatchDecision {
  return {
    id, physical_media_id: recordId, track_index: trackIndex, track_position: 'A1', track_title: 'Title',
    mp3_id: mp3Id, is_confirmed: isConfirmed, match_method: 'manual', match_confidence: null,
    matched_at: '2026-12-01T00:00:00.000Z', source: 'human', reviewed_at: '2026-12-01T00:00:00.000Z',
    failure_category: null, notes: null, not_wanted: false,
    ...extra,
  };
}

/**
 * One vinyl track per tier. r1 opens with a side heading, so its tracks sit at indexes 1-3:
 * track_index counts entries before headings are skipped.
 */
const LIBRARY = {
  local_mp3s: [
    local('l1', 'Track One', 'Artist A'),
    local('l2', 'Track Name (Original Mix)', 'Artist A'),
    local('l3', 'Another Song', 'Artist B'),
    local('l4', 'Unrelated', 'Artist A'),
  ],
  physical_media: [
    record('r1', 'Artist A', [
      { position: '', title: 'Side A', type_: 'heading' },
      { position: 'A1', title: 'Track One' },                 // tier 1
      { position: 'A2', title: 'Track Name (Extended Mix)' }, // tier 2
      { position: 'B1', title: 'Missing Track' },             // no match
    ]),
    record('r2', 'Artist B', [{ position: 'A1', title: 'Anothr Song' }]), // tier 3
  ],
};

const TRACK: VinylTrackRef = { recordId: 'r1', trackIndex: 2, position: 'A2', title: 'Track Name (Extended Mix)' };

function summarise(review: Awaited<ReturnType<typeof VinylMatchService.getCandidatesForReview>>) {
  const key = (row: { vinylTrack: { recordId: string; trackIndex: number } }) =>
    vinylTrackKey(row.vinylTrack.recordId, row.vinylTrack.trackIndex);
  return {
    autoConfirmed: review.autoConfirmed.map(m => `${key(m)}→${m.localTrack.id}`),
    toReview: review.toReview.map(r => `${key(r)}→${r.candidate?.id ?? 'none'} (tier ${r.tier})`),
    confirmedMissing: review.confirmedMissing.map(key),
    notWanted: review.notWanted.map(key),
  };
}

describe('VinylMatchService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ---------------------------------------------------------------------------
  // getCandidatesForReview
  // ---------------------------------------------------------------------------

  describe('getCandidatesForReview', () => {
    it('puts Tier 1 results in autoConfirmed and Tier 2, Tier 3 and no-match results in toReview', async () => {
      mockSupabase({ ...LIBRARY, [TABLE]: [] });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(summarise(review)).toEqual({
        autoConfirmed: ['r1:1→l1'],
        toReview: ['r1:2→l2 (tier 2)', 'r1:3→none (tier null)', 'r2:0→l3 (tier 3)'],
        confirmedMissing: [],
        notWanted: [],
      });
      expect(review.autoConfirmed[0].trackMatchId).toBeNull();
      expect(review.toReview[2].similarity).toBeGreaterThanOrEqual(85);
      expect(review.toReview[0]).not.toHaveProperty('similarity');
      expect(review.toReview[0].vinylTrack).toMatchObject({ recordId: 'r1', trackIndex: 2, position: 'A2' });
    });

    it('leaves a vinyl track with a confirmed row out of toReview', async () => {
      mockSupabase({
        ...LIBRARY,
        [TABLE]: [
          decision('vm1', 'r1', 2, 'l2', true, { match_method: 'tier2_core' }),
          decision('vm2', 'r1', 3, 'l4', true),                                  // a person's pick for a no-match
          decision('vm3', 'r1', 1, 'l1', true, { source: 'engine', reviewed_at: null }),
        ],
      });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(summarise(review)).toEqual({
        autoConfirmed: ['r1:1→l1'],
        toReview: ['r2:0→l3 (tier 3)'],
        confirmedMissing: [],
        notWanted: [],
      });
      expect(review.autoConfirmed[0].trackMatchId).toBe('vm3');
    });

    it('does not suggest a rejected pair again', async () => {
      mockSupabase({
        ...LIBRARY,
        [TABLE]: [
          decision('vm1', 'r1', 1, 'l1', false, { match_method: 'tier1_exact' }),
          decision('vm2', 'r1', 2, 'l2', false, { match_method: 'tier2_core' }),
        ],
      });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(summarise(review)).toEqual({
        autoConfirmed: [],
        toReview: ['r1:1→none (tier null)', 'r1:2→none (tier null)', 'r1:3→none (tier null)', 'r2:0→l3 (tier 3)'],
        confirmedMissing: [],
        notWanted: [],
      });
      expect(review.toReview[0].rejectedMp3Ids).toEqual(['l1']);
      expect(review.toReview[1].rejectedMp3Ids).toEqual(['l2']);
    });

    it('lists tracks confirmed as missing in confirmedMissing', async () => {
      mockSupabase({
        ...LIBRARY,
        [TABLE]: [decision('vm1', 'r1', 3, null, true, { failure_category: 'unknown', notes: 'vinyl only' })],
      });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(summarise(review).confirmedMissing).toEqual(['r1:3']);
      expect(review.confirmedMissing[0]).toMatchObject({
        trackMatchId: 'vm1',
        failureCategory: 'unknown',
        notes: 'vinyl only',
        reviewedAt: '2026-12-01T00:00:00.000Z',
        vinylTrack: { recordId: 'r1', trackIndex: 3, title: 'Missing Track' },
      });
    });

    it('keeps decisions on the same record apart by track_index', async () => {
      // A decision on r1 index 0 (the heading) must not leak to r1's real tracks.
      mockSupabase({ ...LIBRARY, [TABLE]: [decision('vm1', 'r1', 0, null, true)] });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(review.confirmedMissing).toEqual([]);
      expect(review.toReview).toHaveLength(3);
    });

    it("reads the user's decisions through physical_media, past the first 1000 rows", async () => {
      const records = Array.from({ length: 1500 }, (_, i) => record(`r${i}`, `Artist ${i}`, [{ position: 'A1', title: `T${i}` }]));
      const decisions = records.map((r, i) => decision(`vm${i}`, r.id, 0, null, true));
      const calls = mockSupabase({ local_mp3s: [], physical_media: records, [TABLE]: decisions });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(review.confirmedMissing).toHaveLength(1500);
      const reads = queriesWith(calls, 'range');
      expect(reads.map(read => argsOf(read, 'range')[0])).toEqual([[0, 999], [1000, 1999]]);
      for (const read of reads) {
        expect(argsOf(read, 'select')[0][0]).toContain('physical_media!inner(user_id)');
        expect(argsOf(read, 'eq')).toEqual([['physical_media.user_id', 'user-1']]);
        expect(argsOf(read, 'order')).toEqual([['id']]);
      }
    });

    it('does not read vinyl_track_matches when the filtered subset is empty', async () => {
      const calls = mockSupabase({ local_mp3s: [], physical_media: [], [TABLE]: [] });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(review).toEqual({ autoConfirmed: [], toReview: [], confirmedMissing: [], notWanted: [], localTracks: [] });
      expect(calls.filter(call => call.table === TABLE)).toEqual([]);
    });

    it('reuses local tracks passed in instead of reading local_mp3s', async () => {
      const calls = mockSupabase({ physical_media: LIBRARY.physical_media, [TABLE]: [] });

      const review = await VinylMatchService.getCandidatesForReview('user-1', {}, LIBRARY.local_mp3s);

      expect(summarise(review).autoConfirmed).toEqual(['r1:1→l1']);
      expect(calls.filter(call => call.table === 'local_mp3s')).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // getRecordReview
  // ---------------------------------------------------------------------------

  describe('getRecordReview', () => {
    const R1 = LIBRARY.physical_media[0] as unknown as Parameters<typeof VinylMatchService.getRecordReview>[0];

    it("applies the record's saved decisions to the engine results, keyed by tracklist index", async () => {
      const calls = mockSupabase({
        [TABLE]: [
          decision('vm1', 'r1', 3, null, true, { notes: 'white label' }), // B1: confirmed missing
          decision('vm2', 'r1', 2, 'l4', true),                            // A2: a person's pick
        ],
      });

      const reviews = await VinylMatchService.getRecordReview(R1, LIBRARY.local_mp3s);

      expect(reviews.map(r => [r.vinylTrack.trackIndex, r.vinylTrack.position, r.review.status])).toEqual([
        [1, 'A1', 'matched'],
        [2, 'A2', 'matched'],
        [3, 'B1', 'confirmedMissing'],
      ]);
      expect(reviews[0].review).toMatchObject({ mp3Id: 'l1', decisionId: null });
      expect(reviews[1].review).toMatchObject({ mp3Id: 'l4', decisionId: 'vm2' });
      // Only this record's decisions are read.
      const [read] = calls.filter(call => call.table === TABLE);
      expect(argsOf(read, 'eq')).toEqual([['physical_media_id', 'r1']]);
      expect(calls.filter(call => call.table !== TABLE)).toEqual([]);
    });

    it('leaves core-title and fuzzy candidates in review when nothing is saved', async () => {
      mockSupabase({ [TABLE]: [] });

      const reviews = await VinylMatchService.getRecordReview(R1, LIBRARY.local_mp3s);

      expect(reviews.map(r => r.review.status)).toEqual(['matched', 'review', 'review']);
      expect(reviews[1].review).toMatchObject({ candidate: { id: 'l2' }, tier: 2 });
      expect(reviews[2].review).toMatchObject({ candidate: null, tier: null });
    });

    it('reads nothing for a record with only headings', async () => {
      const calls = mockSupabase({});
      const headingsOnly = { ...R1, tracklist: [{ position: '', title: 'Side A', type_: 'heading' }] } as typeof R1;

      expect(await VinylMatchService.getRecordReview(headingsOnly, LIBRARY.local_mp3s)).toEqual([]);
      expect(calls).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // bulkAutoConfirmTier1
  // ---------------------------------------------------------------------------

  describe('bulkAutoConfirmTier1', () => {
    it('makes 3 upsert calls for 250 Tier 1 candidates', async () => {
      const count = 250;
      const calls = mockSupabase({
        local_mp3s: Array.from({ length: count }, (_, i) => local(`l${i}`, `Track ${i}`, `Artist ${i}`)),
        physical_media: Array.from({ length: count }, (_, i) =>
          record(`r${i}`, `Artist ${i}`, [{ position: 'A1', title: `Track ${i}` }])
        ),
        [TABLE]: [],
      });

      const written = await VinylMatchService.bulkAutoConfirmTier1('user-1');

      expect(written).toBe(count);
      const upserts = queriesWith(calls, 'upsert');
      expect(upserts).toHaveLength(3);
      const batches = upserts.map(call => argsOf(call, 'upsert')[0]);
      expect(batches.map(([rows]) => (rows as unknown[]).length)).toEqual([DB_BATCH_SIZE, DB_BATCH_SIZE, 50]);
      expect(batches.every(([, options]) => (options as { onConflict: string }).onConflict === ON_CONFLICT)).toBe(true);
      expect((batches[0][0] as unknown[])[0]).toEqual({
        physical_media_id: 'r0',
        track_index: 0,
        track_position: 'A1',
        track_title: 'Track 0',
        mp3_id: 'l0',
        is_confirmed: true,
        match_method: 'tier1_exact',
        match_confidence: null,
        source: 'engine',
      });
    });

    it('skips tracks that already have a confirmed row and pairs the person rejected', async () => {
      const calls = mockSupabase({
        local_mp3s: [local('l1', 'One', 'A'), local('l2', 'Two', 'A'), local('l3', 'Three', 'A'), local('l4', 'Four', 'A')],
        physical_media: [
          record('r1', 'A', [
            { position: 'A1', title: 'One' },
            { position: 'A2', title: 'Two' },
            { position: 'B1', title: 'Three' },
            { position: 'B2', title: 'Four' },
          ]),
        ],
        [TABLE]: [
          decision('vm1', 'r1', 0, 'l1', true, { source: 'engine', reviewed_at: null }), // already confirmed
          decision('vm2', 'r1', 1, null, true),                                         // confirmed missing
          decision('vm3', 'r1', 2, 'l3', false, { match_method: 'tier1_exact' }),       // rejected pair
        ],
      });

      const written = await VinylMatchService.bulkAutoConfirmTier1('user-1');

      expect(written).toBe(1);
      const [upsert] = queriesWith(calls, 'upsert');
      expect((argsOf(upsert, 'upsert')[0][0] as { track_index: number }[]).map(r => r.track_index)).toEqual([3]);
    });

    it('writes nothing when there are no Tier 1 results', async () => {
      const calls = mockSupabase({ ...LIBRARY, local_mp3s: [], [TABLE]: [] });

      expect(await VinylMatchService.bulkAutoConfirmTier1('user-1')).toBe(0);
      expect(queriesWith(calls, 'upsert')).toEqual([]);
    });

    it('throws when a batch fails', async () => {
      mockSupabase({ ...LIBRARY, [TABLE]: [] }, { writeErrors: { upsert: { message: 'RLS denied' } } });

      await expect(VinylMatchService.bulkAutoConfirmTier1('user-1'))
        .rejects.toThrow('Failed to auto-confirm vinyl Tier 1 matches after 0 rows: RLS denied');
    });
  });

  // ---------------------------------------------------------------------------
  // confirmMatch
  // ---------------------------------------------------------------------------

  describe('confirmMatch', () => {
    it('upserts a confirmed row naming the record and track, and returns its id', async () => {
      const calls = mockSupabase({});

      const id = await VinylMatchService.confirmMatch(TRACK, 'l2', { method: 'tier2_core', source: 'human' });

      expect(id).toBe('tm-new-1');
      const [upsert] = queriesWith(calls, 'upsert');
      expect(argsOf(upsert, 'upsert')[0]).toEqual([
        {
          physical_media_id: 'r1',
          track_index: 2,
          track_position: 'A2',
          track_title: 'Track Name (Extended Mix)',
          mp3_id: 'l2',
          is_confirmed: true,
          match_method: 'tier2_core',
          match_confidence: null,
          source: 'human',
          reviewed_at: NOW,
        },
        { onConflict: ON_CONFLICT },
      ]);
      expect(argsOf(upsert, 'select')).toEqual([['id']]);
    });

    it("sets the track's other unreviewed rows to false, and only that track's", async () => {
      const calls = mockSupabase({});

      await VinylMatchService.confirmMatch(TRACK, 'l9', { method: 'manual', source: 'human' });

      const vinylCalls = calls.filter(call => call.table === TABLE);
      expect(vinylCalls.map(call => call.ops[0].method)).toEqual(['upsert', 'update']);
      const update = vinylCalls[1];
      expect(argsOf(update, 'update')).toEqual([[{ is_confirmed: false, reviewed_at: NOW }]]);
      expect(argsOf(update, 'eq')).toEqual([['physical_media_id', 'r1'], ['track_index', 2]]);
      expect(argsOf(update, 'is')).toEqual([['is_confirmed', null]]);
    });

    it('throws when the upsert fails, without touching other rows', async () => {
      const calls = mockSupabase({}, { writeErrors: { upsert: { message: 'duplicate key value' } } });

      await expect(VinylMatchService.confirmMatch(TRACK, 'l2', { method: 'manual', source: 'human' }))
        .rejects.toThrow('Failed to confirm match: duplicate key value');
      expect(queriesWith(calls, 'update')).toEqual([]);
    });

    it('says the match was saved when rejecting the other suggestions fails', async () => {
      mockSupabase({}, { writeErrors: { update: { message: 'timeout' } } });

      await expect(VinylMatchService.confirmMatch(TRACK, 'l2', { method: 'manual', source: 'human' }))
        .rejects.toThrow('Saved the decision, but failed to reject the other suggestions: timeout');
    });
  });

  // ---------------------------------------------------------------------------
  // rejectCandidate
  // ---------------------------------------------------------------------------

  describe('rejectCandidate', () => {
    it('upserts a rejected human row and returns its id', async () => {
      const calls = mockSupabase({});

      const id = await VinylMatchService.rejectCandidate(TRACK, 'l2', {
        method: 'tier2_core',
        failureCategory: 'title-version-confusion',
        notes: 'radio edit',
      });

      expect(id).toBe('tm-new-1');
      const [upsert] = queriesWith(calls, 'upsert');
      expect(argsOf(upsert, 'upsert')[0]).toEqual([
        {
          physical_media_id: 'r1',
          track_index: 2,
          track_position: 'A2',
          track_title: 'Track Name (Extended Mix)',
          mp3_id: 'l2',
          is_confirmed: false,
          match_method: 'tier2_core',
          source: 'human',
          reviewed_at: NOW,
          failure_category: 'title-version-confusion',
          notes: 'radio edit',
        },
        { onConflict: ON_CONFLICT },
      ]);
    });

    it('throws when the upsert fails', async () => {
      mockSupabase({}, { writeErrors: { upsert: { message: 'RLS denied' } } });

      await expect(VinylMatchService.rejectCandidate(TRACK, 'l2', { method: 'tier2_core' }))
        .rejects.toThrow('Failed to reject candidate: RLS denied');
    });
  });

  // ---------------------------------------------------------------------------
  // confirmTrueMissing
  // ---------------------------------------------------------------------------

  describe('confirmTrueMissing', () => {
    it('inserts mp3_id: null as a confirmed manual row, then rejects the unreviewed rows', async () => {
      const calls = mockSupabase({});

      const id = await VinylMatchService.confirmTrueMissing(TRACK, { notes: 'not on Spotify either' });

      expect(id).toBe('tm-new-1');
      const [insert] = queriesWith(calls, 'insert');
      expect(argsOf(insert, 'insert')).toEqual([[
        {
          physical_media_id: 'r1',
          track_index: 2,
          track_position: 'A2',
          track_title: 'Track Name (Extended Mix)',
          mp3_id: null,
          is_confirmed: true,
          match_method: 'manual',
          source: 'human',
          reviewed_at: NOW,
          failure_category: null,
          notes: 'not on Spotify either',
        },
      ]]);
      const [update] = queriesWith(calls, 'update');
      expect(argsOf(update, 'eq')).toEqual([['physical_media_id', 'r1'], ['track_index', 2]]);
      expect(queriesWith(calls, 'upsert')).toEqual([]);
    });

    it('throws when the insert fails, without touching other rows', async () => {
      const calls = mockSupabase({}, { writeErrors: { insert: { message: 'duplicate key value' } } });

      await expect(VinylMatchService.confirmTrueMissing(TRACK))
        .rejects.toThrow('Failed to confirm missing: duplicate key value');
      expect(queriesWith(calls, 'update')).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // Not wanted (MAK-239)
  // ---------------------------------------------------------------------------

  describe('not wanted', () => {
    it('puts a not-wanted track in notWanted, not in toReview or confirmedMissing', async () => {
      mockSupabase({
        ...LIBRARY,
        [TABLE]: [
          decision('vm1', 'r1', 2, null, true, { not_wanted: true }),
          decision('vm2', 'r1', 3, null, true),
        ],
      });

      const review = await VinylMatchService.getCandidatesForReview('user-1');

      expect(summarise(review)).toEqual({
        autoConfirmed: ['r1:1→l1'],
        toReview: ['r2:0→l3 (tier 3)'],
        confirmedMissing: ['r1:3'],
        notWanted: ['r1:2'],
      });
      expect(review.notWanted[0]).toMatchObject({ trackMatchId: 'vm1', reviewedAt: '2026-12-01T00:00:00.000Z' });
    });

    it('shows a not-wanted track as notWanted on its record', async () => {
      mockSupabase({ [TABLE]: [decision('vm1', 'r1', 2, null, true, { not_wanted: true })] });

      const reviews = await VinylMatchService.getRecordReview(
        LIBRARY.physical_media[0] as never,
        LIBRARY.local_mp3s
      );

      expect(reviews.map(r => r.review.status)).toEqual(['matched', 'notWanted', 'review']);
    });

    it('inserts one not-wanted row per track, then rejects their unreviewed rows per record', async () => {
      const calls = mockSupabase({});
      const a2: VinylTrackRef = TRACK;
      const b1: VinylTrackRef = { recordId: 'r1', trackIndex: 3, position: 'B1', title: 'Missing Track' };
      const other: VinylTrackRef = { recordId: 'r2', trackIndex: 0, position: 'A1', title: 'Anothr Song' };

      const ids = await VinylMatchService.markNotWanted([a2, b1, other]);

      expect(ids).toEqual(['tm-new-1', 'tm-new-2', 'tm-new-3']);
      const [insert] = queriesWith(calls, 'insert');
      const row = (track: VinylTrackRef) => ({
        physical_media_id: track.recordId,
        track_index: track.trackIndex,
        track_position: track.position,
        track_title: track.title,
        mp3_id: null,
        is_confirmed: true,
        not_wanted: true,
        match_method: 'manual',
        source: 'human',
        reviewed_at: NOW,
      });
      expect(argsOf(insert, 'insert')).toEqual([[[row(a2), row(b1), row(other)]]]);

      const updates = queriesWith(calls, 'update');
      expect(updates.map(update => argsOf(update, 'update'))).toEqual([
        [[{ is_confirmed: false, reviewed_at: NOW }]],
        [[{ is_confirmed: false, reviewed_at: NOW }]],
      ]);
      expect(updates.map(update => [argsOf(update, 'eq'), argsOf(update, 'in'), argsOf(update, 'is')])).toEqual([
        [[['physical_media_id', 'r1']], [['track_index', [2, 3]]], [['is_confirmed', null]]],
        [[['physical_media_id', 'r2']], [['track_index', [0]]], [['is_confirmed', null]]],
      ]);
    });

    it('inserts in batches of DB_BATCH_SIZE', async () => {
      const calls = mockSupabase({});
      const tracks = Array.from({ length: DB_BATCH_SIZE + 1 }, (_, i): VinylTrackRef => ({
        recordId: 'r1', trackIndex: i, position: `A${i}`, title: `Track ${i}`,
      }));

      const ids = await VinylMatchService.markNotWanted(tracks);

      expect(ids).toHaveLength(DB_BATCH_SIZE + 1);
      expect(queriesWith(calls, 'insert').map(insert => (argsOf(insert, 'insert')[0][0] as unknown[]).length))
        .toEqual([DB_BATCH_SIZE, 1]);
    });

    it('writes nothing for no tracks', async () => {
      const calls = mockSupabase({});
      expect(await VinylMatchService.markNotWanted([])).toEqual([]);
      expect(calls).toEqual([]);
    });

    it('throws when the insert fails, without touching other rows', async () => {
      const calls = mockSupabase({}, { writeErrors: { insert: { message: 'duplicate key value' } } });

      await expect(VinylMatchService.markNotWanted([TRACK]))
        .rejects.toThrow('Failed to mark not wanted after 0 tracks: duplicate key value');
      expect(queriesWith(calls, 'update')).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // undoDecision
  // ---------------------------------------------------------------------------

  describe('undoDecision', () => {
    it('deletes the row by id, only if a person reviewed it', async () => {
      const calls = mockSupabase({});

      await VinylMatchService.undoDecision('vm1');

      const [del] = queriesWith(calls, 'delete');
      expect(argsOf(del, 'delete')).toEqual([[{ count: 'exact' }]]);
      expect(argsOf(del, 'eq')).toEqual([['id', 'vm1']]);
      expect(argsOf(del, 'not')).toEqual([['reviewed_at', 'is', null]]);
    });

    it('throws when no reviewed row was deleted', async () => {
      mockSupabase({}, { deleteCount: 0 });

      await expect(VinylMatchService.undoDecision('vm-engine'))
        .rejects.toThrow('No reviewed decision found with id vm-engine');
    });

    it('throws when the delete fails', async () => {
      mockSupabase({}, { writeErrors: { delete: { message: 'RLS denied' } } });

      await expect(VinylMatchService.undoDecision('vm1')).rejects.toThrow('Failed to undo decision: RLS denied');
    });
  });
});
