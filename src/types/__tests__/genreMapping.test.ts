import { describe, it, expect, vi } from 'vitest';
import {
  DANCE_ALL_VALUE,
  DANCE_SUPER_GENRES,
  SUPERDJ_LABEL,
  applySuperGenreFilter,
} from '../genreMapping';

const makeQuery = () => {
  const query = {
    in: vi.fn(() => query),
    eq: vi.fn(() => query),
  };
  return query;
};

describe('genreMapping SuperDJ group', () => {
  it('is the ten SuperGenres with a Supercrates folder', () => {
    expect(DANCE_SUPER_GENRES).toEqual([
      'Bass',
      'Dance',
      'Disco',
      'Drum & Bass',
      'Electronic',
      'Hip Hop',
      'House',
      'Reggae-Dancehall',
      'Soul-Funk',
      'Urban',
    ]);
  });

  describe('applySuperGenreFilter', () => {
    it('expands the SuperDJ sentinel into an .in() match on the group', () => {
      const query = makeQuery();
      applySuperGenreFilter(query, DANCE_ALL_VALUE);
      expect(query.in).toHaveBeenCalledWith('super_genre', DANCE_SUPER_GENRES);
      expect(query.eq).not.toHaveBeenCalled();
    });

    it('uses .eq() for a single SuperGenre', () => {
      const query = makeQuery();
      applySuperGenreFilter(query, 'Dance');
      expect(query.eq).toHaveBeenCalledWith('super_genre', 'Dance');
      expect(query.in).not.toHaveBeenCalled();
    });

    it.each(['all', '', null, undefined])('leaves the query unfiltered for %s', (value) => {
      const query = makeQuery();
      expect(applySuperGenreFilter(query, value)).toBe(query);
      expect(query.in).not.toHaveBeenCalled();
      expect(query.eq).not.toHaveBeenCalled();
    });
  });
});
