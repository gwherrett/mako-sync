import { pathKey } from './destination';
import { escapeHtml, formatNotesHtml } from './runner';
import type { Note } from './runner';
import type { TrackPlan } from './types';

export interface PendingMove {
  id: string;
  from: string;
  to: string;
}

interface WaitOptions {
  /** The track's path as MediaMonkey has it now */
  currentPath: (id: string) => string;
  sleep: (ms: number) => Promise<void>;
  pollMs?: number;
  /** Give up after this long with no track finishing */
  stallMs?: number;
}

/**
 * Wait for MediaMonkey's background move. autoOrganize returns nothing, so the only
 * sign that a track has moved is its path changing (MAK-246). Returns once every path
 * has changed, or when nothing has changed for `stallMs`.
 */
export async function waitForMoves(moves: PendingMove[], options: WaitOptions): Promise<void> {
  const { currentPath, sleep, pollMs = 500, stallMs = 120_000 } = options;
  const isWaiting = (move: PendingMove) => pathKey(currentPath(move.id)) === pathKey(move.from);
  let waiting = moves.filter(isWaiting);
  let idle = 0;
  while (waiting.length > 0 && idle < stallMs) {
    await sleep(pollMs);
    const still = waiting.filter(isWaiting);
    idle = still.length < waiting.length ? 0 : idle + pollMs;
    waiting = still;
  }
}

export interface MoveSummary {
  supercrates: number;
  supercollection: number;
  /** Every track left in the downloads folder on purpose, including those a rule skipped */
  stayedCount: number;
  /** Those with a reason of their own; a rule's reasons are in ApplySummary */
  stayed: Note[];
  failed: Note[];
}

/** `moveFailures` maps a track id to why its move failed. `saveFailures` tracks were never moved. */
export function summarizeMoves(
  plans: TrackPlan[],
  saveFailures: ReadonlyMap<string, string>,
  moveFailures: ReadonlyMap<string, string>
): MoveSummary {
  const summary: MoveSummary = { supercrates: 0, supercollection: 0, stayedCount: 0, stayed: [], failed: [] };
  for (const plan of plans) {
    const { destination } = plan;
    if (!destination) continue;
    const note = (reason: string): Note => ({ track: plan.label, file: plan.file, reason });
    const failure = moveFailures.get(plan.id);
    if (destination.kind === 'stay' || saveFailures.has(plan.id)) {
      summary.stayedCount++;
      if (destination.kind === 'stay' && destination.reason) summary.stayed.push(note(destination.reason));
    } else if (failure !== undefined) {
      summary.failed.push(note(failure));
    } else if (destination.target === 'Supercrates') {
      summary.supercrates++;
    } else {
      summary.supercollection++;
    }
  }
  return summary;
}

/** Added below the tag summary. Empty when no selected track was in the downloads folder. */
export function formatMovesHtml(summary: MoveSummary, warning = ''): string {
  const { supercrates, supercollection, stayedCount, stayed, failed } = summary;
  const lines: string[] = [];
  if (supercrates + supercollection + stayedCount + failed.length > 0) {
    lines.push(
      '',
      `Moved to Supercrates ready: ${supercrates}`,
      `Moved to Supercollection ready: ${supercollection}`,
      `Stayed in downloads: ${stayedCount}`
    );
    if (failed.length > 0) lines.push(`Move not confirmed: ${failed.length}`);
    lines.push(...formatNotesHtml('Move not confirmed', failed), ...formatNotesHtml('Stayed in downloads', stayed));
  }
  if (warning) lines.push('', `<b>${escapeHtml(warning)}</b>`);
  return lines.join('<br>');
}
