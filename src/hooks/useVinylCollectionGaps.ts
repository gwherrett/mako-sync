import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/NewAuthContext';
import { TrackMatchingService, groupVinylGaps, type VinylGapRecord } from '@/services/trackMatching.service';

interface VinylCollectionGapsResult {
  records: VinylGapRecord[];
  totalMissing: number;
  isLoading: boolean;
  error: Error | null;
}

export function useVinylCollectionGaps(superGenreFilter?: string): VinylCollectionGapsResult {
  const { user } = useAuth();

  // Shared local tracks corpus — same cache key as useVinylMissingTracks
  const { data: localTracks } = useQuery({
    queryKey: ['local-tracks-corpus', user?.id],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: () => TrackMatchingService.fetchLocalTracks(user!.id),
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ['vinyl-collection-gaps', user?.id, superGenreFilter],
    enabled: !!user?.id && !!localTracks,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { records, results } = await TrackMatchingService.getVinylMatchCandidates(
        user!.id,
        { superGenre: superGenreFilter },
        localTracks
      );
      return groupVinylGaps(records, results);
    },
  });

  const records = data ?? [];
  const totalMissing = records.reduce((sum, r) => sum + r.missing.length, 0);

  return {
    records,
    totalMissing,
    isLoading: isLoading || (!localTracks && !!user?.id),
    error: error as Error | null,
  };
}
