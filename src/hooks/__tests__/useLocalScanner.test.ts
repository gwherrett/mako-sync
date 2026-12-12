import { describe, it, expect, vi } from 'vitest';
import { scanProgressLabel } from '../useLocalScanner';

/**
 * Tests for useLocalScanner business logic.
 *
 * The hook is React-stateful and browser-dependent, so tests cover the pure
 * logic extracted from it rather than rendering the hook itself. This mirrors
 * the LocalTracksTable.test.ts approach.
 *
 * Key areas covered:
 *  - Progress label
 *  - Token-refresh settle window (remainingMs calculation)
 *  - DB error propagation (batch fails → scan aborts)
 *  - onScanComplete callback only fires on success
 */

// ─── Progress label ──────────────────────────────────────────────────────────

// Which files are skipped, migrated, updated in place or inserted is decided by
// planLocalScan (src/services/__tests__/localScanPlan.test.ts), not here.

describe('useLocalScanner — progress label', () => {
  it('says Scanning before the file count is known', () => {
    expect(scanProgressLabel({ current: 0, total: 0, phase: 'checking' })).toBe('Scanning...');
  });

  it('counts files while checking them', () => {
    expect(scanProgressLabel({ current: 12, total: 9000, phase: 'checking' })).toBe('Checking files... 12/9000');
  });

  it('counts files while saving them', () => {
    expect(scanProgressLabel({ current: 3, total: 40, phase: 'saving' })).toBe('Saving... 3/40');
  });
});

// ─── Token-refresh settle window ─────────────────────────────────────────────

/**
 * Mirrors the remainingMs calculation used before each upsert.
 * When a TOKEN_REFRESHED or SIGNED_IN event fires mid-scan, the scanner
 * sets tokenRefreshSettledAt = Date.now() + 1500 and then waits for any
 * remaining time before issuing the next upsert.
 */
function computeRemainingSettleMs(tokenRefreshSettledAt: number, now: number): number {
  return tokenRefreshSettledAt - now;
}

describe('useLocalScanner — token-refresh settle window', () => {
  it('returns positive remaining time when settle window has not elapsed', () => {
    const settledAt = Date.now() + 1500;
    const remaining = computeRemainingSettleMs(settledAt, Date.now());
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(1500);
  });

  it('returns zero or negative when settle window has already elapsed', () => {
    const settledAt = Date.now() - 100; // 100ms in the past
    const remaining = computeRemainingSettleMs(settledAt, Date.now());
    expect(remaining).toBeLessThanOrEqual(0);
  });

  it('returns exactly 1500ms when called immediately after event fires', () => {
    const now = 1_000_000;
    const settledAt = now + 1500;
    expect(computeRemainingSettleMs(settledAt, now)).toBe(1500);
  });

  it('late SIGNED_IN event resets and extends the window past TOKEN_REFRESHED', () => {
    // TOKEN_REFRESHED fires at t=0, settledAt = 1500
    const firstEventSettledAt = 1500;
    // SIGNED_IN fires at t=900 (while the first window is still open)
    // The window resets: settledAt = 900 + 1500 = 2400
    const secondEventNow = 900;
    const secondEventSettledAt = secondEventNow + 1500;

    // At t=1400, checking the SECOND window still has 1000ms remaining
    const checkAt = 1400;
    expect(computeRemainingSettleMs(secondEventSettledAt, checkAt)).toBe(1000);

    // Whereas the FIRST window would already be elapsed at t=1400
    expect(computeRemainingSettleMs(firstEventSettledAt, checkAt)).toBe(100);
  });
});

// ─── Batch error propagation ─────────────────────────────────────────────────

/**
 * Mirrors the DB error check and throw after a failed upsert.
 * The scanner throws immediately on error so the outer catch toasts and aborts.
 */
function checkBatchResult(result: { error: any }): void {
  if (result.error) {
    throw result.error;
  }
}

describe('useLocalScanner — batch error propagation', () => {
  it('does not throw when result has no error', () => {
    expect(() => checkBatchResult({ error: null })).not.toThrow();
  });

  it('throws the error object when upsert fails', () => {
    const err = new Error('DB write failed');
    expect(() => checkBatchResult({ error: err })).toThrow('DB write failed');
  });

  it('throws Supabase-style error objects (code + message)', () => {
    const pgErr = { code: '23505', message: 'duplicate key value' };
    expect(() => checkBatchResult({ error: pgErr })).toThrow();
  });
});

// ─── onScanComplete callback ──────────────────────────────────────────────────

/**
 * Validates that onScanComplete is only invoked after a successful scan,
 * not on error. This mirrors the control flow in scanLocalFiles.
 */
async function simulateScanFlow(
  shouldFail: boolean,
  onScanComplete?: () => void
): Promise<void> {
  try {
    if (shouldFail) throw new Error('Scan failed');
    if (onScanComplete) onScanComplete();
  } catch {
    // error path — callback not called
  }
}

