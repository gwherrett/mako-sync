import { describe, it, expect } from 'vitest';
import {
  TAGS_UNREAD_CONTENT_HASH,
  countActions,
  decideWrite,
  isSameRecording,
  planLocalScan,
  type ExistingRow,
  type FingerprintedFile,
  type RecordingSummary,
} from '../localScanPlan';

/** A row already on the new fingerprints. */
const row = (id: string, file_path: string, audio: string, whole: string): ExistingRow => ({
  id,
  file_path,
  hash: audio,
  content_hash: whole,
});

/** A row written before MAK-235: hash is the whole-file hash, no content_hash. */
const legacy = (id: string, file_path: string, whole: string | null): ExistingRow => ({
  id,
  file_path,
  hash: whole,
  content_hash: null,
});

const file = (name: string, audioHash: string, fileHash: string): FingerprintedFile => ({ name, audioHash, fileHash });

/** A row with what isSameRecording compares. */
const withRecording = (
  existing: ExistingRow,
  duration_seconds: number | null,
  normalized_title = 'title',
  normalized_artist = 'artist'
): ExistingRow => ({ ...existing, duration_seconds, normalized_title, normalized_artist });

describe('planLocalScan: rows on the new fingerprints', () => {
  it('skips a file whose tags have not changed', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', 'A1')], [file('a.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'unchanged', rowId: 'r1' }]);
  });

  it('updates the same row when the tags changed', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', 'A1')], [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'audio' }]);
  });

  it('updates the same row when the file was renamed and re-tagged', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', 'A1')], [file('a (1).mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'audio' }]);
  });

  it('updates only the filename when an unchanged file was renamed', () => {
    const plan = planLocalScan([row('r1', 'track.mp3', 'A', 'A1')], [file('Artist - Title.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r1' }]);
  });

  it('inserts a file with new audio', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', 'A1')], [file('b.mp3', 'B', 'B1')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }]);
    expect(plan.unplaced).toEqual([]);
  });

  it('inserts a new file even when a row on the new fingerprints has its filename', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', 'A1')], [file('a.mp3', 'B', 'B1')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }]);
    expect(plan.unplaced).toEqual([]);
  });
});

