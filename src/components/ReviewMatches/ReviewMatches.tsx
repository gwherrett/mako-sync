import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Disc3, Filter, ListChecks, Loader2, Music, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToastAction } from '@/components/ui/toast';
import { useToast } from '@/hooks/use-toast';
import { useQueueFilterOptions, useReviewQueue } from '@/hooks/useReviewQueue';
import {
  applyDecisionToCopies,
  canApplyDecision,
  otherSource,
  pairAcrossSources,
  saveDecision,
  type QueueDecision,
  type QueueDecisionWrites,
} from '@/services/crossSourcePairs';
import {
  queueFilterOptions,
  sourcesFor,
  type QueueDecisionRef,
  type QueueReviewItem,
  type QueueRow,
  type ReviewQueueFilters,
  type SourceFilter,
} from '@/services/reviewQueue.service';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import { DANCE_ALL_VALUE, SUPERDJ_LABEL, type SuperGenre } from '@/types/genreMapping';
import { AutoConfirmedSummary } from './AutoConfirmedSummary';
import { ChooseMixesDialog } from './ChooseMixesDialog';
import { ConfirmedMissingSection } from './ConfirmedMissingSection';
import type { MissingTrack, SpotifyMissingTrack } from './confirmedMissing.utils';
import { NotWantedSummary } from './NotWantedSummary';
import { ReviewQueueTable } from './ReviewQueueTable';
import {
  alsoOnFrom,
  applyToCopiesLabel,
  countBySource,
  queueRowDisplay,
  queueRowKey,
  recordTracksToReview,
  sourceBreakdown,
  SOURCE_FILTER_OPTIONS,
  splitByCandidate,
  toReviewCountByRecord,
  type VinylQueueReviewItem,
} from './reviewQueue.utils';

