import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import {
  createReviewQueueMutations,
  reviewQueueBaseKey,
  reviewQueueQueryKey,
} from '@/hooks/useReviewQueue';
import { withSpotifyTrackPatched, withoutSpotifyTrack } from '@/hooks/useMatchReview';
import { DuplicateDetectionService } from '@/services/duplicateDetection.service';
import {
  ReviewQueueService,
  type QueueConfirmedMissing,
  type QueueNotWanted,
  type QueueReviewItem,
  type QueueTrackRef,
  type ReviewQueue,
} from '@/services/reviewQueue.service';
import type { VinylFlatTrack } from '@/services/trackMatching.service';

/**
 * Tests for the combined review queue mutations (MAK-222). They mirror useMatchReview.test.ts:
 * the suite runs without a DOM, so mutation options are run through a MutationObserver.
 */

vi.mock('@/contexts/NewAuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('@/services/reviewQueue.service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/reviewQueue.service')>()),
  ReviewQueueService: {
    getQueue: vi.fn(),
    bulkAutoConfirmTier1: vi.fn(),
    confirmMatch: vi.fn(),
    rejectCandidate: vi.fn(),
    confirmTrueMissing: vi.fn(),
    markNotWanted: vi.fn(),
    undoDecision: vi.fn(),
  },
}));
vi.mock('@/services/duplicateDetection.service', () => ({
  DuplicateDetectionService: { unlikeTrack: vi.fn() },
}));

const USER_ID = 'user-123';
const FILTERS = { source: 'all' as const, superGenre: 'House', artist: 'Kerri Chandler' };
const QUEUE_KEY = reviewQueueQueryKey(USER_ID, FILTERS);

function spotifyItem(id: string): QueueReviewItem {
  return {
    source: 'spotify',
    spotifyTrack: {
      id, spotify_id: `sp-${id}`, title: `Track ${id}`, artist: 'Kerri Chandler', primary_artist: 'Kerri Chandler',
      album: null, genre: null, super_genre: 'House', super_genre_manual_override: false,
    },
    candidate: null,
    tier: null,
    rejectedMp3Ids: [],
  };
}

function vinylTrack(recordId: string, trackIndex: number): VinylFlatTrack {
  return {
    recordId, recordTitle: 'Record', recordArtist: 'Kerri Chandler', coverImageUrl: null, super_genre: 'House',
    position: `A${trackIndex + 1}`, title: `Side track ${trackIndex}`, trackIndex,
  };
}

function vinylItem(recordId: string, trackIndex: number): QueueReviewItem {
  return { source: 'vinyl', vinylTrack: vinylTrack(recordId, trackIndex), candidate: null, tier: null, rejectedMp3Ids: [] };
}

function missingRow(item: QueueReviewItem, trackMatchId: string): QueueConfirmedMissing {
  const fields = { trackMatchId, failureCategory: null, notes: null, reviewedAt: '2026-12-10T00:00:00.000Z' };
  return item.source === 'spotify'
    ? { source: 'spotify', spotifyTrack: item.spotifyTrack, ...fields }
    : { source: 'vinyl', vinylTrack: item.vinylTrack, ...fields };
}

const S1 = spotifyItem('s1');
const S2 = spotifyItem('s2');
const V0 = vinylItem('r1', 0);
const V1 = vinylItem('r1', 1);

const SPOTIFY_REF: QueueTrackRef = { source: 'spotify', spotifyLikedId: 's1' };
const VINYL_REF: QueueTrackRef = { source: 'vinyl', vinylTrack: vinylTrack('r1', 1) };

function queueOf(
  toReview: QueueReviewItem[],
  confirmedMissing: QueueConfirmedMissing[] = [],
  notWanted: QueueNotWanted[] = []
): ReviewQueue {
  return { autoConfirmed: [], toReview, confirmedMissing, notWanted, localTracks: [] };
}

type VinylItem = Extract<QueueReviewItem, { source: 'vinyl' }>;

function setup() {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const toast = vi.fn();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const mutations = createReviewQueueMutations({ queryClient, toast, userId: USER_ID });
  const run = <TData, TVariables>(
    options: { mutationFn: (variables: TVariables) => TData | Promise<TData> },
    variables: TVariables
  ) => new MutationObserver(queryClient, options as never).mutate(variables as never) as Promise<TData>;
  const cached = () => queryClient.getQueryData<ReviewQueue>(QUEUE_KEY);
  return { queryClient, toast, invalidate, mutations, run, cached };
}

