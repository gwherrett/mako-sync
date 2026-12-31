import { matchGenre } from '@/utils/superGenreMapping';
import type { Rule } from '../types';

/**
 * Split MediaMonkey's Genre field into separate genres. MediaMonkey keeps several
 * genres in one string joined by its multi-value separator ("; " by default) and
 * writes them to the file as separate values (docs/reference/mediamonkey-5.md, check 2).
 */
export function splitGenres(genre: string, separator: string): string[] {
  const sep = separator.trim() || ';';
  return genre
    .split(sep)
    .map((g) => g.trim())
    .filter(Boolean);
}

/**
 * Set Grouping to the SuperGenre of the track's first genre, with no change when
 * Grouping already equals it. A genre that only partly matches the map is listed
 * for the user to fix, and Grouping is left alone.
 */
export const superGenreGrouping: Rule = {
  id: 'superGenreGrouping',
  run(fields, ctx) {
    const genres = splitGenres(fields.genre, ctx.genreSeparator);
    if (genres.length === 0) {
      return { skipReason: 'No genre, so no SuperGenre' };
    }

    const match = matchGenre(genres, ctx.genreMap);
    if (match.kind === 'none') {
      return { skipReason: `No SuperGenre for genre: ${match.genre || genres.join('; ')}` };
    }
    if (match.kind === 'uncertain') {
      return {
        skipReason: `"${match.genre}" isn't in the genre map (closest: "${match.closest}", ${match.superGenre}). Correct the genre or map it, then run again`,
      };
    }
    const { superGenre } = match;

    if (fields.grouping === superGenre) return {};

    return {
      changes: [{
        field: 'grouping',
        value: superGenre,
        overwrite: fields.grouping.trim() !== '',
      }],
    };
  },
};