/** Rows drawn at once. The next rows move up as decisions are made. */
const QUEUE_PAGE_SIZE = 50;
const SUMMARY_PAGE_SIZE = 100;
const SKELETON_ROWS = 5;
/** Long enough to read the toast and reach Undo. */
const UNDO_TOAST_MS = 8000;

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
  const [notWantedOpen, setNotWantedOpen] = useState(false);
  const [notWantedLimit, setNotWantedLimit] = useState(SUMMARY_PAGE_SIZE);
  // The record Choose mixes is open on, or null. Each open gets a new key, so the dialog
  // opens with nothing ticked even on the record it was last open on.
  const [chooseMixesRecordId, setChooseMixesRecordId] = useState<string | null>(null);
  const [chooseMixesOpenCount, setChooseMixesOpenCount] = useState(0);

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
    markNotWanted,
    undoDecision,
    unlikeTrack,
    updateSpotifyTrack,
  } = useReviewQueue(loadedFilters);

  const options = useMemo(
    () => queueFilterOptions(source, genrePairs, stylePairs, { genre, style }),
    [source, genrePairs, stylePairs, genre, style]
  );

  const writes: QueueDecisionWrites = useMemo(
    () => ({ confirmMatch, rejectCandidate, confirmTrueMissing }),
    [confirmMatch, rejectCandidate, confirmTrueMissing]
  );

  // Songs in both sources, over every loaded row whatever its state (MAK-226).
  const pairs = useMemo(
    () =>
      queue
        ? pairAcrossSources<QueueRow>([...queue.toReview, ...queue.autoConfirmed, ...queue.confirmedMissing])
        : new Map<string, QueueRow[]>(),
    [queue]
  );
  const alsoOn = useMemo(() => alsoOnFrom(pairs), [pairs]);

  // The latest queue, for a toast button clicked after the queue has changed.
  const queueRef = useRef(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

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
    setNotWantedLimit(SUMMARY_PAGE_SIZE);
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

  /** `tracks` is how many tracks the decisions cover, for the toast's wording. */
  const handleUndo = async (decisions: QueueDecisionRef[], tracks = 1) => {
    try {
      for (const decision of decisions) await undoDecision(decision);
    } catch {
      return; // The hook shows the error.
    }
    toast(
      tracks === 1
        ? { title: 'Decision undone', description: 'The track is back in the review queue.' }
        : { title: 'Decisions undone', description: `${tracks} tracks are back in the review queue.` }
    );
  };

  const undoAction = (decisions: QueueDecisionRef[], tracks = 1) => (
    <ToastAction altText="Undo this decision" onClick={() => void handleUndo(decisions, tracks)}>
      Undo
    </ToastAction>
  );

  const setPendingAll = (rows: QueueReviewItem[], pending: boolean) => {
    for (const row of rows) setPending(queueRowKey(row), pending);
  };

  /**
   * The other source's copies of a song (by `queueRowKey`) that are still in the review queue
   * and can take the decision. Read when asked, since rows can be decided after the toast opened.
   */
  const copiesStillInQueue = (copyKeys: string[], decision: QueueDecision): QueueReviewItem[] => {
    const keys = new Set(copyKeys);
    return (queueRef.current?.toReview ?? []).filter(
      row => keys.has(queueRowKey(row)) && canApplyDecision(row, decision)
    );
  };

  /** The toast's extra click: the same decision on the other copies, and one Undo for all. */
  const applyToCopies = async (
    item: QueueReviewItem,
    title: string,
    decision: QueueDecision,
    saved: QueueDecisionRef[],
    copyKeys: string[]
  ) => {
    const copies = copiesStillInQueue(copyKeys, decision);
    if (copies.length === 0) return; // Each copy was decided on its own since.
    const { title: trackTitle, artist: trackArtist } = queueRowDisplay(item);
    setPendingAll(copies, true);
    try {
      const decisions = await applyDecisionToCopies(copies, decision, saved, writes);
      toast({
        title: `${title} for ${copies.length === 1 ? 'both copies' : `all ${copies.length + 1} copies`}`,
        description: `"${trackTitle}" by ${trackArtist}`,
        duration: UNDO_TOAST_MS,
        action: undoAction(decisions, copies.length + 1),
      });
    } catch {
      // The hook shows the error. A copy that wasn't saved stays in the queue.
    } finally {
      setPendingAll(copies, false);
    }
  };

  /**
   * Save a decision on a row, then offer Undo. When the same song is in the other source and
   * still needs a decision there, the toast also offers to apply it to that copy (MAK-226).
   */
  const decide = async (item: QueueReviewItem, title: string, decision: QueueDecision) => {
    const key = queueRowKey(item);
    const { title: trackTitle, artist: trackArtist } = queueRowDisplay(item);
    const copyKeys = (pairs.get(key) ?? []).map(queueRowKey);
    setPending(key, true);
    try {
      const saved = await saveDecision(item, decision, writes);
      const copies = copiesStillInQueue(copyKeys, decision);
      toast({
        title,
        description: `"${trackTitle}" by ${trackArtist}`,
        duration: UNDO_TOAST_MS,
        action:
          copies.length > 0 ? (
            <div className="flex shrink-0 flex-col gap-2">
              <ToastAction
                altText="Apply this decision to the same song in the other source"
                onClick={() => void applyToCopies(item, title, decision, saved, copyKeys)}
              >
                {applyToCopiesLabel(otherSource(item.source), copies.length)}
              </ToastAction>
              {undoAction(saved)}
            </div>
          ) : (
            undoAction(saved)
          ),
      });
    } catch {
      // The hook shows the error. The row stays in the queue.
    } finally {
      setPending(key, false);
    }
  };

  const handleConfirm = (item: QueueReviewItem) => {
    if (!item.candidate) return;
    void decide(item, 'Match confirmed', { kind: 'file', file: item.candidate });
  };

  // On a row with a candidate, the candidate is rejected first (saveDecision).
  const handlePick = (item: QueueReviewItem, localTrack: LocalTrack) => {
    void decide(item, 'Match picked', { kind: 'file', file: localTrack });
  };

  const handleConfirmMissing = (item: QueueReviewItem) => {
    void decide(item, 'Confirmed missing', { kind: 'missing' });
  };

  /**
   * Mark vinyl rows not wanted (MAK-239), then offer one Undo for all of them. Not wanted is
   * vinyl only, so there is no Spotify copy to apply it to.
   */
  const handleMarkNotWanted = async (rows: VinylQueueReviewItem[]) => {
    if (rows.length === 0) return;
    setPendingAll(rows, true);
    try {
      const ids = await markNotWanted({ rows });
      const first = rows[0].vinylTrack;
      toast({
        title: rows.length === 1 ? 'Not wanted' : `${rows.length} tracks not wanted`,
        description:
          rows.length === 1 ? `"${first.title}" by ${first.recordArtist}` : `${first.recordTitle} by ${first.recordArtist}`,
        duration: UNDO_TOAST_MS,
        action: undoAction(
          ids.map(trackMatchId => ({ source: 'vinyl', trackMatchId })),
          rows.length
        ),
      });
    } catch {
      // The hook shows the error. The rows stay in the queue.
    } finally {
      setPendingAll(rows, false);
    }
  };

  const handleChooseMixesConfirm = (rows: VinylQueueReviewItem[]) => {
    setChooseMixesRecordId(null);
    void handleMarkNotWanted(rows);
  };

  const handleUndoMissing = (track: MissingTrack) =>
    handleUndo([{ source: track.source, trackMatchId: track.trackMatchId }]);

  const handleUnlike = async ({ spotifyTrack }: SpotifyMissingTrack) => {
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
  const notWanted = queue?.notWanted ?? [];
  const toReviewByRecord = useMemo(() => toReviewCountByRecord(queue?.toReview ?? []), [queue?.toReview]);
  const chooseMixesTracks = useMemo(
    () => (chooseMixesRecordId && queue ? recordTracksToReview(queue.toReview, chooseMixesRecordId) : []),
    [chooseMixesRecordId, queue]
  );
  const vinylRowActions = {
    onNotWanted: (item: VinylQueueReviewItem) => void handleMarkNotWanted([item]),
    onChooseMixes: (item: VinylQueueReviewItem) => {
      setChooseMixesOpenCount(count => count + 1);
      setChooseMixesRecordId(item.vinylTrack.recordId);
    },
    toReviewByRecord,
  };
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
          alsoOn={alsoOn}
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
              alsoOn={alsoOn}
              {...vinylRowActions}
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
                  alsoOn={alsoOn}
                  {...vinylRowActions}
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

      {queue && !isLoading && (
        <NotWantedSummary
          tracks={notWanted}
          open={notWantedOpen}
          onOpenChange={setNotWantedOpen}
          limit={notWantedLimit}
          onShowMore={() => setNotWantedLimit(limit => limit + SUMMARY_PAGE_SIZE)}
          onUndo={track => void handleUndo([{ source: 'vinyl', trackMatchId: track.trackMatchId }])}
        />
      )}

      <ChooseMixesDialog
        key={chooseMixesOpenCount}
        tracks={chooseMixesTracks}
        onOpenChange={open => {
          if (!open) setChooseMixesRecordId(null);
        }}
        onConfirm={handleChooseMixesConfirm}
      />

      {/* The loaded queue holds only the sources the Source filter loaded. */}
      {queue && !isLoading && (
        <ConfirmedMissingSection
          key={loadCount}
          tracks={queue.confirmedMissing}
          onUndo={handleUndoMissing}
          onUnlike={handleUnlike}
          onGenreSaved={handleGenreSaved}
          alsoOn={alsoOn}
        />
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