describe('planLocalScan: legacy rows (before MAK-235)', () => {
  it('migrates a legacy row when the file is unchanged', () => {
    const plan = planLocalScan([legacy('r1', 'a.mp3', 'A1')], [file('a.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r1' }]);
  });

  it('migrates a legacy row for a file with no tags (audio hash equals whole-file hash)', () => {
    const plan = planLocalScan([legacy('r1', 'a.mp3', 'A')], [file('a.mp3', 'A', 'A')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r1' }]);
  });

  it('migrates a legacy row when the file was renamed but not re-tagged', () => {
    const plan = planLocalScan([legacy('r1', 'old.mp3', 'A1')], [file('new.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r1' }]);
  });

  it('updates a legacy row by filename when the file was re-tagged before MAK-235', () => {
    const plan = planLocalScan([legacy('r1', 'a.mp3', 'A1')], [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'filename' }]);
    expect(plan.unplaced).toEqual([]);
  });

  it('does not match by filename when two rows share it, and reports the file', () => {
    const rows = [legacy('r1', 'a.mp3', 'X1'), legacy('r2', 'a.mp3', 'Y1')];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }]);
    expect(plan.unplaced).toEqual([{ file: 0, name: 'a.mp3', candidateRowIds: ['r1', 'r2'] }]);
  });

  it('does not match by filename when two unmatched files share it', () => {
    const plan = planLocalScan(
      [legacy('r1', 'a.mp3', 'X1')],
      [file('a.mp3', 'A', 'A2'), file('a.mp3', 'B', 'B2')]
    );
    expect(plan.actions).toEqual([{ kind: 'insert' }, { kind: 'insert' }]);
    expect(plan.unplaced.map((u) => u.file)).toEqual([0, 1]);
  });

  it('does not match by filename when the only row with that name is already on the new fingerprints', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'X', 'X1')], [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }]);
  });

  it('matches by filename a row whose file was hashed whole, since a tag edit changes its hash', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'X1', 'X1')], [file('a.mp3', 'X2', 'X2')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'filename' }]);
  });

  it('does not offer a new row whose tags could not be read by filename', () => {
    const rows = [row('r1', 'a.mp3', 'X', TAGS_UNREAD_CONTENT_HASH)];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }]);
    expect(plan.unplaced).toEqual([]);
    expect(plan.staleRows).toEqual([]);
  });

  it('reads the tags again of a row whose tags could not be read', () => {
    const plan = planLocalScan([row('r1', 'a.mp3', 'A', TAGS_UNREAD_CONTENT_HASH)], [file('a.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'audio' }]);
  });

  it('prefers the hash match: a legacy row matched by hash is not offered by filename', () => {
    const rows = [legacy('r1', 'a.mp3', 'A1')];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A1'), file('a.mp3', 'B', 'B1')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r1' }, { kind: 'insert' }]);
  });

  it('reports a duplicate row left behind by a re-tag before MAK-235, without touching it', () => {
    // r1 is the stale copy, r2 the row the last scan inserted for the re-tagged file
    const rows = [
      withRecording(legacy('r1', 'a.mp3', 'OLD'), 200, 'title', 'old artist'),
      withRecording(legacy('r2', 'a.mp3', 'A2'), 200),
    ];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r2' }]);
    expect(plan.staleRows).toEqual([{ rowId: 'r1', file_path: 'a.mp3' }]);
  });

  it('does not report a same-named row for a different recording', () => {
    // r1 is another song called a.mp3, in a folder this scan didn't include
    const rows = [
      withRecording(legacy('r1', 'a.mp3', 'OTHER'), 95, 'intro', 'band a'),
      withRecording(legacy('r2', 'a.mp3', 'A2'), 200),
    ];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'migrate', rowId: 'r2' }]);
    expect(plan.staleRows).toEqual([]);
  });

  it('does not report a same-named row when the recordings are unknown', () => {
    const rows = [legacy('r1', 'a.mp3', 'OLD'), legacy('r2', 'a.mp3', 'A2')];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2')]);
    expect(plan.staleRows).toEqual([]);
  });

  it('does not report rows for files outside this scan', () => {
    const plan = planLocalScan([legacy('r1', 'elsewhere.mp3', 'E1')], [file('a.mp3', 'A', 'A1')]);
    expect(plan.staleRows).toEqual([]);
  });

  it('migrates a legacy row with a null hash by filename', () => {
    const plan = planLocalScan([legacy('r1', 'a.mp3', null)], [file('a.mp3', 'A', 'A1')]);
    expect(plan.actions).toEqual([{ kind: 'update', rowId: 'r1', matchedBy: 'filename' }]);
  });
});

