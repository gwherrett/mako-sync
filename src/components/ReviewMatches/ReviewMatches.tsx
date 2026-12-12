import React, { useMemo, useState } from 'react';
import { AlertCircle, Disc3, Filter, ListChecks, Loader2, Music, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToastAction } from '@/components/ui/toast';
import { VinylGapsView } from '@/components/VinylGapsView';
import { useToast } from '@/hooks/use-toast';
import { useQueueFilterOptions, useReviewQueue } from '@/hooks/useReviewQueue';
import type { ConfirmedMissingTrack } from '@/services/manualMatch.service';
import {
  queueFilterOptions,
  queueTrackRef,
  sourcesFor,
  type QueueConfirmedMissing,
  type QueueDecisionRef,
  type QueueReviewItem,
  type ReviewQueueFilters,
  type SourceFilter,
} from '@/services/reviewQueue.service';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import { DANCE_ALL_VALUE, SUPERDJ_LABEL, type SuperGenre } from '@/types/genreMapping';
import { AutoConfirmedSummary } from './AutoConfirmedSummary';
import { ConfirmedMissingSection } from './ConfirmedMissingSection';
import { ReviewQueueTable } from './ReviewQueueTable';
import {
  candidateMatchMethod,
  countBySource,
  queueRowDisplay,
  queueRowKey,
  sourceBreakdown,
  SOURCE_FILTER_OPTIONS,
  splitByCandidate,
} from './reviewQueue.utils';

/** Rows drawn at once. The next rows move up as decisions are made. */
const QUEUE_PAGE_SIZE = 50;
const SUMMARY_PAGE_SIZE = 100;
const SKELETON_ROWS = 5;
/** Long enough to read the toast and reach Undo. */
const UNDO_TOAST_MS = 8000;

type SpotifyConfirmedMissing = Extract<QueueConfirmedMissing, { source: 'spotify' }>;

