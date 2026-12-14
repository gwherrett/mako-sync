import { describe, it, expect } from 'vitest';
import { mapToSuperGenre, normalizeGenreKey } from '../superGenreMapping';
import sharedCases from '@/services/__tests__/fixtures/genre-mapping-cases.json';

interface SharedCase {
  name: string;
  genres: string[];
  expected: string | null;
}

const genreMap = new Map<string, string>(sharedCases.map as [string, string][]);

describe('mapToSuperGenre shared cases (also run by the Mako Clean add-on rule)', () => {
  it.each(sharedCases.cases as SharedCase[])('$name', ({ genres, expected }) => {
    expect(mapToSuperGenre(genres, genreMap)).toBe(expected);
  });
});

describe('normalizeGenreKey', () => {
  it('lowercases and trims', () => {
    expect(normalizeGenreKey('  Deep HOUSE ')).toBe('deep house');
  });
});