const keysOf = (rows: QueueReviewItem[] | QueueConfirmedMissing[] | QueueNotWanted[] | undefined) =>
  rows?.map(row => (row.source === 'spotify' ? row.spotifyTrack.id : `${row.vinylTrack.recordId}:${row.vinylTrack.trackIndex}`));

describe('reviewQueueQueryKey', () => {
  it('puts the source and the filters it uses in the key, under the per-user base key', () => {
    expect(reviewQueueQueryKey(USER_ID, { source: 'spotify', superGenre: 'House', genre: 'deep house', style: 'Garage House' }))
      .toEqual(['review_queue', USER_ID, 'spotify', 'House', 'all', 'deep house', 'all']);
    expect(reviewQueueQueryKey(USER_ID, { source: 'vinyl', genre: 'deep house', style: 'Garage House' }))
      .toEqual(['review_queue', USER_ID, 'vinyl', 'all', 'all', 'all', 'Garage House']);
    expect(QUEUE_KEY.slice(0, 2)).toEqual([...reviewQueueBaseKey(USER_ID)]);
  });

  it('reads a missing source as All, which uses neither genre nor style', () => {
    expect(reviewQueueQueryKey(USER_ID, { genre: 'deep house', style: 'Garage House' }))
      .toEqual(['review_queue', USER_ID, 'all', 'all', 'all', 'all', 'all']);
  });
});

describe('useReviewQueue mutations — services and invalidation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ReviewQueueService.bulkAutoConfirmTier1).mockResolvedValue({ spotify: 3, vinyl: 2 });
    vi.mocked(ReviewQueueService.confirmMatch).mockResolvedValue('tm-confirmed');
    vi.mocked(ReviewQueueService.rejectCandidate).mockResolvedValue('tm-rejected');
    vi.mocked(ReviewQueueService.confirmTrueMissing).mockResolvedValue('tm-missing');
    vi.mocked(ReviewQueueService.undoDecision).mockResolvedValue(undefined);
  });

  // The queue, and the Vinyl tab's detail panel, which shows the same decisions.
  const expectQueueInvalidated = (invalidate: ReturnType<typeof setup>['invalidate']) => {
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['review_queue', USER_ID] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vinyl-record-review', USER_ID] });
  };

  it("marks an open record's panel data stale, so a decision shows without a reload", async () => {
    const { mutations, run, queryClient } = setup();
    const panelKey = ['vinyl-record-review', USER_ID, 'r1'];
    queryClient.setQueryData(panelKey, []);

    await run(mutations.confirmTrueMissing, { track: VINYL_REF });

    expect(queryClient.getQueryState(panelKey)?.isInvalidated).toBe(true);
  });

  it('bulkAutoConfirmTier1 returns the counts per source and invalidates the queue', async () => {
    const { mutations, run, invalidate } = setup();

    await expect(run(mutations.bulkAutoConfirmTier1, FILTERS)).resolves.toEqual({ spotify: 3, vinyl: 2 });

    expect(ReviewQueueService.bulkAutoConfirmTier1).toHaveBeenCalledWith(USER_ID, FILTERS);
    expectQueueInvalidated(invalidate);
  });

  it.each([
    ['Spotify', SPOTIFY_REF],
    ['vinyl', VINYL_REF],
  ])('passes a %s row through to the queue service with its source', async (_label, track) => {
    const { mutations, run } = setup();
    const confirm = { method: 'manual', source: 'human' } as const;
    const reject = { method: 'tier2_core' } as const;

    await run(mutations.confirmMatch, { track, mp3Id: 'm1', options: confirm });
    await run(mutations.rejectCandidate, { track, mp3Id: 'm1', options: reject });
    await run(mutations.confirmTrueMissing, { track });

    expect(ReviewQueueService.confirmMatch).toHaveBeenCalledWith(track, 'm1', confirm);
    expect(ReviewQueueService.rejectCandidate).toHaveBeenCalledWith(track, 'm1', reject);
    expect(ReviewQueueService.confirmTrueMissing).toHaveBeenCalledWith(track, undefined);
  });

  it('undoDecision names the source table', async () => {
    const { mutations, run, invalidate } = setup();

    await run(mutations.undoDecision, { source: 'vinyl', trackMatchId: 'vm1' });

    expect(ReviewQueueService.undoDecision).toHaveBeenCalledWith({ source: 'vinyl', trackMatchId: 'vm1' });
    expectQueueInvalidated(invalidate);
  });
});

