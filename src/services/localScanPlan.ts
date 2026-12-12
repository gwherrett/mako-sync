/**
 * Decides what a local scan does with each file (MAK-235), before anything is written.
 *
 * Each `local_mp3s` row holds two fingerprints (see `src/utils/audioFingerprint.ts`):
 * - `hash`: the audio only. It identifies the file, so a tag edit keeps the row and its id, and
 *   the `track_matches` rows that point at it (they cascade on delete).
 * - `content_hash`: the whole file. A rescan compares it to see whether the tags changed.
 *
 * Rows written before MAK-235 have no `content_hash`, and their `hash` is the whole-file hash.
 * They are "legacy" rows, and the scan moves each one to the new fingerprints in place:
 * - by hash, when the file is unchanged since that row was written
 * - by filename, when the file was re-tagged since then and exactly one row has its name.
 *   `file_path` holds only the filename and different files share names, so any other case is
 *   reported, not guessed. The filename alone isn't proof either (the row's file may just be in
 *   a folder this scan didn't include), so the scanner confirms each one with isSameRecording
 *   once it has read the file's tags.
 *
 * Rows whose `hash` equals their `content_hash` are matched by filename in the same way. Their
 * file's audio couldn't be found (see audioFingerprint), so it was hashed whole, and a tag edit
 * changes its `hash` just as it did before MAK-235.
 */

export interface ExistingRow {
  id: string;
  hash: string | null;
  content_hash: string | null;
  file_path: string;
  /** What isSameRecording compares. Without them, a row is never reported as a leftover. */
  duration_seconds?: number | null;
  normalized_title?: string | null;
  normalized_artist?: string | null;
}

/**
 * The content_hash of a new row whose tags couldn't be read. It never equals a real hash, so
 * the next scan reads the file's tags again, and unlike NULL it doesn't mark the row as one
 * from before MAK-235.
 */
export const TAGS_UNREAD_CONTENT_HASH = 'tags-unreadable';

export interface FingerprintedFile {
  name: string;
  audioHash: string;
  fileHash: string;
}

export type FileAction =
  /** The row is up to date. */
  | { kind: 'unchanged'; rowId: string }
  /**
   * Same bytes as the row: write its fingerprints and filename without re-reading tags. For a
   * row from before MAK-235, or a file that was renamed.
   */
  | { kind: 'migrate'; rowId: string }
  /** Tags changed: re-read the file and update the row in place. */
  | { kind: 'update'; rowId: string; matchedBy: 'audio' | 'filename' }
  /** A file the library doesn't have yet. */
  | { kind: 'insert' }
  /** Same audio as another file in this scan or another row: skipped, since `hash` is unique. */
  | { kind: 'duplicate-audio'; ofFile?: number; ofRowId?: string };

export interface UnplacedFile {
  file: number;
  name: string;
  /** Rows with the same filename that the scan couldn't choose between. */
  candidateRowIds: string[];
}

export interface StaleRow {
  rowId: string;
  file_path: string;
}

export interface ScanPlan {
  /** One action per file, in the same order as the files. */
  actions: FileAction[];
  /** Files inserted as new rows although rows with the same filename could be theirs. */
  unplaced: UnplacedFile[];
  /**
   * Rows that no file claimed, though a file with their filename and the same recording was
   * found and kept its own row: most likely left behind by a re-tag before MAK-235. Reported,
   * never deleted here.
   */
  staleRows: StaleRow[];
}

const isLegacy = (row: ExistingRow): boolean => row.content_hash === null;

/**
 * Whether a tag edit changes the row's hash, so the scan has to find its file by filename:
 * a row from before MAK-235, or one whose file was hashed whole.
 */
const matchesByName = (row: ExistingRow): boolean =>
  isLegacy(row) || (row.hash !== null && row.hash === row.content_hash);

const summaryOf = (row: ExistingRow): RecordingSummary => ({
  duration_seconds: row.duration_seconds ?? null,
  normalized_title: row.normalized_title ?? null,
  normalized_artist: row.normalized_artist ?? null,
});

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

