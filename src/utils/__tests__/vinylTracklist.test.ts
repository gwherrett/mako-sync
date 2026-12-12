import { describe, it, expect } from 'vitest';
import { isVinylTrack } from '../vinylTracklist';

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