describe('useReviewQueue mutations — the decided row leaves the queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ReviewQueueService.confirmMatch).mockResolvedValue('tm-confirmed');
    vi.mocked(ReviewQueueService.rejectCandidate).mockResolvedValue('tm-rejected');
    vi.mocked(ReviewQueueService.confirmTrueMissing).mockResolvedValue('vm-missing');
    vi.mocked(ReviewQueueService.undoDecision).mockResolvedValue(undefined);
  });

  it('removes only the confirmed vinyl track, not its record neighbour or a Spotify row', async () => {
    const { mutations, run, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, V0, V1]));

    await run(mutations.confirmMatch, { track: VINYL_REF, mp3Id: 'm1', options: { method: 'manual', source: 'human' } });

    expect(keysOf(cached()?.toReview)).toEqual(['s1', 'r1:0']);
  });

  it('removes a confirmed Spotify track', async () => {
    const { mutations, run, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, S2, V0]));

    await run(mutations.confirmMatch, { track: SPOTIFY_REF, mp3Id: 'm1', options: { method: 'manual', source: 'human' } });

    expect(keysOf(cached()?.toReview)).toEqual(['s2', 'r1:0']);
  });

  it('moves a vinyl track to Confirmed Missing with its source and the new row id', async () => {
    const { mutations, run, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, V1]));

    await run(mutations.confirmTrueMissing, { track: VINYL_REF, options: { notes: 'vinyl only' } });

    expect(keysOf(cached()?.toReview)).toEqual(['s1']);
    expect(cached()?.confirmedMissing).toEqual([
      expect.objectContaining({
        source: 'vinyl',
        trackMatchId: 'vm-missing',
        vinylTrack: expect.objectContaining({ recordId: 'r1', trackIndex: 1 }),
        notes: 'vinyl only',
      }),
    ]);
  });

  it('moves a Spotify track to Confirmed Missing with its source', async () => {
    const { mutations, run, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1]));

    await run(mutations.confirmTrueMissing, { track: SPOTIFY_REF });

    expect(cached()?.confirmedMissing).toEqual([
      expect.objectContaining({ source: 'spotify', spotifyTrack: expect.objectContaining({ id: 's1' }) }),
    ]);
  });

  it('keeps the track after rejectCandidate', async () => {
    const { mutations, run, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, V1]));

    await run(mutations.rejectCandidate, { track: VINYL_REF, mp3Id: 'm1', options: { method: 'tier2_core' } });

    expect(keysOf(cached()?.toReview)).toEqual(['s1', 'r1:1']);
  });

  it('undoDecision drops only the row from the named source', async () => {
    const { mutations, run, queryClient, cached } = setup();
    // The same id in both tables can't happen with uuids, but the source still has to match.
    queryClient.setQueryData(QUEUE_KEY, queueOf([], [missingRow(S1, 'id-1'), missingRow(V0, 'id-1'), missingRow(V1, 'id-2')]));

    await run(mutations.undoDecision, { source: 'vinyl', trackMatchId: 'id-1' });

    expect(keysOf(cached()?.confirmedMissing)).toEqual(['s1', 'r1:1']);
  });
});

describe('useReviewQueue mutations — not wanted (MAK-239)', () => {
  const V2 = vinylItem('r1', 2);
  const OTHER = vinylItem('r2', 0);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ReviewQueueService.markNotWanted).mockResolvedValue(['nw-1', 'nw-2']);
    vi.mocked(ReviewQueueService.undoDecision).mockResolvedValue(undefined);
  });

  it("passes the rows' vinyl tracks to the service", async () => {
    const { mutations, run } = setup();

    await run(mutations.markNotWanted, { rows: [V0, V2] as VinylItem[] });

    expect(ReviewQueueService.markNotWanted).toHaveBeenCalledWith([
      expect.objectContaining({ recordId: 'r1', trackIndex: 0 }),
      expect.objectContaining({ recordId: 'r1', trackIndex: 2 }),
    ]);
  });

  it('moves the marked rows to Not wanted with their new row ids, and leaves the rest', async () => {
    const { mutations, run, queryClient, cached, invalidate } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, V0, V1, V2, OTHER]));

    await run(mutations.markNotWanted, { rows: [V0, V2] as VinylItem[] });

    expect(keysOf(cached()?.toReview)).toEqual(['s1', 'r1:1', 'r2:0']);
    expect(keysOf(cached()?.notWanted)).toEqual(['r1:0', 'r1:2']);
    expect(cached()?.notWanted.map(row => row.trackMatchId)).toEqual(['nw-1', 'nw-2']);
    expect(cached()?.confirmedMissing).toEqual([]);
    expect(invalidate).toHaveBeenCalled();
  });

  it('undoDecision drops the row from Not wanted', async () => {
    const { mutations, run, queryClient, cached } = setup();
    const notWanted = (item: QueueReviewItem, trackMatchId: string): QueueNotWanted => ({
      source: 'vinyl', vinylTrack: (item as VinylItem).vinylTrack, trackMatchId, reviewedAt: null,
    });
    queryClient.setQueryData(QUEUE_KEY, queueOf([], [], [notWanted(V0, 'nw-1'), notWanted(V2, 'nw-2')]));

    await run(mutations.undoDecision, { source: 'vinyl', trackMatchId: 'nw-1' });

    expect(keysOf(cached()?.notWanted)).toEqual(['r1:2']);
  });

  it('shows a toast when marking fails', async () => {
    vi.mocked(ReviewQueueService.markNotWanted).mockRejectedValue(new Error('duplicate key value'));
    const { mutations, run, toast } = setup();

    await expect(run(mutations.markNotWanted, { rows: [V0] as VinylItem[] })).rejects.toThrow('duplicate key value');

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Could not mark not wanted', variant: 'destructive' })
    );
  });
});

