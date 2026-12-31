import { describe, it, expect } from 'vitest';
import { formatMovesHtml, summarizeMoves, waitForMoves } from '../core/moves';
import type { Destination, TrackPlan } from '../core/types';

const move = (id: string) => ({ id, from: `C:\\DL\\${id}.mp3`, to: `C:\\SC\\${id}.mp3` });

describe('waitForMoves', () => {
  /** Each track's path changes once `doneAt[id]` ms have passed */
  function fake(doneAt: Record<string, number>) {
    let now = 0;
    return {
      elapsed: () => now,
      options: {
        currentPath: (id: string) => (now >= (doneAt[id] ?? Infinity) ? move(id).to : move(id).from),
        sleep: async (ms: number) => { now += ms; },
        pollMs: 500,
        stallMs: 5000,
      },
    };
  }

  it('returns as soon as every path has changed', async () => {
    const clock = fake({ a: 1000, b: 3000 });
    await waitForMoves([move('a'), move('b')], clock.options);
    expect(clock.elapsed()).toBe(3000);
  });

  it('keeps waiting while tracks are still finishing', async () => {
    const clock = fake({ a: 4000, b: 8000, c: 12000 });
    await waitForMoves([move('a'), move('b'), move('c')], clock.options);
    expect(clock.elapsed()).toBe(12000);
  });

  it('gives up when nothing has finished for the stall limit', async () => {
    const clock = fake({ a: 1000 });
    await waitForMoves([move('a'), move('stuck')], clock.options);
    expect(clock.elapsed()).toBe(6000);
  });
});

describe('summarizeMoves', () => {
  const plan = (id: string, destination?: Destination): TrackPlan => ({
    id, label: id, file: `${id}.mp3`, changes: [], skipReasons: [], destination,
  });
  const to = (target: 'Supercrates' | 'Supercollection'): Destination => ({ kind: 'move', target, to: 'C:\\x.mp3' });
  const plans = [
    plan('crate', to('Supercrates')),
    plan('coll', to('Supercollection')),
    plan('coll2', to('Supercollection')),
    plan('several', { kind: 'stay', reason: 'Several <genres>' }),
    plan('blank', { kind: 'stay' }),
    plan('unsaved', to('Supercrates')),
    plan('stuck', to('Supercrates')),
    plan('library'),
  ];
  const summary = summarizeMoves(plans, new Map([['unsaved', 'Save failed']]), new Map([['stuck', 'Not there']]));

  it('counts each outcome, and ignores tracks outside downloads', () => {
    expect(summary).toMatchObject({ supercrates: 1, supercollection: 2, stayedCount: 3 });
    expect(summary.stayed.map((n) => n.track)).toEqual(['several']);
    expect(summary.failed.map((n) => [n.track, n.reason])).toEqual([['stuck', 'Not there']]);
  });

  it('formats counts, notes and the warning, escaped', () => {
    const html = formatMovesHtml(summary, 'Folder <gone>');
    expect(html).toContain('Moved to Supercrates ready: 1<br>Moved to Supercollection ready: 2<br>Stayed in downloads: 3');
    expect(html).toContain('Several &lt;genres&gt;');
    expect(html).toContain('<b>Folder &lt;gone&gt;</b>');
  });

  it('is empty when nothing was in downloads', () => {
    expect(formatMovesHtml(summarizeMoves([plan('library')], new Map(), new Map()))).toBe('');
  });
});
