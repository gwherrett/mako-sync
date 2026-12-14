import { describe, it, expect } from 'vitest';
import {
  addDurations,
  planPullSync,
  toSavedTracklist,
  type PlannableItem,
} from '../../../supabase/functions/discogs-pull-sync/plan.ts';
import { parseTrackLength, readTracklist } from '@/utils/vinylTracklist';

// In the Discogs collection API, `id` is the release id and `instance_id` is the copy.
const item = (releaseId: number, instanceId: number): PlannableItem => ({
  id: releaseId,
  instance_id: instanceId,
  basic_information: { id: releaseId },
});

describe('planPullSync', () => {
  it('skips an item whose instance id is already stored', () => {
    const plan = planPullSync([item(100, 9001)], new Set([9001]), []);
    expect(plan.toLink).toEqual([]);
    expect(plan.toInsert).toEqual([]);
  });

  it('links a row with no instance id to the item with the same release id', () => {
    const plan = planPullSync([item(100, 9001)], new Set(), [{ id: 'row-a', discogs_release_id: 100 }]);
    expect(plan.toLink).toEqual([{ rowId: 'row-a', instanceId: 9001 }]);
    expect(plan.toInsert).toEqual([]);
  });

  it('links each copy of a release to its own row and inserts any extra copy', () => {
    const items = [item(100, 9001), item(100, 9002), item(100, 9003)];
    const legacy = [
      { id: 'row-a', discogs_release_id: 100 },
      { id: 'row-b', discogs_release_id: 100 },
    ];
    const plan = planPullSync(items, new Set(), legacy);
    expect(plan.toLink).toEqual([
      { rowId: 'row-a', instanceId: 9001 },
      { rowId: 'row-b', instanceId: 9002 },
    ]);
    expect(plan.toInsert).toEqual([items[2]]);
  });

  it('inserts an item with no matching row', () => {
    const plan = planPullSync([item(200, 9100)], new Set([9001]), [{ id: 'row-a', discogs_release_id: 100 }]);
    expect(plan.toLink).toEqual([]);
    expect(plan.toInsert).toEqual([item(200, 9100)]);
  });

  it('dedups by instance_id, not by the release id in `id`', () => {
    // A stored release id that happens to equal an id is not a match
    const plan = planPullSync([item(100, 9001)], new Set([100]), []);
    expect(plan.toInsert).toEqual([item(100, 9001)]);
  });

  it('ignores legacy rows that have no release id', () => {
    const plan = planPullSync([item(100, 9001)], new Set(), [{ id: 'row-a', discogs_release_id: null }]);
    expect(plan.toLink).toEqual([]);
    expect(plan.toInsert).toEqual([item(100, 9001)]);
  });

  it('handles the same instance appearing twice across pages only once', () => {
    const plan = planPullSync([item(100, 9001), item(100, 9001)], new Set(), [
      { id: 'row-a', discogs_release_id: 100 },
      { id: 'row-b', discogs_release_id: 100 },
    ]);
    expect(plan.toLink).toEqual([{ rowId: 'row-a', instanceId: 9001 }]);
    expect(plan.toInsert).toEqual([]);
  });

  it('a second sync after linking is a no-op', () => {
    const items = [item(100, 9001), item(200, 9002)];
    const first = planPullSync(items, new Set(), [
      { id: 'row-a', discogs_release_id: 100 },
      { id: 'row-b', discogs_release_id: 200 },
    ]);
    const stored = new Set(first.toLink.map(l => l.instanceId));
    const second = planPullSync(items, stored, []);
    expect(second.toLink).toEqual([]);
    expect(second.toInsert).toEqual([]);
  });
});

describe('toSavedTracklist (MAK-243)', () => {
  it('keeps each entry\'s length, and saves a blank one as an empty string', () => {
    expect(toSavedTracklist([
      { position: '', title: 'Side A', duration: '', type_: 'heading' },
      { position: 'A1', title: 'Rain', duration: '6:32', type_: 'track' },
      { position: 'A2', title: 'Bar A Thym' },
    ])).toEqual([
      { position: '', title: 'Side A', duration: '', type_: 'heading' },
      { position: 'A1', title: 'Rain', duration: '6:32', type_: 'track' },
      { position: 'A2', title: 'Bar A Thym', duration: '', type_: null },
    ]);
  });

  it('saves no tracklist when Discogs sends none or an empty one', () => {
    expect(toSavedTracklist(undefined)).toBeNull();
    expect(toSavedTracklist([])).toBeNull();
  });

  it('saves lengths the app reads back as seconds', () => {
    const [track] = readTracklist(toSavedTracklist([{ position: 'A1', title: 'Rain', duration: '6:32' }]))!;
    expect(parseTrackLength(track.duration)).toBe(392);
  });
});

describe('addDurations (MAK-243)', () => {
  const saved = [
    { position: 'A1', title: 'Rain', type_: 'track' },
    { position: 'A2', title: 'Bar A Thym', type_: 'track' },
    { position: 'B1', title: 'Atmosphere', type_: 'track' },
  ];

  it('takes each length from the entry at the same index', () => {
    expect(addDurations(saved, [
      { position: 'A1', title: 'Rain', duration: '6:32' },
      { position: 'A2', title: 'Bar A Thym', duration: '7:01' },
      { position: 'B1', title: 'Atmosphere', duration: '' },
    ]).map(e => e.duration)).toEqual(['6:32', '7:01', '']);
  });

  it('keeps every entry, its order and its other fields, since decisions key on the index', () => {
    const result = addDurations(saved, []);
    expect(result).toEqual(saved.map(e => ({ ...e, duration: '' })));
  });

  it('finds an entry Discogs has moved, such as after a new side heading', () => {
    const result = addDurations(saved, [
      { position: '', title: 'Side A', duration: '', type_: 'heading' },
      { position: 'A1', title: 'Rain', duration: '6:32' },
      { position: 'A2', title: 'Bar A Thym', duration: '7:01' },
      { position: 'B1', title: 'Atmosphere', duration: '5:15' },
    ]);
    expect(result.map(e => [e.title, e.duration])).toEqual([
      ['Rain', '6:32'], ['Bar A Thym', '7:01'], ['Atmosphere', '5:15'],
    ]);
  });

  it('ignores differences in surrounding spaces', () => {
    const [entry] = addDurations([{ position: 'A1 ', title: 'Rain' }], [{ position: 'A1', title: ' Rain', duration: '6:32' }]);
    expect(entry.duration).toBe('6:32');
  });

  it('gives a blank length to an entry Discogs renamed or listed twice', () => {
    const result = addDurations(saved.slice(0, 2), [
      { position: 'A1', title: 'Rain (Remix)', duration: '6:32' },
      { position: 'B9', title: 'Other', duration: '1:00' },
      { position: 'A2', title: 'Bar A Thym', duration: '7:01' },
      { position: 'A2', title: 'Bar A Thym', duration: '7:05' },
    ]);
    expect(result.map(e => e.duration)).toEqual(['', '']);
  });
});
