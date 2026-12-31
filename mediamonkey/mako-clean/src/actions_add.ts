/**
 * Mako Clean: MediaMonkey entry point.
 *
 * MediaMonkey appends an add-on's actions_add.js to its own actions.js, so this file
 * (built to an IIFE by `npm run mm:package`) can use MediaMonkey's globals. It's the
 * only part of the add-on that touches MediaMonkey objects: it reads the selected
 * tracks, runs the pure rules in src/core, shows the preview, and saves on Apply.
 *
 * API names come from docs/reference/mediamonkey-5.md.
 */

import { holdConflicts } from './core/destination';
import { cleanPath, parseGenreMapExport, type GenreMapExport } from './core/genreMap';
import { formatMovesHtml, summarizeMoves, waitForMoves, type PendingMove } from './core/moves';
import {
  buildPreviewPayload,
  escapeHtml,
  formatSummaryHtml,
  planTrack,
  summarizeApply,
} from './core/runner';
import { RULES } from './core/rules';
import { moveFolders, type SavedSettings } from './core/settings';
import type { EditableField, RuleContext, TrackInput, TrackPlan } from './core/types';

const SETTINGS_KEY = 'makoClean_settings';
const SETTINGS_HINT = 'Set it in Tools &gt; Addons: select Mako Clean and open its settings.';
const DEFAULT_SEPARATOR = '; ';

/** Track property MediaMonkey uses for each field a rule can change */
const TRACK_PROPS: Record<EditableField, 'groupDesc' | 'albumArtist'> = {
  grouping: 'groupDesc',
  albumArtist: 'albumArtist',
};

function showMessage(html: string, type: 'Information' | 'Error' = 'Information'): Promise<void> {
  return new Promise((resolve) => {
    messageDlg(html, type, ['btnOK'], { defaultButton: 'btnOK' }, () => resolve());
  });
}

/**
 * Duck-typed, not `instanceof Error`: errors from MediaMonkey's native calls or from
 * another window are made by a different Error constructor.
 */
function errorText(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : String(err);
}

function genreSeparator(): string {
  try {
    const sep = window.settings.get('Appearance')?.Appearance?.MultiStringSeparator;
    if (sep && sep.trim()) return sep;
  } catch {
    // Fall back to MediaMonkey's default
  }
  return DEFAULT_SEPARATOR;
}

function savedSettings(): SavedSettings {
  return app.getValue<SavedSettings>(SETTINGS_KEY, {});
}

async function loadGenreMap(): Promise<GenreMapExport> {
  const mapPath = cleanPath(savedSettings().mapPath || '');
  if (!mapPath) {
    throw new Error(`No genre map file is set. ${SETTINGS_HINT}`);
  }
  if (!(await app.filesystem.fileExistsAsync(mapPath))) {
    throw new Error(`The genre map file wasn't found: ${escapeHtml(mapPath)}. ${SETTINGS_HINT}`);
  }
  let text: string | null = null;
  let readError = '';
  try {
    text = await app.filesystem.loadTextFromFileAsync(mapPath);
  } catch (err) {
    readError = errorText(err);
  }
  if (text === null) {
    throw new Error(`The genre map file couldn't be read: ${escapeHtml(readError)}`);
  }
  return parseGenreMapExport(text);
}

function toInput(track: MMTrack): TrackInput {
  const path = track.path || '';
  return {
    id: String(track.id ?? path),
    label: `${track.artist || '(no artist)'} - ${track.title || '(no title)'}`,
    file: path.split(/[\\/]/).pop() || path,
    fields: {
      genre: track.genre || '',
      grouping: track.groupDesc || '',
      albumArtist: track.albumArtist || '',
    },
    source: {
      path,
      artist: track.artist || '',
      title: track.title || '',
      album: track.album || '',
      trackNumber: String(track.trackNumber || ''),
    },
  };
}

/** listAsyncForEach as a promise. `fn` must handle its own errors. */
function eachTrack(list: MMTrackList, fn: (track: MMTrack) => void | Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    listAsyncForEach(
      list,
      (track, next) => {
        Promise.resolve()
          .then(() => fn(track))
          .then(
            () => next(),
            () => next()
          );
      },
      resolve
    );
  });
}

/** Keep tracks whose destination is taken where they are. */
async function checkDestinations(plans: TrackPlan[]): Promise<TrackPlan[]> {
  const existing: string[] = [];
  for (const { destination } of plans) {
    if (destination?.kind === 'move' && (await app.filesystem.fileExistsAsync(destination.to))) {
      existing.push(destination.to);
    }
  }
  return holdConflicts(plans, existing);
}

const MARKER_FILE = 'mako-keep-this-folder.txt';
const MARKER_TEXT =
  'Mako Clean keeps this file here so MediaMonkey does not delete the downloads folder when it is emptied.';

/**
 * Move tracks with the call MediaMonkey's Organize dialog uses, so library entries
 * follow the files. What MAK-246 found about it shapes this function:
 * - it asks before overwriting an existing file, and a yes replaces that file, so
 *   callers must pass plans that have just been through checkDestinations
 * - it deletes every folder it empties, including the downloads folder itself, so a
 *   marker file keeps that one from being empty
 * - it returns nothing, so each file is checked afterwards
 */