describe('useReviewQueue mutations — unlike and Spotify edits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(DuplicateDetectionService.unlikeTrack).mockResolvedValue(undefined);
  });

  it('unlikeTrack drops the Spotify track from every group and keeps vinyl rows', async () => {
    const { mutations, run, queryClient, cached, invalidate } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([S1, V0], [missingRow(S1, 'tm1'), missingRow(V1, 'vm1')]));

    await run(mutations.unlikeTrack, { spotifyLikedId: 's1', spotifyId: 'sp-s1' });

    expect(DuplicateDetectionService.unlikeTrack).toHaveBeenCalledWith('sp-s1', USER_ID);
    expect(keysOf(cached()?.toReview)).toEqual(['r1:0']);
    expect(keysOf(cached()?.confirmedMissing)).toEqual(['r1:1']);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['review_queue', USER_ID] });
  });

  it('withSpotifyTrackPatched and withoutSpotifyTrack leave vinyl rows untouched', () => {
    const queue = queueOf([S1, V0]);

    const patched = withSpotifyTrackPatched(queue, 's1', { super_genre: 'Jazz', super_genre_manual_override: true });
    expect(patched.toReview[0]).toMatchObject({ spotifyTrack: { super_genre: 'Jazz' } });
    expect(patched.toReview[1]).toBe(V0);

    expect(withoutSpotifyTrack(queue, 's1').toReview).toEqual([V0]);
  });
});

describe('useReviewQueue mutations — errors', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['confirmMatch', 'Could not confirm match', { track: VINYL_REF, mp3Id: 'm1', options: { method: 'manual', source: 'human' } }],
    ['rejectCandidate', 'Could not reject candidate', { track: VINYL_REF, mp3Id: 'm1', options: { method: 'tier2_core' } }],
    ['confirmTrueMissing', 'Could not confirm missing', { track: VINYL_REF }],
    ['undoDecision', 'Could not undo decision', { source: 'vinyl', trackMatchId: 'vm1' }],
    ['bulkAutoConfirmTier1', 'Could not confirm exact matches', FILTERS],
  ] as const)('%s shows a destructive toast and does not invalidate', async (name, title, variables) => {
    const { mutations, run, invalidate, toast, queryClient, cached } = setup();
    queryClient.setQueryData(QUEUE_KEY, queueOf([V1]));
    vi.mocked(ReviewQueueService[name]).mockRejectedValue(new Error('row level security'));

    await expect(run(mutations[name] as never, variables)).rejects.toThrow('row level security');

    expect(toast).toHaveBeenCalledWith({ title, description: 'row level security', variant: 'destructive' });
    expect(invalidate).not.toHaveBeenCalled();
    expect(cached()?.toReview).toHaveLength(1);
  });

  it('bulkAutoConfirmTier1 and unlikeTrack fail without a signed-in user', async () => {
    const queryClient = new QueryClient();
    const mutations = createReviewQueueMutations({ queryClient, toast: vi.fn(), userId: undefined });

    await expect(new MutationObserver(queryClient, mutations.bulkAutoConfirmTier1).mutate(FILTERS))
      .rejects.toThrow('Sign in to review matches.');
    await expect(
      new MutationObserver(queryClient, mutations.unlikeTrack).mutate({ spotifyLikedId: 's1', spotifyId: 'sp-s1' })
    ).rejects.toThrow('Sign in to unlike tracks.');
    expect(ReviewQueueService.bulkAutoConfirmTier1).not.toHaveBeenCalled();
  });
});
