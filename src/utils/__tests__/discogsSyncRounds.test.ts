import { describe, it, expect, vi } from 'vitest';
import { runSyncRounds, shouldRunAgain, type SyncRoundResult } from '@/utils/discogsSyncRounds';

/** Tests for running Discogs pull sync until nothing is left (MAK-243). */

const round = (fields: Partial<SyncRoundResult>): SyncRoundResult => ({
  pulled: 0, linked: 0, partial: false, errors: [], lengthsAdded: 0, lengthsPending: 0, ...fields,
});

function invokeReturning(rounds: SyncRoundResult[]) {
  const invoke = vi.fn<() => Promise<SyncRoundResult>>();
  for (const r of rounds) invoke.mockResolvedValueOnce(r);
  return invoke;
}

describe('shouldRunAgain', () => {
  it('runs again while lengths are left and the call added some', () => {
    expect(shouldRunAgain(round({ lengthsAdded: 40, lengthsPending: 866 }))).toBe(true);
  });

  it('runs again after a partial import, whose lengths count is unknown', () => {
    expect(shouldRunAgain(round({ pulled: 18, partial: true, lengthsPending: null }))).toBe(true);
  });

  it('stops when nothing is left', () => {
    expect(shouldRunAgain(round({ lengthsAdded: 6, lengthsPending: 0 }))).toBe(false);
  });

  it('stops when a call changed nothing, such as when every remaining release failed', () => {
    expect(shouldRunAgain(round({ lengthsPending: 3, errors: [{ id: 'r1', reason: '502' }] }))).toBe(false);
  });
});

describe('runSyncRounds', () => {
  it('calls until no lengths are left and adds up every call', async () => {
    const invoke = invokeReturning([
      round({ pulled: 2, lengthsAdded: 38, lengthsPending: 50 }),
      round({ lengthsAdded: 40, lengthsPending: 10 }),
      round({ lengthsAdded: 10, lengthsPending: 0, errors: [{ id: 'r1', reason: '502' }] }),
    ]);
    const totals = await runSyncRounds(invoke, { pauseMs: 0 });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(totals).toEqual({
      pulled: 2, linked: 0, lengthsAdded: 88, lengthsPending: 0, unfinished: false,
      errors: [{ id: 'r1', reason: '502' }], rounds: 3,
    });
  });

  it('reports each call\'s running totals', async () => {
    const onRound = vi.fn();
    await runSyncRounds(invokeReturning([
      round({ lengthsAdded: 40, lengthsPending: 10 }),
      round({ lengthsAdded: 10, lengthsPending: 0 }),
    ]), { pauseMs: 0, onRound });
    expect(onRound.mock.calls.map(([t]) => t.lengthsPending)).toEqual([10, 0]);
  });

  it('makes one call when the collection is already in sync', async () => {
    const invoke = invokeReturning([round({})]);
    const totals = await runSyncRounds(invoke, { pauseMs: 0 });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(totals.unfinished).toBe(false);
  });

  it('stops as unfinished when a call gets nowhere', async () => {
    const invoke = invokeReturning([
      round({ lengthsAdded: 5, lengthsPending: 3 }),
      round({ lengthsPending: 3 }),
    ]);
    const totals = await runSyncRounds(invoke, { pauseMs: 0 });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(totals.unfinished).toBe(true);
  });

  it('stops after the most calls one click may make', async () => {
    const invoke = vi.fn(async () => round({ lengthsAdded: 1, lengthsPending: 100 }));
    const totals = await runSyncRounds(invoke, { pauseMs: 0, maxRounds: 3 });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(totals.unfinished).toBe(true);
  });

  it('runs one more call after an older function version, which reports no lengths', async () => {
    const invoke = invokeReturning([
      { pulled: 3, partial: false, errors: [] },
      { pulled: 0, partial: false, errors: [] },
    ]);
    const totals = await runSyncRounds(invoke, { pauseMs: 0 });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(totals.pulled).toBe(3);
  });

  it('passes on a failed call', async () => {
    const invoke = vi.fn<() => Promise<SyncRoundResult>>()
      .mockResolvedValueOnce(round({ lengthsAdded: 5, lengthsPending: 3 }))
      .mockRejectedValueOnce(new Error('Discogs rate limit hit'));
    await expect(runSyncRounds(invoke, { pauseMs: 0 })).rejects.toThrow('Discogs rate limit hit');
  });
});
