import { useCallback, useMemo } from 'react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/NewAuthContext';
import { useToast } from '@/hooks/use-toast';
import {
  confirmedMissingFields,
  createReviewCacheActions,
  useReviewFilterOptions,
  useReviewQuery,
  useVinylFilterOptions,
  withSpotifyTrackPatched,
  type ErrorToast,
  type SpotifyTrackGenrePatch,
  type UnlikeTrackVariables,
} from '@/hooks/useMatchReview';
import { vinylRecordReviewBaseKey } from '@/hooks/useVinylRecordReview';
import { DuplicateDetectionService } from '@/services/duplicateDetection.service';
import type { ConfirmMatchOptions, ConfirmMissingOptions, RejectCandidateOptions } from '@/services/reviewDecisions';
import {
  ReviewQueueService,
  queueTrackKey,
  queueTrackRef,
  sourcesFor,
  type QueueConfirmedMissing,
  type QueueDecisionRef,
  type QueueNotWanted,
  type QueueReviewItem,
  type QueueTrackRef,
  type ReviewQueue,
  type ReviewQueueFilters,
  type SourceFilter,
} from '@/services/reviewQueue.service';

/**
 * The review queue across sources (Spotify, vinyl or both) and the writes a person makes on
 * it. The cache updates and toasts are shared with useMatchReview.
 */

const QUERY_KEY = 'review_queue';

export interface QueueConfirmMatchVariables {
  track: QueueTrackRef;
  mp3Id: string;
  options: ConfirmMatchOptions;
}

export interface QueueRejectCandidateVariables {
  track: QueueTrackRef;
  mp3Id: string;
  options: RejectCandidateOptions;
}

export interface QueueConfirmMissingVariables {
  track: QueueTrackRef;
  options?: ConfirmMissingOptions;
}

export interface QueueMarkNotWantedVariables {
  /** Vinyl rows to mark not wanted. Spotify rows can't be (MAK-239). */
  rows: Extract<QueueReviewItem, { source: 'vinyl' }>[];
}

/** Every combined queue a user has loaded shares this prefix. */
export function reviewQueueBaseKey(userId: string | undefined) {
  return [QUERY_KEY, userId] as const;
}

/** The key holds only the filters the source uses, so ignored ones don't split the cache. */
export function reviewQueueQueryKey(userId: string | undefined, filters: ReviewQueueFilters | null) {
  const source = filters?.source ?? 'all';
  return [
    ...reviewQueueBaseKey(userId),
    source,
    filters?.superGenre ?? 'all',
    filters?.artist ?? 'all',
    source === 'spotify' ? filters?.genre ?? 'all' : 'all',
    source === 'vinyl' ? filters?.style ?? 'all' : 'all',
  ] as const;
}

/** Mutation options for every combined-queue write. Built outside the hook for testing. */
export function createReviewQueueMutations({
  queryClient,
  toast,
  userId,
}: {
  queryClient: QueryClient;
  toast: ErrorToast;
  userId: string | undefined;
}) {
  const { invalidate, failWith, decided, undone, unliked } = createReviewCacheActions<
    QueueReviewItem,
    QueueConfirmedMissing
  >({
    queryClient,
    toast,
    baseKey: reviewQueueBaseKey(userId),
    // The Vinyl tab's detail panel shows the same decisions.
    alsoInvalidate: [vinylRecordReviewBaseKey(userId)],
  });

  const baseKey = reviewQueueBaseKey(userId);

  // Marked rows leave the queue and join Not wanted straight away. The refetch then reconciles.
  const markedNotWanted = (ids: string[], { rows }: QueueMarkNotWantedVariables) => {
    const keys = new Set(rows.map(row => queueTrackKey(queueTrackRef(row))));
    const reviewedAt = new Date().toISOString();
    const added: QueueNotWanted[] = rows.map((row, i) => ({
      source: 'vinyl',
      vinylTrack: row.vinylTrack,
      trackMatchId: ids[i],
      reviewedAt,
    }));
    queryClient.setQueriesData<ReviewQueue>({ queryKey: baseKey }, queue =>
      queue && {
        ...queue,
        toReview: queue.toReview.filter(item => !keys.has(queueTrackKey(queueTrackRef(item)))),
        notWanted: [...(queue.notWanted ?? []), ...added],
      }
    );
    invalidate();
  };

  // An undone not-wanted row leaves that list straight away, as a confirmed-missing row does.
  const undoneNotWanted = (trackMatchId: string) => {
    queryClient.setQueriesData<ReviewQueue>({ queryKey: baseKey }, queue =>
      queue && { ...queue, notWanted: (queue.notWanted ?? []).filter(row => row.trackMatchId !== trackMatchId) }
    );
  };

  const isTrack = (track: QueueTrackRef) => {
    const key = queueTrackKey(track);
    return (item: QueueReviewItem) => queueTrackKey(queueTrackRef(item)) === key;
  };

  return {
    bulkAutoConfirmTier1: {
      mutationFn: (filters: ReviewQueueFilters) => {
        if (!userId) throw new Error('Sign in to review matches.');
        return ReviewQueueService.bulkAutoConfirmTier1(userId, filters);
      },
      onSuccess: invalidate,
      onError: failWith('Could not confirm exact matches'),
    },
    confirmMatch: {
      mutationFn: ({ track, mp3Id, options }: QueueConfirmMatchVariables) =>
        ReviewQueueService.confirmMatch(track, mp3Id, options),
      onSuccess: (_id: string, { track }: QueueConfirmMatchVariables) => decided(isTrack(track)),
      onError: failWith('Could not confirm match'),
    },
    rejectCandidate: {
      mutationFn: ({ track, mp3Id, options }: QueueRejectCandidateVariables) =>
        ReviewQueueService.rejectCandidate(track, mp3Id, options),
      onSuccess: invalidate,
      onError: failWith('Could not reject candidate'),
    },
    confirmTrueMissing: {
      mutationFn: ({ track, options }: QueueConfirmMissingVariables) =>
        ReviewQueueService.confirmTrueMissing(track, options),
      onSuccess: (trackMatchId: string, { track, options }: QueueConfirmMissingVariables) =>
        decided(isTrack(track), (item): QueueConfirmedMissing => {
          const fields = confirmedMissingFields(trackMatchId, options);
          return item.source === 'spotify'
            ? { source: 'spotify', spotifyTrack: item.spotifyTrack, ...fields }
            : { source: 'vinyl', vinylTrack: item.vinylTrack, ...fields };
        }),
      onError: failWith('Could not confirm missing'),
    },
    markNotWanted: {
      mutationFn: ({ rows }: QueueMarkNotWantedVariables) =>
        ReviewQueueService.markNotWanted(rows.map(row => row.vinylTrack)),
      onSuccess: markedNotWanted,
      onError: failWith('Could not mark not wanted'),
    },
    undoDecision: {
      mutationFn: (decision: QueueDecisionRef) => ReviewQueueService.undoDecision(decision),
      onSuccess: (_result: void, { source, trackMatchId }: QueueDecisionRef) => {
        if (source === 'vinyl') undoneNotWanted(trackMatchId);
        undone(item => item.source === source && item.trackMatchId === trackMatchId);
      },
      onError: failWith('Could not undo decision'),
    },
    unlikeTrack: {
      mutationFn: ({ spotifyId }: UnlikeTrackVariables) => {
        if (!userId) throw new Error('Sign in to unlike tracks.');
        return DuplicateDetectionService.unlikeTrack(spotifyId, userId);
      },
      // Only Spotify rows can be unliked. Vinyl rows stay.
      onSuccess: (_result: void, { spotifyLikedId }: UnlikeTrackVariables) => unliked(spotifyLikedId),
      onError: failWith('Failed to unlike'),
    },
  };
}

