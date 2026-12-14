import { describe, it, expect } from 'vitest';
import { isVinylTrack, parseTrackLength, readTracklist } from '../vinylTracklist';

describe('isVinylTrack', () => {
  it('accepts a normal track', () => {
    expect(isVinylTrack({ position: 'A1', title: 'Plastic Dreams', type_: 'track' })).toBe(true);
  });

  it('accepts a track saved before pull sync kept type_', () => {
    expect(isVinylTrack({ position: 'B2', title: 'Blue In Green' })).toBe(true);
    expect(isVinylTrack({ position: 'B2', title: 'Blue In Green', type_: null })).toBe(true);
  });

  it('rejects a side heading', () => {
    expect(isVinylTrack({ position: '', title: 'This Side', type_: 'heading' })).toBe(false);
  });

  it('rejects an index track', () => {
    expect(isVinylTrack({ position: '', title: 'Medley', type_: 'index' })).toBe(false);
  });

  it('rejects a heading or index entry even if Discogs gave it a position', () => {
    expect(isVinylTrack({ position: 'A', title: 'Side A', type_: 'heading' })).toBe(false);
    expect(isVinylTrack({ position: 'B1', title: 'Medley', type_: 'index' })).toBe(false);
  });

  it('rejects an entry with no position when type_ is missing (tracklists saved before MAK-219)', () => {
    expect(isVinylTrack({ position: '', title: 'Other Side' })).toBe(false);
    expect(isVinylTrack({ position: '   ', title: 'Other Side' })).toBe(false);
    expect(isVinylTrack({ title: 'Other Side' })).toBe(false);
    expect(isVinylTrack({ position: null, title: 'Other Side' })).toBe(false);
  });

  it('rejects an entry with no title', () => {
    expect(isVinylTrack({ position: 'Side A', title: '' })).toBe(false);
    expect(isVinylTrack({ position: 'A1', title: null })).toBe(false);
  });
});

describe('parseTrackLength (MAK-242)', () => {
  it('reads m:ss and h:mm:ss', () => {
    expect(parseTrackLength('6:32')).toBe(392);
    expect(parseTrackLength(' 10:05 ')).toBe(605);
    expect(parseTrackLength('1:02:05')).toBe(3725);
  });

  it('gives null for a blank or unreadable length', () => {
    expect(parseTrackLength(null)).toBeNull();
    expect(parseTrackLength(undefined)).toBeNull();
    expect(parseTrackLength('')).toBeNull();
    expect(parseTrackLength('6.32')).toBeNull();
    expect(parseTrackLength('approx 6 min')).toBeNull();
    expect(parseTrackLength('0:00')).toBeNull();
  });

  it('gives null for seconds or minutes that are not two digits under 60', () => {
    expect(parseTrackLength('6:75')).toBeNull();
    expect(parseTrackLength('1:2')).toBeNull();
    expect(parseTrackLength('1:75:00')).toBeNull();
    expect(parseTrackLength('6:05')).toBe(365);
  });
});

describe('readTracklist', () => {
  it('returns null when there is no tracklist', () => {
    expect(readTracklist(null)).toBeNull();
    expect(readTracklist(undefined)).toBeNull();
    expect(readTracklist({ position: 'A1' })).toBeNull();
  });

  it('reads saved Discogs entries', () => {
    expect(readTracklist([
      { position: 'A1', title: 'Song', duration: '6:32', type_: 'track' },
      { position: '', title: 'Side B', type_: 'heading' },
    ])).toEqual([
      { position: 'A1', title: 'Song', duration: '6:32', type_: 'track' },
      { position: '', title: 'Side B', duration: null, type_: 'heading' },
    ]);
  });

  it('keeps each entry at its index, blanking malformed ones so they are not tracks', () => {
    const tracks = readTracklist(['junk', null, { position: 3, title: 'Odd' }, { position: 'B1', title: 'Real' }]);
    expect(tracks).toHaveLength(4);
    expect(tracks!.map(isVinylTrack)).toEqual([false, false, false, true]);
    expect(tracks![3].title).toBe('Real');
  });
});
