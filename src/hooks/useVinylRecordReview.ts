import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/NewAuthContext';
import { TrackMatchingService } from '@/services/trackMatching.service';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import { VinylMatchService, type VinylTrackReview } from '@/services/vinylMatch.service';
import type { PhysicalMediaRecord } from '@/types/discogs';
import { summarizeRecordReview, type RecordReviewCounts } from '@/utils/vinylTrackStatus';
import { readTracklist } from '@/utils/vinylTracklist';

interface VinylRecordReviewResult {
  /** One entry per track on the record (headings skipped), keyed by tracklist index. */
  byTrackIndex: Map<number, VinylTrackReview>;
  counts: RecordReviewCounts;
  /** Every local track by id, to name the file a decision points at. */
  localById: Map<string, LocalTrack>;
  isLoading: boolean;
  error: Error | null;
}

/** Every record's panel data for a user shares this prefix, so one invalidation covers them all. */
export function vinylRecordReviewBaseKey(userId: string | undefined) {
  return ['vinyl-record-review', userId] as const;
}

/**
 * Where each track on a record stands in review, for the Vinyl tab's detail panel. Uses the
 * saved vinyl decisions, so the panel agrees with Review Matches.
 */
export function useVinylRecordReview(record: PhysicalMediaRecord | null): VinylRecordReviewResult {
  const { user } = useAuth();

  // Every local track, cached for 5 minutes across records.
  const { data: localTracks } = useQuery({
    queryKey: ['local-tracks-corpus', user?.id],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: () => TrackMatchingService.fetchLocalTracks(user!.id),
  });

  const hasTracklist = !!record && (readTracklist(record.tracklist)?.length ?? 0) > 0;

  const { data, isLoading, error } = useQuery({
    queryKey: [...vinylRecordReviewBaseKey(user?.id), record?.id],
    enabled: !!user?.id && hasTracklist && !!localTracks,
    // Decisions are made in Review Matches, so re-read them each time the panel opens. Review
    // queue writes also mark this stale (createReviewQueueMutations).
    staleTime: 0,
    queryFn: () => VinylMatchService.getRecordReview(record!, localTracks!),
  });

  const byTrackIndex = useMemo(
    () => new Map((data ?? []).map(entry => [entry.vinylTrack.trackIndex, entry])),
    [data]
  );
  const counts = useMemo(() => summarizeRecordReview(data ?? []), [data]);
  const localById = useMemo(() => new Map((localTracks ?? []).map(track => [track.id, track])), [localTracks]);

  return {
    byTrackIndex,
    counts,
    localById,
    isLoading: isLoading || (!localTracks && !!user?.id),
    error: error as Error | null,
  };
}
