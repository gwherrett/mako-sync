import React, { useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import type { TablesInsert } from '@/integrations/supabase/types';
import type { User } from '@supabase/supabase-js';
import { errorFields } from '@/utils/errorUtils';
import { scanDirectoryForLocalFiles } from '@/services/fileScanner';
import { extractMetadataBatchWithStatus } from '@/services/metadataExtractor';
import { withTimeout } from '@/utils/promiseUtils';
import { fingerprintFile, type FileFingerprint } from '@/utils/audioFingerprint';
import {
  TAGS_UNREAD_CONTENT_HASH,
  countActions,
  decideWrite,
  planLocalScan,
  type ExistingRow,
  type FileAction,
  type RecordingSummary,
} from '@/services/localScanPlan';

const DB_UPSERT_TIMEOUT_MS = 60000; // 60 seconds per batch
const BATCH_SIZE = 25; // Files re-read per DB batch (sequential processing prevents API exhaustion)
const MIGRATE_BATCH_SIZE = 100; // Rows per fingerprint-only update (no metadata to send)
const ROW_LOAD_TIMEOUT_MS = 30000;
const BATCH_DELAY_MS = 500; // Delay between batches to allow browser cleanup
const ROW_PAGE_SIZE = 1000; // Supabase max rows per query

export type ScanPhase = 'checking' | 'saving';

export interface ScanProgress {
  current: number;
  total: number;
  phase: ScanPhase;
}

const IDLE_PROGRESS: ScanProgress = { current: 0, total: 0, phase: 'checking' };

/** Button text while a scan runs. */
export function scanProgressLabel(progress: ScanProgress): string {
  if (progress.total === 0) return 'Scanning...';
  const verb = progress.phase === 'checking' ? 'Checking files' : 'Saving';
  return `${verb}... ${progress.current}/${progress.total}`;
}

type LoadedRow = ExistingRow & RecordingSummary;

/**
 * Loads the fields the scan plan needs for all of the user's local files. Ordered by id so the
 * pages don't overlap. Throws on error: scanning without the existing rows would add every file
 * again.
 */
async function loadExistingRows(userId: string): Promise<LoadedRow[]> {
  const rows: LoadedRow[] = [];
  for (let page = 0; ; page++) {
    const result = await withTimeout(
      supabase
        .from('local_mp3s')
        .select('id, hash, content_hash, file_path, duration_seconds, normalized_title, normalized_artist')
        .eq('user_id', userId)
        .order('id')
        .range(page * ROW_PAGE_SIZE, (page + 1) * ROW_PAGE_SIZE - 1)
        .then(r => r),
      ROW_LOAD_TIMEOUT_MS,
      'Loading your local files timed out'
    );
    if (result.error) throw result.error;
    const data = result.data ?? [];
    rows.push(...data);
    if (data.length < ROW_PAGE_SIZE) return rows;
  }
}

export const useLocalScanner = (onScanComplete?: () => void) => {
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress>(IDLE_PROGRESS);
  const { toast } = useToast();
  const [user, setUser] = useState<User | null>(null);

  // Get user on mount
  React.useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setUser(user));
  }, []);

  const scanLocalFiles = async () => {
    if (!user) {
      toast({
        title: "Authentication Required",
        description: "Please sign in to scan local files.",
        variant: "destructive",
      });
      return;
    }

    setIsScanning(true);
    setScanProgress(IDLE_PROGRESS);

    // Detect token refreshes mid-scan so we can pause before the next write
    // rather than letting the in-flight request hang and timeout.
    //
    // We listen for both TOKEN_REFRESHED and SIGNED_IN because a tab visibility
    // change triggers _onVisibilityChanged → _recoverAndRefresh which emits both
    // events in sequence. TOKEN_REFRESHED fires first but the Supabase client's
    // internal setSession lock may still be held when it does — SIGNED_IN fires
    // after the full refresh cycle completes.
    let tokenRefreshPending = false;
    let tokenRefreshSettledAt = 0;
    const TOKEN_REFRESH_SETTLE_MS = 1500; // outlast the 1000ms setSession timeout + buffer
    const { data: { subscription: authSubscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        tokenRefreshPending = true;
        tokenRefreshSettledAt = Date.now() + TOKEN_REFRESH_SETTLE_MS;
        console.log(`🔑 Auth event '${event}' mid-scan, will pause before next batch (settle by +${TOKEN_REFRESH_SETTLE_MS}ms)`);
      }
    });

    /** If a token refresh fired since the last write, wait out its settle window. */
    const waitForAuthSettle = async () => {
      if (!tokenRefreshPending) return;
      const remainingMs = tokenRefreshSettledAt - Date.now();
      if (remainingMs > 0) {
        console.log(`⏸️ Pausing ${remainingMs}ms for token refresh to settle...`);
        await new Promise(resolve => setTimeout(resolve, remainingMs));
      }
      tokenRefreshPending = false;
    };

    type LocalFileRecord = TablesInsert<'local_mp3s'>;

    const upsert = async (records: LocalFileRecord[], onConflict: 'id' | 'user_id,hash', label: string) => {
      await waitForAuthSettle();
      const result = await withTimeout(
        supabase
          .from('local_mp3s')
          .upsert(records, { onConflict, ignoreDuplicates: false })
          .then(r => r),
        DB_UPSERT_TIMEOUT_MS,
        `${label} timed out after ${DB_UPSERT_TIMEOUT_MS / 1000}s`
      );
      if (result.error) {
        console.error(`❌ ${label} failed:`, result.error);
        throw result.error;
      }
    };

    try {
      const localFiles = await scanDirectoryForLocalFiles();

      toast({
        title: "Scan Started",
        description: `Found ${localFiles.length} local files. Checking which ones changed...`,
      });

      const existingRows = await loadExistingRows(user.id);
      console.log(`✅ Loaded ${existingRows.length} existing rows`);

      // 1. Fingerprint every file: audio only (identity) and whole file (changed tags). A file
      // that can't be read (locked, moved, a cloud placeholder) is left out of this scan.
      const scanned: Array<{ file: File; fingerprint: FileFingerprint }> = [];
      const unreadable: string[] = [];
      setScanProgress({ current: 0, total: localFiles.length, phase: 'checking' });
      for (let i = 0; i < localFiles.length; i++) {
        try {
          scanned.push({ file: localFiles[i], fingerprint: await fingerprintFile(localFiles[i]) });
        } catch (error) {
          console.error(`❌ Couldn't read ${localFiles[i].name}:`, error);
          unreadable.push(localFiles[i].name);
        }
        if (i % 10 === 9 || i === localFiles.length - 1) {
          setScanProgress({ current: i + 1, total: localFiles.length, phase: 'checking' });
        }
      }
      const wholeFileOnly = scanned.filter(s => !s.fingerprint.audioOnly).map(s => s.file.name);
      if (wholeFileOnly.length > 0) {
        console.warn(
          `⚠️ ${wholeFileOnly.length} files couldn't be read as MP3, FLAC or M4A, so after a tag edit the scan can only find their row by filename:`,
          wholeFileOnly
        );
      }

      // 2. Decide what to do with each file.
      const plan = planLocalScan(
        existingRows,
        scanned.map(({ file, fingerprint }) => ({
          name: file.name,
          audioHash: fingerprint.audioHash,
          fileHash: fingerprint.fileHash,
        }))
      );
      const counts = countActions(plan.actions);
      console.log('📋 Scan plan:', counts);
      const duplicateAudio = plan.actions
        .map((action, i) => ({ action, i }))
        .filter(({ action }) => action.kind === 'duplicate-audio');
      if (duplicateAudio.length > 0) {
        console.warn(`⚠️ ${duplicateAudio.length} files have the same audio as another file and were skipped:`);
        console.table(duplicateAudio.map(({ i }) => ({ file: scanned[i].file.name })));
      }

      // 3. Write.
      const toMigrate = plan.actions
        .map((action, i) => ({ action, i }))
        .filter((entry): entry is { action: Extract<FileAction, { kind: 'migrate' }>; i: number } =>
          entry.action.kind === 'migrate');
      const toRead = plan.actions
        .map((action, i) => ({ action, i }))
        .filter((entry): entry is { action: Extract<FileAction, { kind: 'update' | 'insert' }>; i: number } =>
          entry.action.kind === 'update' || entry.action.kind === 'insert');

      const totalWrites = toMigrate.length + toRead.length;
      let written = 0;
      setScanProgress({ current: 0, total: totalWrites, phase: 'saving' });

      // Unchanged files (pre-MAK-235 rows, or renamed): write fingerprints and filename only.
      for (let start = 0; start < toMigrate.length; start += MIGRATE_BATCH_SIZE) {
        const batch = toMigrate.slice(start, start + MIGRATE_BATCH_SIZE);
        await upsert(
          batch.map(({ action, i }) => ({
            id: action.rowId,
            user_id: user.id,
            file_path: scanned[i].file.name,
            hash: scanned[i].fingerprint.audioHash,
            content_hash: scanned[i].fingerprint.fileHash,
          })),
          'id',
          `Updating fingerprints (batch ${start / MIGRATE_BATCH_SIZE + 1})`
        );
        written += batch.length;
        setScanProgress({ current: written, total: totalWrites, phase: 'saving' });
      }

      // New and re-tagged files: read their tags, then insert or update in place.
      const { NormalizationService } = await import('@/services/normalization.service');
      const normalizer = new NormalizationService();
      const rowSummaries = new Map<string, RecordingSummary>(existingRows.map(row => [row.id, row]));

      let updatedCount = 0;
      let insertedCount = 0;
      const tagsUnreadable: string[] = [];
      const notSameRecording: Array<{ file: string; existingRowId: string }> = [];

      for (let start = 0; start < toRead.length; start += BATCH_SIZE) {
        const batch = toRead.slice(start, start + BATCH_SIZE);
        const batchNumber = start / BATCH_SIZE + 1;
        const results = await extractMetadataBatchWithStatus(
          batch.map(({ i }) => scanned[i].file),
          (current) => setScanProgress({ current: written + current, total: totalWrites, phase: 'saving' })
        );

        const updates: LocalFileRecord[] = [];
        const inserts: LocalFileRecord[] = [];
        results.forEach((result, j) => {
          const { action, i } = batch[j];
          const { file, fingerprint } = scanned[i];
          const normalized = result ? normalizer.processMetadata(result.track.title, result.track.artist) : null;
          const decision = decideWrite(
            action,
            result && normalized
              ? {
                  ok: result.ok,
                  summary: {
                    duration_seconds: result.track.duration_seconds,
                    normalized_title: normalized.normalizedTitle,
                    normalized_artist: normalized.normalizedArtist,
                  },
                }
              : null,
            rowSummaries
          );

          if (decision.write === 'skip') {
            if (decision.reason === 'unreadable') unreadable.push(file.name);
            else tagsUnreadable.push(file.name);
            return;
          }
          if (!result || !normalized) return;

          const record: LocalFileRecord = {
            ...result.track,
            user_id: user.id,
            hash: fingerprint.audioHash,
            content_hash: fingerprint.fileHash,
            normalized_title: normalized.normalizedTitle,
            normalized_artist: normalized.normalizedArtist,
            core_title: normalized.coreTitle,
            primary_artist: normalized.primaryArtist,
            featured_artists: normalized.featuredArtists,
            mix: normalized.mix,
          };
          if (decision.write === 'update') {
            updates.push({ ...record, id: decision.rowId });
          } else {
            // This content_hash never matches the file, so the next scan reads its tags again.
            inserts.push(decision.keepRetrying ? { ...record, content_hash: TAGS_UNREAD_CONTENT_HASH } : record);
            if (decision.keepRetrying) tagsUnreadable.push(file.name);
            if (decision.notSameRecordingAs) {
              notSameRecording.push({ file: file.name, existingRowId: decision.notSameRecordingAs });
            }
          }
        });

        if (updates.length > 0) await upsert(updates, 'id', `Updating re-tagged files (batch ${batchNumber})`);
        if (inserts.length > 0) await upsert(inserts, 'user_id,hash', `Adding new files (batch ${batchNumber})`);
        updatedCount += updates.length;
        insertedCount += inserts.length;

        written += batch.length;
        setScanProgress({ current: written, total: totalWrites, phase: 'saving' });

        if (start + BATCH_SIZE < toRead.length) {
          await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
        }
      }

      // 4. Report.
      if (unreadable.length > 0) {
        console.warn(`⚠️ ${unreadable.length} files couldn't be read and were left out of this scan:`, unreadable);
      }
      if (tagsUnreadable.length > 0) {
        console.warn(
          `⚠️ ${tagsUnreadable.length} files' tags couldn't be read. Existing rows were left as they were, and the next scan will try again:`,
          tagsUnreadable
        );
      }
      const unplaced = [
        ...plan.unplaced.map(u => ({ file: u.name, existingRowIds: u.candidateRowIds.join(', ') })),
        ...notSameRecording.map(n => ({ file: n.file, existingRowIds: n.existingRowId })),
      ];
      if (unplaced.length > 0) {
        console.warn(
          `⚠️ ${unplaced.length} files were added as new rows, but rows with the same filename already exist and the scan couldn't confirm which one is this file:`
        );
        console.table(unplaced);
      }
      if (plan.staleRows.length > 0) {
        console.warn(
          `⚠️ ${plan.staleRows.length} rows have the same filename and recording as a file that kept its own row, so they may be leftovers from an earlier re-tag. They were not changed; check them before deleting, since deleting a row deletes its matches:`
        );
        console.table(plan.staleRows);
      }

      const finalCounts = { ...counts, update: updatedCount, insert: insertedCount };
      console.log(`✅ Scan complete:`, finalCounts);
      const parts = [
        insertedCount > 0 ? `${insertedCount} new` : null,
        updatedCount > 0 ? `${updatedCount} updated` : null,
        counts.unchanged + counts.migrate > 0 ? `${counts.unchanged + counts.migrate} unchanged` : null,
        counts.duplicateAudio > 0 ? `${counts.duplicateAudio} duplicate copies skipped` : null,
      ].filter(Boolean);
      const problems = [
        unreadable.length > 0 ? `${unreadable.length} couldn't be read` : null,
        tagsUnreadable.length > 0 ? `${tagsUnreadable.length} with unreadable tags` : null,
        unplaced.length + plan.staleRows.length > 0
          ? `${unplaced.length + plan.staleRows.length} possible duplicates to check`
          : null,
      ].filter(Boolean);
      toast({
        title: "Scan Complete",
        description:
          (parts.length > 0 ? `${parts.join(', ')}.` : 'No files found.') +
          (problems.length > 0 ? ` ${problems.join(', ')} (see console).` : ''),
      });

      onScanComplete?.();
    } catch (error: unknown) {
      console.error('❌ Scan error:', error);
      toast({
        title: "Scan Failed",
        description: errorFields(error).message || "Failed to scan local files.",
        variant: "destructive",
      });
    } finally {
      authSubscription.unsubscribe();
      setIsScanning(false);
      setScanProgress(IDLE_PROGRESS);
    }
  };

  return {
    isScanning,
    scanLocalFiles,
    scanProgress,
  };
};
