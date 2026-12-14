import React from 'react';
import { Check, FolderSearch, ListChecks, MinusCircle, TriangleAlert, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { QueueReviewItem } from '@/services/reviewQueue.service';
import { formatLength, type LocalTrack } from '@/services/trackMatchingEngine';
import { LocalTrackCombobox } from './LocalTrackCombobox';
import { QueueTrackCell } from './QueueTrackCell';
import {
  CHOOSE_MIXES_MIN_TRACKS,
  getRowActions,
  getTierBadge,
  lengthMismatchWarning,
  localTrackTitle,
  queueRowDisplay,
  queueRowKey,
  queueRowLength,
  type AlsoOn,
  type VinylQueueReviewItem,
} from './reviewQueue.utils';

interface ReviewQueueTableProps {
  /** Rows from any source: Spotify likes and record tracks. */
  items: QueueReviewItem[];
  /** Every local file the user has, for the picker. */
  localTracks: LocalTrack[];
  /** `queueRowKey`s of tracks with a decision being saved. Their buttons are disabled. */
  pendingKeys: ReadonlySet<string>;
  /** Accept the row's suggested candidate. */
  onConfirm: (item: QueueReviewItem) => void;
  /** Use `localTrack` as the match. On a row with a candidate, this also rejects the candidate. */
  onPick: (item: QueueReviewItem, localTrack: LocalTrack) => void;
  /** Record that the track has no local copy. */
  onConfirmMissing: (item: QueueReviewItem) => void;
  /** The other source a row's song is also in. */
  alsoOn?: AlsoOn;
  /** Vinyl rows only: the person doesn't want the track locally. No button when left out. */
  onNotWanted?: (item: VinylQueueReviewItem) => void;
  /** Vinyl rows only: choose which of the record's tracks to keep. */
  onChooseMixes?: (item: VinylQueueReviewItem) => void;
  /** Tracks still in the queue per record id. Choose mixes shows when a record has two or more. */
  toReviewByRecord?: ReadonlyMap<string, number>;
}

/** One row per track that needs a decision. Every action saves straight away. */
export function ReviewQueueTable({
  items,
  localTracks,
  pendingKeys,
  onConfirm,
  onPick,
  onConfirmMissing,
  alsoOn = () => null,
  onNotWanted,
  onChooseMixes,
  toReviewByRecord,
}: ReviewQueueTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Track</TableHead>
          <TableHead>Tier</TableHead>
          <TableHead>Candidate local file</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map(item => {
          const { candidate } = item;
          const key = queueRowKey(item);
          const badge = getTierBadge(item);
          const actions = getRowActions(item);
          const isPending = pendingKeys.has(key);
          // The picker never offers the candidate being rejected, or files rejected before.
          const excludeIds = candidate ? [...item.rejectedMp3Ids, candidate.id] : item.rejectedMp3Ids;
          const recordTracks = item.source === 'vinyl' ? toReviewByRecord?.get(item.vinylTrack.recordId) ?? 0 : 0;
          const candidateLength = formatLength(candidate?.duration_seconds);
          const lengthWarning = candidate ? lengthMismatchWarning(queueRowLength(item), candidate.duration_seconds) : null;

          return (
            <TableRow
              key={key}
              data-tier={item.tier ?? 'none'}
              data-source={item.source}
              className={cn(isPending && 'opacity-60')}
            >
              <TableCell className="align-top">
                <QueueTrackCell row={item} alsoOn={alsoOn(item)} />
                {item.source === 'vinyl' && onChooseMixes && recordTracks >= CHOOSE_MIXES_MIN_TRACKS && (
                  <Button
                    size="sm"
                    variant="link"
                    className="mt-1 h-auto gap-1 p-0 text-xs"
                    disabled={isPending}
                    onClick={() => onChooseMixes(item)}
                  >
                    <ListChecks className="h-3.5 w-3.5" />
                    Choose mixes ({recordTracks} to review on this record)
                  </Button>
                )}
              </TableCell>
              <TableCell className="align-top">
                <Badge variant="outline" className={cn('whitespace-nowrap', badge.className)}>
                  {badge.label}
                </Badge>
              </TableCell>
              <TableCell className="max-w-xs align-top">
                {candidate ? (
                  <>
                    <div className="font-medium">{localTrackTitle(candidate)}</div>
                    <div className="text-sm text-muted-foreground">
                      {candidate.artist || 'Unknown artist'}
                      {candidate.album && ` · ${candidate.album}`}
                      {candidateLength && <span className="tabular-nums" data-length> · {candidateLength}</span>}
                    </div>
                    {lengthWarning && (
                      <Badge
                        variant="outline"
                        className="mt-1 gap-1 whitespace-nowrap border-amber-500/50 bg-amber-500/10 px-1.5 py-0 text-xs font-normal text-amber-600"
                        title="The lengths are far apart: this may be a different mix or edit."
                        data-length-mismatch
                      >
                        <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                        Length differs: {lengthWarning}
                      </Badge>
                    )}
                  </>
                ) : (
                  <span className="text-sm text-muted-foreground">No candidate</span>
                )}
              </TableCell>
              <TableCell className="align-top">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {actions.includes('confirm') && (
                    <Button size="sm" disabled={isPending} onClick={() => onConfirm(item)}>
                      <Check className="mr-1.5 h-4 w-4" />
                      Confirm
                    </Button>
                  )}
                  {(actions.includes('reject') || actions.includes('pick')) && (
                    <LocalTrackCombobox
                      localTracks={localTracks}
                      excludeIds={excludeIds}
                      preferredArtist={queueRowDisplay(item).preferredArtist}
                      onSelect={localTrack => onPick(item, localTrack)}
                    >
                      {actions.includes('reject') ? (
                        <Button size="sm" variant="outline" disabled={isPending} title="Reject and pick another file">
                          <X className="mr-1.5 h-4 w-4" />
                          Reject
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={isPending}>
                          <FolderSearch className="mr-1.5 h-4 w-4" />
                          Pick file
                        </Button>
                      )}
                    </LocalTrackCombobox>
                  )}
                  <Button size="sm" variant="ghost" disabled={isPending} onClick={() => onConfirmMissing(item)}>
                    Confirm Missing
                  </Button>
                  {item.source === 'vinyl' && onNotWanted && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => onNotWanted(item)}
                      title="You don't want this track locally. It won't be listed as missing."
                    >
                      <MinusCircle className="mr-1.5 h-4 w-4" />
                      Not wanted
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