describe('planLocalScan: identical audio', () => {
  it('keeps one new row for two new files with the same audio', () => {
    const plan = planLocalScan([], [file('a.mp3', 'A', 'A1'), file('copy.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([{ kind: 'insert' }, { kind: 'duplicate-audio', ofFile: 0 }]);
  });

  it('skips a second copy of a file the library already has', () => {
    const plan = planLocalScan(
      [row('r1', 'a.mp3', 'A', 'A1')],
      [file('a.mp3', 'A', 'A1'), file('copy.mp3', 'A', 'A2')]
    );
    expect(plan.actions).toEqual([
      { kind: 'unchanged', rowId: 'r1' },
      { kind: 'duplicate-audio', ofFile: 0 },
    ]);
  });

  it('migrates only one of two legacy rows with the same audio, and leaves the other alone', () => {
    const rows = [legacy('r1', 'a.mp3', 'A1'), legacy('r2', 'copy.mp3', 'A2')];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A1'), file('copy.mp3', 'A', 'A2')]);
    expect(plan.actions).toEqual([
      { kind: 'migrate', rowId: 'r1' },
      { kind: 'duplicate-audio', ofFile: 0 },
    ]);
    expect(plan.staleRows).toEqual([]);
  });

  it('keeps a row with the copy it was written from, whichever copy is scanned first', () => {
    // r1 was written from copy.mp3 (content B1); a.mp3 has the same audio, other tags
    const plan = planLocalScan(
      [row('r1', 'copy.mp3', 'A', 'B1')],
      [file('a.mp3', 'A', 'A1'), file('copy.mp3', 'A', 'B1')]
    );
    expect(plan.actions).toEqual([
      { kind: 'duplicate-audio', ofFile: 1 },
      { kind: 'unchanged', rowId: 'r1' },
    ]);
  });

  it('never gives two files the same new hash', () => {
    const rows = [legacy('r1', 'a.mp3', 'X1'), legacy('r2', 'b.mp3', 'Y1')];
    const plan = planLocalScan(rows, [file('a.mp3', 'A', 'A2'), file('b.mp3', 'A', 'A3')]);
    expect(plan.actions).toEqual([
      { kind: 'update', rowId: 'r1', matchedBy: 'filename' },
      { kind: 'duplicate-audio', ofFile: 0 },
    ]);
  });
});

describe('countActions', () => {
  it('counts each kind', () => {
    expect(
      countActions([
        { kind: 'unchanged', rowId: 'a' },
        { kind: 'unchanged', rowId: 'b' },
        { kind: 'migrate', rowId: 'c' },
        { kind: 'update', rowId: 'd', matchedBy: 'audio' },
        { kind: 'insert' },
        { kind: 'duplicate-audio', ofFile: 0 },
      ])
    ).toEqual({ unchanged: 2, migrate: 1, update: 1, insert: 1, duplicateAudio: 1 });
  });
});

const recording = (
  duration_seconds: number | null,
  normalized_title: string | null = 'title',
  normalized_artist: string | null = 'artist'
): RecordingSummary => ({ duration_seconds, normalized_title, normalized_artist });

describe('isSameRecording', () => {
  it('matches when the durations agree and so does the title or the artist', () => {
    expect(isSameRecording(recording(213.4), recording(213.9, 'title', 'new artist'))).toBe(true);
    expect(isSameRecording(recording(213.4), recording(213.9, 'new title', 'artist'))).toBe(true);
  });

  it('does not match a different song of the same length', () => {
    expect(isSameRecording(recording(92), recording(92.5, 'other title', 'other artist'))).toBe(false);
  });

  it('does not match when the durations differ by more than a second', () => {
    expect(isSameRecording(recording(213), recording(250))).toBe(false);
  });

  it('falls back to title and artist when a duration is missing', () => {
    expect(isSameRecording(recording(null), recording(213))).toBe(true);
    expect(isSameRecording(recording(null), recording(213, 'other title'))).toBe(false);
    expect(isSameRecording(recording(213, 'title', 'artist'), recording(null, 'title', 'other'))).toBe(false);
  });

  it('does not match a row with no title or artist and no duration', () => {
    expect(isSameRecording(recording(null, null, null), recording(213, null, null))).toBe(false);
    expect(isSameRecording(recording(null, '', ''), recording(null, '', ''))).toBe(false);
  });
});

describe('decideWrite', () => {
  const rows = new Map<string, RecordingSummary>([['r1', recording(200)]]);
  const read = (ok: boolean, duration: number | null = 200) => ({ ok, summary: recording(duration) });

  it('skips a file that could not be read at all', () => {
    expect(decideWrite({ kind: 'insert' }, null, rows)).toEqual({ write: 'skip', reason: 'unreadable' });
  });

  it('inserts a new file, and keeps retrying it when its tags could not be read', () => {
    expect(decideWrite({ kind: 'insert' }, read(true), rows)).toEqual({ write: 'insert', keepRetrying: false });
    expect(decideWrite({ kind: 'insert' }, read(false), rows)).toEqual({ write: 'insert', keepRetrying: true });
  });

  it('never overwrites a row when the tags could not be read', () => {
    const byAudio = { kind: 'update', rowId: 'r1', matchedBy: 'audio' } as const;
    const byName = { kind: 'update', rowId: 'r1', matchedBy: 'filename' } as const;
    expect(decideWrite(byAudio, read(false), rows)).toEqual({ write: 'skip', reason: 'tags-unreadable' });
    expect(decideWrite(byName, read(false), rows)).toEqual({ write: 'skip', reason: 'tags-unreadable' });
  });

  it('updates a row matched by audio', () => {
    const byAudio = { kind: 'update', rowId: 'r1', matchedBy: 'audio' } as const;
    expect(decideWrite(byAudio, read(true, 999), rows)).toEqual({ write: 'update', rowId: 'r1' });
  });

  it('updates a row matched by filename only when it is the same recording', () => {
    const byName = { kind: 'update', rowId: 'r1', matchedBy: 'filename' } as const;
    expect(decideWrite(byName, read(true, 200.5), rows)).toEqual({ write: 'update', rowId: 'r1' });
    expect(decideWrite(byName, read(true, 320), rows)).toEqual({
      write: 'insert',
      keepRetrying: false,
      notSameRecordingAs: 'r1',
    });
  });
});
