/**
 * Discogs pull sync runs in calls of about a minute each. One call imports new records and, with
 * the time left, adds track lengths to records saved before pull sync kept them (MAK-243). The
 * app keeps calling until nothing is left, so one click on Sync finishes the job.
 */

/** What one discogs-pull-sync call returns. */
export interface SyncRoundResult {
  /** New records inserted. */
  pulled: number;
  /** Existing records matched to their Discogs copy (absent from older function versions). */
  linked?: number;
  /** The import ran out of time. */
  partial: boolean;
  errors: { id: string | number; reason: string }[];
  /** Records given track lengths (absent from older function versions). */
  lengthsAdded?: number;
  /** Records still without track lengths; null when the call didn't get to them. */
  lengthsPending?: number | null;
}

/** The calls of one sync, added up. */
export interface SyncTotals {
  pulled: number;
  linked: number;
  lengthsAdded: number;
  /** From the last call. */
  lengthsPending: number | null;
  /** Work is left that a later sync will pick up. */
  unfinished: boolean;
  errors: SyncRoundResult['errors'];
  rounds: number;
}

/** Most calls one click makes: enough for about 1,500 records without lengths. */
export const MAX_SYNC_ROUNDS = 40;
/** Pause between calls, so each starts with room under Discogs' rate limit. */
export const SYNC_ROUND_PAUSE_MS = 2000;

/** A count of null (or absent, from an older function version) means it's unknown. */
function workLeft(round: SyncRoundResult): boolean {
  return round.partial || round.lengthsPending == null || round.lengthsPending > 0;
}

/**
 * Whether to call again: work is left and the last call got somewhere. A call that changed
 * nothing, such as one where every remaining release failed, would only repeat itself.
 */
export function shouldRunAgain(round: SyncRoundResult): boolean {
  const progressed = round.pulled + (round.linked ?? 0) + (round.lengthsAdded ?? 0) > 0;
  return progressed && workLeft(round);
}

/** Call pull sync until nothing is left, nothing changes, or `maxRounds` calls have run. */
export async function runSyncRounds(
  invoke: () => Promise<SyncRoundResult>,
  {
    onRound,
    maxRounds = MAX_SYNC_ROUNDS,
    pauseMs = SYNC_ROUND_PAUSE_MS,
  }: { onRound?: (totals: SyncTotals) => void; maxRounds?: number; pauseMs?: number } = {},
): Promise<SyncTotals> {
  const totals: SyncTotals = {
    pulled: 0, linked: 0, lengthsAdded: 0, lengthsPending: null, unfinished: false, errors: [], rounds: 0,
  };

  for (;;) {
    const round = await invoke();
    totals.rounds++;
    totals.pulled += round.pulled;
    totals.linked += round.linked ?? 0;
    totals.lengthsAdded += round.lengthsAdded ?? 0;
    totals.lengthsPending = round.lengthsPending ?? null;
    totals.errors.push(...round.errors);
    totals.unfinished = workLeft(round);
    onRound?.({ ...totals, errors: [...totals.errors] });

    if (!shouldRunAgain(round) || totals.rounds >= maxRounds) break;
    if (pauseMs > 0) await new Promise(resolve => setTimeout(resolve, pauseMs));
  }

  return totals;
}