interface ReviewMatchesProps {
  superGenres: string[];
  /** The Source filter the page opens on, from `?source=`. Default All. */
  source?: SourceFilter;
  /** Called on Load with the Source it loaded, so the URL keeps it. */
  onSourceChange?: (source: SourceFilter) => void;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** " (40 Spotify · 17 Vinyl)", or nothing when one source is loaded. */
function withBreakdown(breakdown: string | null): string {
  return breakdown ? ` (${breakdown})` : '';
}

const ReviewMatches: React.FC<ReviewMatchesProps> = ({ superGenres, source: initialSource = 'all', onSourceChange }) => {
  const { toast } = useToast();
  const [vinylSuperGenreFilter, setVinylSuperGenreFilter] = useState('all');
  // Bumped on every Load, so Confirmed Missing starts with nothing selected.
  const [loadCount, setLoadCount] = useState(0);

  // Filters: source, then supergenre -> genre (Spotify) or style (Vinyl) -> artist.
  // They apply when Load Review Queue is clicked.
  const [source, setSource] = useState<SourceFilter>(initialSource);
  const [superGenre, setSuperGenre] = useState('all');
  const [genre, setGenre] = useState('all');
  const [style, setStyle] = useState('all');
  const [artist, setArtist] = useState('all');
  // The filters of the queue on screen. Null until Load Review Queue is clicked.
  const [loadedFilters, setLoadedFilters] = useState<ReviewQueueFilters | null>(null);

  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());
  const [queueLimit, setQueueLimit] = useState(QUEUE_PAGE_SIZE);
  const [potentialLimit, setPotentialLimit] = useState(QUEUE_PAGE_SIZE);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryLimit, setSummaryLimit] = useState(SUMMARY_PAGE_SIZE);

  const { genrePairs, stylePairs, isLoading: isLoadingFilters } = useQueueFilterOptions(source, superGenre);
  const {
    queue,
    isLoading,
    isRefreshing,
    error,
    bulkAutoConfirmTier1,
    confirmMatch,
    rejectCandidate,
    confirmTrueMissing,
    undoDecision,
    unlikeTrack,
    updateSpotifyTrack,
  } = useReviewQueue(loadedFilters);

  const options = useMemo(
    () => queueFilterOptions(source, genrePairs, stylePairs, { genre, style }),
    [source, genrePairs, stylePairs, genre, style]
  );

  const handleSourceChange = (value: SourceFilter) => {
    setSource(value);
    // Genre and Style belong to one source, and the artist list changes with the source.
    setGenre('all');
    setStyle('all');
    setArtist('all');
  };

  // A new ?source= (Back, or a link while the tab is open) sets the filter. Load writes the
  // source it loaded to the URL, which already matches the filter, so that changes nothing.
  const [urlSource, setUrlSource] = useState(initialSource);
  if (initialSource !== urlSource) {
    setUrlSource(initialSource);
    if (initialSource !== source) handleSourceChange(initialSource);
  }

  const handleSuperGenreChange = (value: string) => {
    setSuperGenre(value);
    setGenre('all');
    setStyle('all');
    setArtist('all');
  };

  const handleGenreChange = (value: string) => {
    setGenre(value);
    setArtist('all');
  };

  const handleStyleChange = (value: string) => {
    setStyle(value);
    setArtist('all');
  };

  const handleLoad = async () => {
    const filters: ReviewQueueFilters = { source, superGenre, artist, genre, style };
    let confirmed: Awaited<ReturnType<typeof bulkAutoConfirmTier1>>;
    try {
      confirmed = await bulkAutoConfirmTier1(filters);
    } catch {
      return; // The hook shows the error as a toast and in the queue card.
    }
    const total = confirmed.spotify + confirmed.vinyl;
    const breakdown = sourceBreakdown(confirmed, sourcesFor(source));
    toast({
      title: `${total} exact ${plural(total, 'match', 'matches')} confirmed`,
      ...(breakdown && { description: breakdown }),
    });
    setQueueLimit(QUEUE_PAGE_SIZE);
    setPotentialLimit(QUEUE_PAGE_SIZE);
    setSummaryLimit(SUMMARY_PAGE_SIZE);
    setLoadCount(count => count + 1);
    setLoadedFilters(filters);
    onSourceChange?.(source);
  };

  const setPending = (key: string, pending: boolean) => {
    setPendingKeys(prev => {
      const next = new Set(prev);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleUndo = async (decisions: QueueDecisionRef[]) => {
    try {
      for (const decision of decisions) await undoDecision(decision);
    } catch {
      return; // The hook shows the error.
    }
    toast({ title: 'Decision undone', description: 'The track is back in the review queue.' });
  };

  /**
   * Run a decision's writes, then offer Undo. `save` resolves to the ids of the rows it wrote,
   * in the order Undo should delete them. They are in the row's own source's table.
   */
  const decide = async (item: QueueReviewItem, title: string, save: () => Promise<string[]>) => {
    const key = queueRowKey(item);
    const { title: trackTitle, artist: trackArtist } = queueRowDisplay(item);
    setPending(key, true);
    try {
      const decisions = (await save()).map(trackMatchId => ({ source: item.source, trackMatchId }));
      toast({
        title,
        description: `"${trackTitle}" by ${trackArtist}`,
        duration: UNDO_TOAST_MS,
        action: (
          <ToastAction altText="Undo this decision" onClick={() => void handleUndo(decisions)}>
            Undo
          </ToastAction>
        ),
      });
    } catch {
      // The hook shows the error. The row stays in the queue.
    } finally {
      setPending(key, false);
    }
  };

  const handleConfirm = (item: QueueReviewItem) => {
    const { candidate } = item;
    if (!candidate) return;
    void decide(item, 'Match confirmed', async () => [
      await confirmMatch({
        track: queueTrackRef(item),
        mp3Id: candidate.id,
        options: {
          method: candidateMatchMethod(item),
          confidence: item.tier === 3 ? item.similarity ?? null : null,
          source: 'human',
        },
      }),
    ]);
  };

  const handlePick = (item: QueueReviewItem, localTrack: LocalTrack) => {
    const track = queueTrackRef(item);
    void decide(item, 'Match picked', async () => {
      // The suggested file is rejected first, so the row records which tier got it wrong.
      const rejectedId = item.candidate
        ? await rejectCandidate({ track, mp3Id: item.candidate.id, options: { method: candidateMatchMethod(item) } })
        : null;
      const confirmedId = await confirmMatch({
        track,
        mp3Id: localTrack.id,
        options: { method: 'manual', source: 'human' },
      });
      // Undo deletes the confirm, then the reject.
      return rejectedId ? [confirmedId, rejectedId] : [confirmedId];
    });
  };

  const handleConfirmMissing = (item: QueueReviewItem) => {
    void decide(item, 'Confirmed missing', async () => [await confirmTrueMissing({ track: queueTrackRef(item) })]);
  };

  const handleUndoMissing = (track: ConfirmedMissingTrack) =>
    handleUndo([{ source: 'spotify', trackMatchId: track.trackMatchId }]);

  const handleUnlike = async ({ spotifyTrack }: ConfirmedMissingTrack) => {
    try {
      await unlikeTrack({ spotifyLikedId: spotifyTrack.id, spotifyId: spotifyTrack.spotify_id });
    } catch {
      return; // The hook shows the error.
    }
    toast({ title: 'Unliked', description: `"${spotifyTrack.title}" removed from your Spotify library.` });
  };

  const handleGenreSaved = (trackId: string, superGenreValue: SuperGenre | null, isOverride: boolean) => {
    updateSpotifyTrack(trackId, { super_genre: superGenreValue, super_genre_manual_override: isOverride });
  };

  const hasFilters = superGenre !== 'all' || genre !== 'all' || style !== 'all' || artist !== 'all';
  const loadedSources = sourcesFor(loadedFilters?.source);
  const { potentialMatches, noCandidate: toReview } = useMemo(
    () => splitByCandidate(queue?.toReview ?? []),
    [queue?.toReview]
  );
  const autoConfirmed = queue?.autoConfirmed ?? [];
  // Vinyl tracks join Confirmed Missing in MAK-225. Until then it lists Spotify tracks only.
  const spotifyConfirmedMissing = useMemo(
    () => (queue?.confirmedMissing ?? []).filter((row): row is SpotifyConfirmedMissing => row.source === 'spotify'),
    [queue?.confirmedMissing]
  );
  const breakdownOf = (rows: { source: 'spotify' | 'vinyl' }[]) => sourceBreakdown(countBySource(rows), loadedSources);
  const showQueueCard = isLoading || !!error || !!queue;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ListChecks className="h-5 w-5" />
            Review Matches
          </CardTitle>
          <CardDescription>
            Exact matches are confirmed for you. Check the rest: confirm the suggested file, pick another, or
            mark the track as missing. Each decision saves straight away.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm font-medium">Filters:</span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Source:</span>
              <Select value={source} onValueChange={value => handleSourceChange(value as SourceFilter)}>
                <SelectTrigger className="w-32" aria-label="Source">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SOURCE_FILTER_OPTIONS.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      <span className="flex items-center gap-1.5">
                        {option.value === 'spotify' && <Music className="h-4 w-4" />}
                        {option.value === 'vinyl' && <Disc3 className="h-4 w-4" />}
                        {option.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Supergenre:</span>
              <Select value={superGenre} onValueChange={handleSuperGenreChange}>
                <SelectTrigger className="w-40" aria-label="Supergenre">
                  <SelectValue placeholder="All" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All ({superGenres.length})</SelectItem>
                  <SelectSeparator />
                  <SelectItem value={DANCE_ALL_VALUE}>{SUPERDJ_LABEL}</SelectItem>
                  <SelectSeparator />
                  {superGenres.map(value => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {source === 'spotify' && (
              <FilterSelect
                label="Genre"
                value={genre}
                values={options.genres}
                onChange={handleGenreChange}
                disabled={isLoadingFilters}
              />
            )}

            {source === 'vinyl' && (
              <FilterSelect
                label="Style"
                value={style}
                values={options.styles}
                onChange={handleStyleChange}
                disabled={isLoadingFilters}
              />
            )}

            <FilterSelect
              label="Artist"
              value={artist}
              values={options.artists}
              onChange={setArtist}
              disabled={isLoadingFilters}
              className="w-48"
            />

            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={() => handleSuperGenreChange('all')}>
                Clear All
              </Button>
            )}
          </div>

          <Button onClick={() => void handleLoad()} disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading...
              </>
            ) : (
              'Load Review Queue'
            )}
          </Button>
        </CardContent>
      </Card>

      {queue && !isLoading && (
        <AutoConfirmedSummary
          matches={autoConfirmed}
          breakdown={breakdownOf(autoConfirmed)}
          open={summaryOpen}
          onOpenChange={setSummaryOpen}
          limit={summaryLimit}
          onShowMore={() => setSummaryLimit(limit => limit + SUMMARY_PAGE_SIZE)}
        />
      )}

      {queue && !isLoading && potentialMatches.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5" />
              Potential Matches
            </CardTitle>
            <CardDescription>
              {potentialMatches.length} {plural(potentialMatches.length, 'track has', 'tracks have')} a likely
              local file{withBreakdown(breakdownOf(potentialMatches))}. Confirm it, or reject it and pick another.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ReviewQueueTable
              items={potentialMatches.slice(0, potentialLimit)}
              localTracks={queue.localTracks}
              pendingKeys={pendingKeys}
              onConfirm={handleConfirm}
              onPick={handlePick}
              onConfirmMissing={handleConfirmMissing}
            />
            {potentialMatches.length > potentialLimit && (
              <div className="flex items-center justify-between text-sm text-muted-foreground">
                <span>
                  Showing {potentialLimit} of {potentialMatches.length}. More rows move up as you decide.
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPotentialLimit(limit => limit + QUEUE_PAGE_SIZE)}
                >
                  Show more
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {showQueueCard && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Review Queue
              {isRefreshing && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Refreshing" />}
            </CardTitle>
            {queue && !isLoading && toReview.length > 0 && (
              <CardDescription>
                {toReview.length} {plural(toReview.length, 'track needs', 'tracks need')} a decision
                {withBreakdown(breakdownOf(toReview))}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {error && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/50 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error.message}</span>
              </div>
            )}

            {isLoading ? (
              <div className="space-y-3" aria-busy="true" aria-label="Loading review queue">
                {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                  <div key={i} className="flex items-center gap-4">
                    <Skeleton className="h-10 flex-1" />
                    <Skeleton className="h-6 w-20" />
                    <Skeleton className="h-10 flex-1" />
                    <Skeleton className="h-8 w-48" />
                  </div>
                ))}
              </div>
            ) : queue && toReview.length === 0 ? (
              <div className="py-8 text-center">
                <Music className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                {potentialMatches.length > 0 ? (
                  <>
                    <h3 className="mb-2 text-lg font-semibold">No tracks without a candidate</h3>
                    <p className="text-muted-foreground">
                      Every remaining track has a potential match. Check them in Potential Matches above.
                    </p>
                  </>
                ) : (
                  <>
                    <h3 className="mb-2 text-lg font-semibold">Nothing left to review</h3>
                    <p className="text-muted-foreground">
                      Every track in this selection has a decision. Change the filters to review another part
                      of your library.
                    </p>
                  </>
                )}
              </div>
            ) : queue ? (
              <>
                <ReviewQueueTable
                  items={toReview.slice(0, queueLimit)}
                  localTracks={queue.localTracks}
                  pendingKeys={pendingKeys}
                  onConfirm={handleConfirm}
                  onPick={handlePick}
                  onConfirmMissing={handleConfirmMissing}
                />
                {toReview.length > queueLimit && (
                  <div className="flex items-center justify-between text-sm text-muted-foreground">
                    <span>
                      Showing {queueLimit} of {toReview.length}. More rows move up as you decide.
                    </span>
                    <Button variant="outline" size="sm" onClick={() => setQueueLimit(limit => limit + QUEUE_PAGE_SIZE)}>
                      Show more
                    </Button>
                  </div>
                )}
              </>
            ) : null}
          </CardContent>
        </Card>
      )}

      {queue && !isLoading && loadedSources.includes('spotify') && (
        <ConfirmedMissingSection
          key={loadCount}
          tracks={spotifyConfirmedMissing}
          onUndo={handleUndoMissing}
          onUnlike={handleUnlike}
          onGenreSaved={handleGenreSaved}
        />
      )}

      {/* Until MAK-225 moves vinyl into Confirmed Missing, the old gaps view stays below. */}
      {sourcesFor(source).includes('vinyl') && (
        <div>
          <h3 className="mb-3 flex items-center gap-2 text-base font-semibold">
            <Disc3 className="h-4 w-4" /> Vinyl Gaps
          </h3>
          <VinylGapsView superGenreFilter={vinylSuperGenreFilter} onSuperGenreChange={setVinylSuperGenreFilter} />
        </div>
      )}
    </div>
  );
};

interface FilterSelectProps {
  label: string;
  value: string;
  values: string[];
  onChange: (value: string) => void;
  disabled: boolean;
  className?: string;
}

/** A filter select with an "All (n)" option first. */
function FilterSelect({ label, value, values, onChange, disabled, className = 'w-40' }: FilterSelectProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">{label}:</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger className={className} aria-label={label}>
          <SelectValue placeholder="All" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All ({values.length})</SelectItem>
          {values.map(option => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export default ReviewMatches;
