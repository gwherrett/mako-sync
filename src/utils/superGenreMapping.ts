/**
 * Genre -> SuperGenre mapping for the Mako Clean MediaMonkey add-on
 * (mediamonkey/mako-clean), which bundles this file to set Grouping.
 *
 * Keep it free of imports: the add-on build pulls it in as-is, outside the app.
 *
 * python/audit_downloads.py follows the same rules, so change both together.
 */

/** A genre key as the map stores it: lowercased and trimmed. */
export function normalizeGenreKey(genre: string): string {
  return genre.toLowerCase().trim();
}

export type GenreMatch =
  /**
   * The genre is in the map. `genre` is the text that matched: as the track has it
   * for an exact match, or the map's (lowercase) key for a spelling variant.
   */
  | { kind: 'match'; genre: string; superGenre: string; variant: boolean }
  /** Only part of the genre is in the map. `closest` is a hint for the user, never a result. */
  | { kind: 'uncertain'; genre: string; closest: string; superGenre: string }
  | { kind: 'none'; genre: string };

/** Separators people type inside one genre value, e.g. "House/Techno" */
const TYPED_SEPARATORS = /[/,:;]/;

/** Words of a genre, with "&" and a lone "n" read as "and" */
function genreWords(genre: string): string[] {
  return normalizeGenreKey(genre)
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => (word === 'n' ? 'and' : word));
}

/** The map entry that shares whole words with the genre: the longest inside it, else the shortest around it. */
function closestEntry(words: string[], genreMap: Map<string, string>): string | null {
  const genre = ` ${words.join(' ')} `;
  let inside: string | null = null;
  let around: string | null = null;
  for (const key of genreMap.keys()) {
    const entry = ` ${genreWords(key).join(' ')} `;
    if (!entry.trim()) continue;
    if (genre.includes(entry)) {
      if (inside === null || key.length > inside.length) inside = key;
    } else if (entry.includes(genre)) {
      if (around === null || key.length < around.length) around = key;
    }
  }
  return inside ?? around;
}

/**
 * Look up a track's first genre. Later genres are ignored.
 *
 * 1. Exact match (case-insensitive) on the whole text
 * 2. Otherwise keep the part before the first "/", ",", ":" or ";", and try it exactly
 * 3. Then as a spelling variant: hyphen, space and "&"/"and"/"n" differences don't count
 *
 * Anything looser is 'uncertain': it is reported, not mapped.
 */
export function matchGenre(genres: string[], genreMap: Map<string, string>): GenreMatch {
  const whole = genres.map((g) => g.trim()).find((g) => g.split(TYPED_SEPARATORS).some((part) => part.trim())) ?? '';
  const first = whole.split(TYPED_SEPARATORS).map((part) => part.trim()).find(Boolean) ?? '';

  for (const genre of [whole, first]) {
    const superGenre = genreMap.get(normalizeGenreKey(genre));
    if (superGenre !== undefined) return { kind: 'match', genre, superGenre, variant: false };
  }

  const words = genreWords(first);
  const compact = words.join('');
  if (!compact) return { kind: 'none', genre: first };

  for (const [key, superGenre] of genreMap.entries()) {
    if (genreWords(key).join('') === compact) return { kind: 'match', genre: key, superGenre, variant: true };
  }

  const closest = closestEntry(words, genreMap);
  return closest === null
    ? { kind: 'none', genre: first }
    : { kind: 'uncertain', genre: first, closest, superGenre: genreMap.get(closest)! };
}

/** The SuperGenre of a track's first genre, or null when it isn't in the map (see matchGenre). */
export function mapToSuperGenre(genres: string[], genreMap: Map<string, string>): string | null {
  const match = matchGenre(genres, genreMap);
  return match.kind === 'match' ? match.superGenre : null;
}
