import { DANCE_SUPER_GENRES } from '@/types/genreMapping';
import { mapToSuperGenre, normalizeGenreKey } from '@/utils/superGenreMapping';
import { splitGenres } from './rules/superGenreGrouping';
import type { Destination, MoveFolders, RuleContext, TrackFields, TrackPlan, TrackSource } from './types';

/** SuperGenres with a folder in Supercrates. Every other SuperGenre goes to Supercollection. */
const SUPERCRATES: ReadonlySet<string> = new Set<string>(DANCE_SUPER_GENRES);

const COMPILATION_ARTISTS = new Set(['various artists', 'various', 'va']);

/** Windows' limit for a full path without long-path support, less the terminating null */
const MAX_PATH = 259;

/** Lowercased, with backslashes and no trailing slash, to compare paths the way Windows does. */
export function pathKey(path: string): string {
  return path.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function isInside(path: string, folder: string): boolean {
  const key = pathKey(folder);
  return key !== '' && pathKey(path).startsWith(`${key}\\`);
}

/** Make text safe as one folder or file name. Returns '' when nothing usable is left. */
export function safeName(text: string): string {
  const name = text
    .replace(/[:/\\|]/g, '-')
    .replace(/"/g, "'")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  // Names Windows reserves for devices, with or without an extension
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name) ? `_${name}` : name;
}

function joinPath(folder: string, ...parts: string[]): string {
  return [folder.trim().replace(/\//g, '\\').replace(/\\+$/, ''), ...parts].join('\\');
}

/**
 * The path inside the Supercollection ready folder. It mirrors the permanent folders,
 * so the last step is only to take the ready folder out of the path:
 *   1_Artists\\<Artist>\\<Album>\\<track number> <title>
 *   2_COMPILATIONS\\<Album>\\<Artist> - <Title>
 * A track without the tags its name needs keeps its file name.
 */
function supercollectionParts(
  source: TrackSource,
  albumArtist: string,
  separator: string,
  file: string,
  extension: string
): string[] {
  const album = safeName(source.album) || 'Unknown';
  const title = safeName(source.title);
  const artist = splitGenres(albumArtist || source.artist, separator)[0] ?? '';

  if (COMPILATION_ARTISTS.has(artist.toLowerCase())) {
    const trackArtist = safeName(splitGenres(source.artist, separator).join(', '));
    return ['2_COMPILATIONS', album, trackArtist && title ? `${trackArtist} - ${title}${extension}` : file];
  }
  const number = parseInt(source.trackNumber, 10);
  return ['1_Artists', safeName(artist) || 'Unknown', album, number > 0 && title ? `${number} ${title}${extension}` : file];
}

/**
 * Work out where a cleaned download goes. Returns undefined for a track outside the
 * downloads folder: it never moves, so running Mako Clean on the library is safe.
 *
 * Grouping accepts a partial genre match, but a move needs an exact one, because
 * Genre becomes a folder name.
 */
export function planDestination(
  source: TrackSource,
  fields: Readonly<TrackFields>,
  ctx: RuleContext,
  folders: MoveFolders
): Destination | undefined {
  if (!isInside(source.path, folders.downloads)) return undefined;

  const mapped = splitGenres(fields.genre, ctx.genreSeparator)
    .map((genre) => ({ genre, superGenre: mapToSuperGenre([genre], ctx.genreMap) }));
  // The first genre that maps is the one the Grouping rule uses
  const first = mapped.find((m) => m.superGenre !== null);
  // Blank or unmapped: the Grouping rule already gives the reason
  if (!first || first.superGenre === null) return { kind: 'stay' };

  if (mapped.length > 1 && mapped.some((m) => m.superGenre !== null && SUPERCRATES.has(m.superGenre))) {
    return { kind: 'stay', reason: 'Several genres: keep one, then run again' };
  }
  if (!ctx.genreMap.has(normalizeGenreKey(first.genre))) {
    return { kind: 'stay', reason: `"${first.genre}" is only a partial match in the genre map: correct the genre, then run again` };
  }

  const target = SUPERCRATES.has(first.superGenre) ? 'Supercrates' : 'Supercollection';
  const root = target === 'Supercrates' ? folders.supercrates : folders.supercollection;
  if (!root.trim()) return { kind: 'stay', reason: `No ${target} ready folder is set` };

  const file = source.path.split(/[\\/]/).pop() ?? '';
  const extension = /\.[^.]+$/.exec(file)?.[0] ?? '';
  let to: string;

  if (target === 'Supercrates') {
    const artist = safeName(splitGenres(source.artist, ctx.genreSeparator).join(', '));
    const title = safeName(source.title);
    if (!artist || !title) return { kind: 'stay', reason: 'No artist or title, and the file name needs both' };
    to = joinPath(root, safeName(first.superGenre), safeName(first.genre) || 'Unknown', `${artist} - ${title}${extension}`);
  } else {
    to = joinPath(root, ...supercollectionParts(source, fields.albumArtist, ctx.genreSeparator, file, extension));
  }

  if (to.length > MAX_PATH) return { kind: 'stay', reason: 'The new path is too long for Windows' };
  return { kind: 'move', target, to };
}

/**
 * Nothing is overwritten: a track stays if its destination exists or another track in
 * the selection has the same one. Both of those tracks stay, so the order of the
 * selection never decides which copy wins. `existing` holds paths found on disk.
 */
export function holdConflicts(plans: TrackPlan[], existing: Iterable<string>): TrackPlan[] {
  const onDisk = new Set([...existing].map(pathKey));
  const uses = new Map<string, number>();
  for (const { destination } of plans) {
    if (destination?.kind !== 'move') continue;
    const key = pathKey(destination.to);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }

  return plans.map((plan) => {
    if (plan.destination?.kind !== 'move') return plan;
    const { to } = plan.destination;
    const key = pathKey(to);
    if (onDisk.has(key)) {
      return { ...plan, destination: { kind: 'stay', reason: `Already exists: ${to}` } };
    }
    if ((uses.get(key) ?? 0) > 1) {
      return { ...plan, destination: { kind: 'stay', reason: `Another selected track would also become ${to}` } };
    }
    return plan;
  });
}
