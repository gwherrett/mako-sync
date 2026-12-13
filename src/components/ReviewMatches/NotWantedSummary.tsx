import React from 'react';
import { ChevronDown, ChevronRight, MinusCircle, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { QueueNotWanted } from '@/services/reviewQueue.service';
import { QueueTrackCell } from './QueueTrackCell';
import { queueRowKey } from './reviewQueue.utils';

interface NotWantedSummaryProps {
  /** Vinyl tracks marked not wanted (MAK-239). */
  tracks: QueueNotWanted[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  limit: number;
  onShowMore: () => void;
  /** Delete the decision, so the track goes back to the queue. */
  onUndo: (track: QueueNotWanted) => void;
  /** `trackMatchId`s being undone. Their buttons are disabled. */
  pendingIds?: ReadonlySet<string>;
}

/**
 * Collapsed line for the vinyl tracks you don't want locally. They are never missing, exported
 * or pushed. Opens a list with Undo on each.
 */
export function NotWantedSummary({
  tracks,
  open,
  onOpenChange,
  limit,
  onShowMore,
  onUndo,
  pendingIds = new Set(),
}: NotWantedSummaryProps) {
  const count = tracks.length;
  if (count === 0) return null;

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <Card>
        <CollapsibleTrigger asChild>
          <button type="button" className="flex w-full items-center gap-2 p-4 text-left text-sm font-medium">
            {open ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <MinusCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span>
              {count} vinyl {count === 1 ? 'track' : 'tracks'} not wanted
              <span className="font-normal text-muted-foreground"> · never listed as missing</span>
            </span>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="space-y-3 pt-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Track</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tracks.slice(0, limit).map(track => (
                  <TableRow key={queueRowKey(track)} data-source={track.source}>
                    <TableCell className="align-top">
                      <QueueTrackCell row={track} />
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pendingIds.has(track.trackMatchId)}
                        onClick={() => onUndo(track)}
                      >
                        <Undo2 className="mr-1.5 h-4 w-4" />
                        Undo
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {count > limit && (
              <div className="flex items-center justify-between text-sm text-muted-foreground">
                <span>
                  Showing {limit} of {count}
                </span>
                <Button variant="outline" size="sm" onClick={onShowMore}>
                  Show more
                </Button>
              </div>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