export function planLocalScan(rows: ExistingRow[], files: FingerprintedFile[]): ScanPlan {
  const rowsByHash = new Map<string, ExistingRow>();
  for (const row of rows) if (row.hash) rowsByHash.set(row.hash, row);
  const rowsByName = groupBy(rows, (row) => row.file_path);

  const claimedRows = new Set<string>();
  /** Audio hash → the file that took it in this scan. */
  const audioOwners = new Map<string, number>();
  const actions: Array<FileAction | undefined> = new Array(files.length);
  const pending: number[] = [];

  // Pass 0: files byte-for-byte identical to the row written for them. They go first, so that a
  // differently tagged copy of the same audio can't take their row.
  files.forEach((file, index) => {
    const audioRow = rowsByHash.get(file.audioHash);
    if (!audioRow || audioRow.content_hash !== file.fileHash) return;
    if (claimedRows.has(audioRow.id) || audioOwners.has(file.audioHash)) return;
    claimedRows.add(audioRow.id);
    audioOwners.set(file.audioHash, index);
    actions[index] =
      audioRow.file_path === file.name
        ? { kind: 'unchanged', rowId: audioRow.id }
        : { kind: 'migrate', rowId: audioRow.id }; // renamed: keep file_path current
  });

  // Pass 1: match by fingerprint.
  files.forEach((file, index) => {
    if (actions[index]) return;
    const owner = audioOwners.get(file.audioHash);
    if (owner !== undefined) {
      actions[index] = { kind: 'duplicate-audio', ofFile: owner };
      // An unchanged legacy row for this copy stays as it is, and isn't offered by filename.
      const legacyRow = rowsByHash.get(file.fileHash);
      if (legacyRow && isLegacy(legacyRow)) claimedRows.add(legacyRow.id);
      return;
    }

    const audioRow = rowsByHash.get(file.audioHash);
    if (audioRow) {
      if (claimedRows.has(audioRow.id)) {
        actions[index] = { kind: 'duplicate-audio', ofRowId: audioRow.id };
        return;
      }
      claimedRows.add(audioRow.id);
      audioOwners.set(file.audioHash, index);
      if (isLegacy(audioRow) && audioRow.hash === file.fileHash) {
        // An untagged file: its audio hash and whole-file hash are the same.
        actions[index] = { kind: 'migrate', rowId: audioRow.id };
      } else {
        actions[index] = { kind: 'update', rowId: audioRow.id, matchedBy: 'audio' };
      }
      return;
    }

    const legacyRow = rowsByHash.get(file.fileHash);
    if (legacyRow && isLegacy(legacyRow) && !claimedRows.has(legacyRow.id)) {
      claimedRows.add(legacyRow.id);
      audioOwners.set(file.audioHash, index);
      actions[index] = { kind: 'migrate', rowId: legacyRow.id };
      return;
    }

    pending.push(index);
  });

  // Pass 2: files no fingerprint matched. Re-tagged before MAK-235, or new.
  const pendingByName = groupBy(pending, (index) => files[index].name);
  const unplaced: UnplacedFile[] = [];

  for (const index of pending) {
    const file = files[index];
    const owner = audioOwners.get(file.audioHash);
    if (owner !== undefined) {
      actions[index] = { kind: 'duplicate-audio', ofFile: owner };
      continue;
    }
    audioOwners.set(file.audioHash, index);

    const sameName = rowsByName.get(file.name) ?? [];
    const candidates = sameName.filter((row) => matchesByName(row) && !claimedRows.has(row.id));
    const onlyRow = sameName.length === 1 ? sameName[0] : undefined;
    const onlyFile = pendingByName.get(file.name)?.length === 1;

    if (onlyRow && candidates[0] === onlyRow && onlyFile) {
      claimedRows.add(onlyRow.id);
      actions[index] = { kind: 'update', rowId: onlyRow.id, matchedBy: 'filename' };
      continue;
    }

    actions[index] = { kind: 'insert' };
    if (candidates.length > 0) {
      unplaced.push({ file: index, name: file.name, candidateRowIds: candidates.map((row) => row.id) });
    }
  }

  // Rows left over whose filename belongs to a file that kept its own row in this scan. Only
  // those with the same recording as that row: a same-named row for a different song is most
  // likely a file in a folder this scan didn't include.
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const placedRowsByName = new Map<string, ExistingRow[]>();
  files.forEach((file, index) => {
    const action = actions[index];
    const row = action && 'rowId' in action ? rowsById.get(action.rowId) : undefined;
    if (!row) return;
    const placed = placedRowsByName.get(file.name);
    if (placed) placed.push(row);
    else placedRowsByName.set(file.name, [row]);
  });
  const unplacedCandidates = new Set(unplaced.flatMap((u) => u.candidateRowIds));
  const staleRows = rows
    .filter(
      (row) =>
        matchesByName(row) &&
        !claimedRows.has(row.id) &&
        !unplacedCandidates.has(row.id) &&
        (placedRowsByName.get(row.file_path) ?? []).some((placed) =>
          isSameRecording(summaryOf(row), summaryOf(placed))
        )
    )
    .map((row) => ({ rowId: row.id, file_path: row.file_path }));

  return { actions: actions as FileAction[], unplaced, staleRows };
}