/**
 * The combined review queue for the filters, plus the writes a person makes on it.
 * Pass `null` until the person asks for a queue: nothing is fetched before then.
 */
export function useReviewQueue(filters: ReviewQueueFilters | null) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const userId = user?.id;

  const query = useReviewQuery(
    reviewQueueQueryKey(userId, filters),
    !!userId && filters !== null,
    () => ReviewQueueService.getQueue(userId!, filters!)
  );

  const mutations = useMemo(
    () => createReviewQueueMutations({ queryClient, toast, userId }),
    [queryClient, toast, userId]
  );
  const bulkAutoConfirm = useMutation(mutations.bulkAutoConfirmTier1);
  const confirmMatch = useMutation(mutations.confirmMatch);
  const rejectCandidate = useMutation(mutations.rejectCandidate);
  const confirmTrueMissing = useMutation(mutations.confirmTrueMissing);
  const markNotWanted = useMutation(mutations.markNotWanted);
  const undoDecision = useMutation(mutations.undoDecision);
  const unlikeTrack = useMutation(mutations.unlikeTrack);

  const updateSpotifyTrack = useCallback(
    (spotifyLikedId: string, patch: SpotifyTrackGenrePatch) => {
      queryClient.setQueriesData<ReviewQueue>({ queryKey: reviewQueueBaseKey(userId) }, queue =>
        queue && withSpotifyTrackPatched(queue, spotifyLikedId, patch)
      );
    },
    [queryClient, userId]
  );

  return {
    queue: query.data,
    isLoading: bulkAutoConfirm.isPending || query.isLoading,
    isRefreshing: query.isFetching && !query.isLoading,
    error: bulkAutoConfirm.error ?? query.error,
    bulkAutoConfirmTier1: bulkAutoConfirm.mutateAsync,
    confirmMatch: confirmMatch.mutateAsync,
    rejectCandidate: rejectCandidate.mutateAsync,
    confirmTrueMissing: confirmTrueMissing.mutateAsync,
    markNotWanted: markNotWanted.mutateAsync,
    undoDecision: undoDecision.mutateAsync,
    unlikeTrack: unlikeTrack.mutateAsync,
    updateSpotifyTrack,
  };
}

/**
 * The raw pairs behind the filter selects for a source filter. Only the sources the filter
 * loads are read; pass the pairs to `queueFilterOptions` to get the select options.
 */
export function useQueueFilterOptions(source: SourceFilter, superGenre: string) {
  const sources = sourcesFor(source);
  const spotify = useReviewFilterOptions(superGenre, sources.includes('spotify'));
  const vinyl = useVinylFilterOptions(superGenre, sources.includes('vinyl'));
  return {
    genrePairs: spotify.pairs,
    stylePairs: vinyl.pairs,
    isLoading: spotify.isLoading || vinyl.isLoading,
  };
}