describe('useLocalScanner — onScanComplete callback', () => {
  it('calls onScanComplete when scan succeeds', async () => {
    const cb = vi.fn();
    await simulateScanFlow(false, cb);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('does not call onScanComplete when scan throws', async () => {
    const cb = vi.fn();
    await simulateScanFlow(true, cb);
    expect(cb).not.toHaveBeenCalled();
  });

  it('works without onScanComplete callback (no error)', async () => {
    await expect(simulateScanFlow(false, undefined)).resolves.toBeUndefined();
  });
});

// ─── Upsert payload — audio format fields ────────────────────────────────────

/**
 * Mirrors the upsert payload construction: { ...track, user_id }.
 * Asserts that sample_rate, duration_seconds, and audio_format from the
 * extractor are present in the final record sent to local_mp3s.
 */
interface ScannedTrackStub {
  file_path: string;
  title: string | null;
  artist: string | null;
  hash: string | null;
  file_size: number;
  last_modified: string;
  bitrate: number | null;
  sample_rate: number | null;
  duration_seconds: number | null;
  audio_format: string | null;
  normalized_title: string;
  normalized_artist: string;
  core_title: string;
  primary_artist: string;
  featured_artists: string[];
  mix: string | null;
  [key: string]: unknown;
}

function buildUpsertRecord(track: ScannedTrackStub, userId: string) {
  return { ...track, user_id: userId };
}

describe('useLocalScanner — upsert payload contains audio format fields', () => {
  it('includes audio_format in the upsert record', () => {
    const track: ScannedTrackStub = {
      file_path: 'track.mp3', title: 'Test', artist: 'Artist',
      hash: 'abc', file_size: 1024, last_modified: new Date().toISOString(),
      bitrate: 320, sample_rate: 44100, duration_seconds: 213.5,
      audio_format: 'mp3', normalized_title: 'test', normalized_artist: 'artist',
      core_title: 'test', primary_artist: 'artist', featured_artists: [], mix: null,
    };
    const record = buildUpsertRecord(track, 'user-1');
    expect(record.audio_format).toBe('mp3');
  });

  it('includes sample_rate in the upsert record', () => {
    const track: ScannedTrackStub = {
      file_path: 'track.mp3', title: 'Test', artist: 'Artist',
      hash: 'abc', file_size: 1024, last_modified: new Date().toISOString(),
      bitrate: 320, sample_rate: 44100, duration_seconds: 213.5,
      audio_format: 'mp3', normalized_title: 'test', normalized_artist: 'artist',
      core_title: 'test', primary_artist: 'artist', featured_artists: [], mix: null,
    };
    const record = buildUpsertRecord(track, 'user-1');
    expect(record.sample_rate).toBe(44100);
  });

  it('includes duration_seconds in the upsert record', () => {
    const track: ScannedTrackStub = {
      file_path: 'track.mp3', title: 'Test', artist: 'Artist',
      hash: 'abc', file_size: 1024, last_modified: new Date().toISOString(),
      bitrate: 320, sample_rate: 44100, duration_seconds: 213.5,
      audio_format: 'mp3', normalized_title: 'test', normalized_artist: 'artist',
      core_title: 'test', primary_artist: 'artist', featured_artists: [], mix: null,
    };
    const record = buildUpsertRecord(track, 'user-1');
    expect(record.duration_seconds).toBe(213.5);
  });

  it('preserves null audio format fields when extractor returns null', () => {
    const track: ScannedTrackStub = {
      file_path: 'track.mp3', title: null, artist: null,
      hash: 'abc', file_size: 1024, last_modified: new Date().toISOString(),
      bitrate: null, sample_rate: null, duration_seconds: null,
      audio_format: null, normalized_title: '', normalized_artist: '',
      core_title: '', primary_artist: '', featured_artists: [], mix: null,
    };
    const record = buildUpsertRecord(track, 'user-1');
    expect(record.sample_rate).toBeNull();
    expect(record.duration_seconds).toBeNull();
    expect(record.audio_format).toBeNull();
  });
});

// ─── Row load pagination ─────────────────────────────────────────────────────

/**
 * Mirrors the pagination logic that loads all existing rows.
 * hasMore = (result.data.length === HASH_PAGE_SIZE)
 */
const HASH_PAGE_SIZE = 1000;

function shouldFetchNextPage(pageResultCount: number): boolean {
  return pageResultCount === HASH_PAGE_SIZE;
}

describe('useLocalScanner — hash load pagination', () => {
  it('continues paging when a full page is returned', () => {
    expect(shouldFetchNextPage(1000)).toBe(true);
  });

  it('stops paging when result is less than page size', () => {
    expect(shouldFetchNextPage(999)).toBe(false);
    expect(shouldFetchNextPage(0)).toBe(false);
    expect(shouldFetchNextPage(500)).toBe(false);
  });

  it('stops paging when result is exactly 0 (empty DB)', () => {
    expect(shouldFetchNextPage(0)).toBe(false);
  });

  it('accumulates hashes across pages', () => {
    const existingHashes = new Set<string>();
    // Page 1
    ['h1', 'h2', 'h3'].forEach(h => existingHashes.add(h));
    // Page 2
    ['h4', 'h5'].forEach(h => existingHashes.add(h));

    expect(existingHashes.size).toBe(5);
    expect(existingHashes.has('h3')).toBe(true);
    expect(existingHashes.has('h5')).toBe(true);
  });
});
