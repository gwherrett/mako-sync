import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/NewAuthContext';
import {
  TrackMatchingService,
  flattenVinylRecords,
  matchVinylTracks,
  summarizeVinylMatches,
} from '@/services/trackMatching.service';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import type { PhysicalMediaRecord } from '@/types/discogs';

interface VinylMissingTracksResult {
  matched: LocalTrack[];
  missing: { position: string; title: string }[];
  isLoading: boolean;
  error: Error | null;
}

export function useVinylMissingTracks(record: PhysicalMediaRecord | null): VinylMissingTracksResult {
  const { user } = useAuth();

  // Global cache for local tracks corpus — shared across all record views
  const { data: localTracks } = useQuery({
    queryKey: ['local-tracks-corpus', user?.id],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: () => TrackMatchingService.fetchLocalTracks(user!.id),
  });

  const hasTracklist = !!record && Array.isArray(record.tracklist) && record.tracklist.length > 0;

  const { data, isLoading, error } = useQuery({
    queryKey: ['vinyl-missing', record?.id],
    enabled: !!user?.id && hasTracklist && !!localTracks,
    staleTime: 5 * 60 * 1000,
    queryFn: () => summarizeVinylMatches(matchVinylTracks(flattenVinylRecords([record!]), localTracks!)),
  });

  return {
    matched: data?.matched ?? [],
    missing: data?.missing ?? [],
    isLoading: isLoading || (!localTracks && !!user?.id),
    error: error as Error | null,
  };
}