/** What isSameRecording compares: stored on the row, and read from the scanned file. */
export interface RecordingSummary {
  duration_seconds: number | null;
  normalized_title: string | null;
  normalized_artist: string | null;
}

/** Re-tagging never changes the audio, so the length must agree to within this many seconds. */
export const SAME_RECORDING_DURATION_TOLERANCE_S = 1;

/**
 * Whether a row matched only by filename describes the same recording as the scanned file.
 * With a duration on both sides, it must agree (tag edits never change it), and so must the
 * normalized title or the artist: two different songs can easily be the same length. Without
 * a duration, the title and the artist must both match. Anything less is not a match: the file
 * is added as new and reported, rather than overwriting another song's row and its matches.
 */
export function isSameRecording(row: RecordingSummary, file: RecordingSummary): boolean {
  const sameTitle = !!row.normalized_title && row.normalized_title === file.normalized_title;
  const sameArtist = !!row.normalized_artist && row.normalized_artist === file.normalized_artist;
  if (row.duration_seconds != null && file.duration_seconds != null) {
    const sameLength =
      Math.abs(row.duration_seconds - file.duration_seconds) <= SAME_RECORDING_DURATION_TOLERANCE_S;
    return sameLength && (sameTitle || sameArtist);
  }
  return sameTitle && sameArtist;
}

export interface ScanPlanCounts {
  unchanged: number;
  migrate: number;
  update: number;
  insert: number;
  duplicateAudio: number;
}

export function countActions(actions: FileAction[]): ScanPlanCounts {
  const counts: ScanPlanCounts = { unchanged: 0, migrate: 0, update: 0, insert: 0, duplicateAudio: 0 };
  for (const action of actions) {
    if (action.kind === 'duplicate-audio') counts.duplicateAudio++;
    else counts[action.kind]++;
  }
  return counts;
}

/** The result of reading a file's tags: null if the file couldn't be read at all. */
export type TagReadResult = { ok: boolean; summary: RecordingSummary } | null;

export type WriteDecision =
  | { write: 'update'; rowId: string }
  /** keepRetrying: store TAGS_UNREAD_CONTENT_HASH so the next scan reads the tags again. */
  | { write: 'insert'; keepRetrying: boolean; notSameRecordingAs?: string }
  | { write: 'skip'; reason: 'unreadable' | 'tags-unreadable' };

/**
 * What to write for an `update` or `insert` file once its tags have been read.
 *
 * A failed tag read never overwrites a row: the row keeps its metadata and its old
 * content_hash, so the next scan tries again. A new file whose tags can't be read is still
 * added, with TAGS_UNREAD_CONTENT_HASH, for the same reason.
 */
export function decideWrite(
  action: Extract<FileAction, { kind: 'update' | 'insert' }>,
  read: TagReadResult,
  rowSummaries: Map<string, RecordingSummary>
): WriteDecision {
  if (!read) return { write: 'skip', reason: 'unreadable' };
  if (action.kind === 'insert') return { write: 'insert', keepRetrying: !read.ok };
  if (!read.ok) return { write: 'skip', reason: 'tags-unreadable' };
  if (action.matchedBy === 'audio') return { write: 'update', rowId: action.rowId };

  const row = rowSummaries.get(action.rowId);
  if (row && isSameRecording(row, read.summary)) return { write: 'update', rowId: action.rowId };
  return { write: 'insert', keepRetrying: false, notSameRecordingAs: action.rowId };
}