async function moveTracks(
  plans: TrackPlan[],
  tracks: ReadonlyMap<string, MMTrack>,
  downloads: string
): Promise<{ failures: Map<string, string>; warning: string }> {
  const failures = new Map<string, string>();
  const moves: PendingMove[] = [];
  const list = app.utils.createTracklist();
  const names = newStringList();
  for (const { id, destination } of plans) {
    const track = tracks.get(id);
    if (destination?.kind !== 'move' || !track) continue;
    moves.push({ id, from: track.path, to: destination.to });
    list.add(track);
    names.add(destination.to);
  }
  if (moves.length === 0) return { failures, warning: '' };

  const marker = `${downloads.replace(/[\\/]+$/, '')}\\${MARKER_FILE}`;
  let hasMarker = false;
  try {
    await app.filesystem.saveTextToFileAsync(marker, MARKER_TEXT);
    hasMarker = await app.filesystem.fileExistsAsync(marker);
  } catch {
    // Without the marker, leave emptied folders in place
  }

  try {
    app.trackOperation.autoOrganize(list, names, true, false, hasMarker);
  } catch (err) {
    for (const { id } of moves) failures.set(id, `Move failed: ${errorText(err)}`);
    return { failures, warning: '' };
  }

  await waitForMoves(moves, {
    currentPath: (id) => tracks.get(id)?.path ?? '',
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });

  for (const { id, from, to } of moves) {
    if (!(await app.filesystem.fileExistsAsync(to))) {
      failures.set(id, `Not at its new path: ${to}`);
    } else if (await app.filesystem.fileExistsAsync(from)) {
      failures.set(id, `Still in downloads as well as at ${to}`);
    }
  }
  const lost = hasMarker && !(await app.filesystem.fileExistsAsync(marker));
  return { failures, warning: lost ? `The downloads folder may have been deleted. Check that it exists: ${downloads}` : '' };
}

/**
 * Apply runs the rules again on each track rather than reusing the preview's plan,
 * so it works from the tags as they are at that moment. It saves each changed track
 * on its own, so tracks with no change aren't rewritten. Then it moves the tracks that
 * have a ready folder, except any whose save failed.
 */
async function applyChanges(list: MMTrackList, ctx: RuleContext): Promise<string> {
  const plans: TrackPlan[] = [];
  const failures = new Map<string, string>();
  const tracks = new Map<string, MMTrack>();

  await eachTrack(list, async (track) => {
    const plan = planTrack(toInput(track), RULES, ctx);
    plans.push(plan);
    tracks.set(plan.id, track);
    if (plan.changes.length === 0) return;
    try {
      track.beginUpdate();
      for (const change of plan.changes) {
        track[TRACK_PROPS[change.field]] = change.to;
      }
      track.endUpdate();
      await track.commitAsync();
    } catch (err) {
      failures.set(plan.id, `Save failed: ${errorText(err)}`);
    }
  });

  const checked = await checkDestinations(plans);
  const moved = await moveTracks(
    checked.filter((plan) => !failures.has(plan.id)),
    tracks,
    ctx.folders?.downloads ?? ''
  );

  return (
    formatSummaryHtml(summarizeApply(plans, failures)) +
    formatMovesHtml(summarizeMoves(checked, failures, moved.failures), moved.warning)
  );
}

async function cleanSelectedTracks(): Promise<void> {
  const list = uitools.getSelectedTracklist();
  await list.whenLoaded();
  if (!list.count) {
    await showMessage('Select one or more tracks first.');
    return;
  }

  let genreMap: GenreMapExport;
  try {
    genreMap = await loadGenreMap();
  } catch (err) {
    await showMessage(errorText(err), 'Error');
    return;
  }

  const ctx: RuleContext = { genreMap: genreMap.map, genreSeparator: genreSeparator(), folders: moveFolders(savedSettings()) };
  const plans: TrackPlan[] = [];
  await eachTrack(list, (track) => {
    plans.push(planTrack(toInput(track), RULES, ctx));
  });

  const payload = buildPreviewPayload(await checkDestinations(plans), genreMap.exportedAt);
  uitools.openDialog(
    'dlgMakoCleanPreview',
    {
      modal: true,
      title: 'Mako Clean: preview',
      payloadJson: JSON.stringify(payload),
    },
    (dialog) => {
      if (dialog.modalResult !== 1) return;
      applyChanges(list, ctx)
        .then((summaryHtml) => showMessage(summaryHtml))
        .catch((err) => showMessage(`Apply stopped: ${escapeHtml(errorText(err))}`, 'Error'));
    }
  );
}

actions.makoClean = {
  title: 'Mako: Clean selected tracks...',
  hotkeyAble: true,
  disabled: uitools.notMediaListSelected,
  visible: uitools.getCanEdit,
  execute: () => {
    cleanSelectedTracks().catch((err) =>
      showMessage(`Mako Clean stopped: ${escapeHtml(errorText(err))}`, 'Error')
    );
  },
};

window._menuItems.editTags.action.submenu.push({
  action: actions.makoClean,
  order: 90,
  grouporder: 10,
});
