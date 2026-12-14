import React from 'react';
import { CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { QueueAutoConfirmed } from '@/services/reviewQueue.service';
import { QueueTrackCell } from './QueueTrackCell';
import { localTrackTitle, queueRowKey, type AlsoOn } from './reviewQueue.utils';

interface AutoConfirmedSummaryProps {
  /** Rows from any source. */
  matches: QueueAutoConfirmed[];
  /** Per-source counts, such as "40 Spotify · 17 Vinyl". Null when one source is loaded. */
  breakdown: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  limit: number;
  onShowMore: () => void;
  /** The other source a row's song is also in. */
  alsoOn?: AlsoOn;
}

/** Collapsed line for the exact matches the engine confirmed. Opens a read-only list. */
export function AutoConfirmedSummary({
  matches,
  breakdown,
  open,
  onOpenChange,
  limit,
  onShowMore,
  alsoOn = () => null,
}: AutoConfirmedSummaryProps) {
  const count = matches.length;

  return (
    <Collapsible open={open && count > 0} onOpenChange={onOpenChange}>
      <Card>
        <CollapsibleTrigger asChild disabled={count === 0}>
          <button
            type="button"
            className="flex w-full items-center gap-2 p-4 text-left text-sm font-medium disabled:cursor-default"
          >
            {open && count > 0 ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
            <span>
              {count} exact {count === 1 ? 'match' : 'matches'} auto-confirmed
              {breakdown && <span className="font-normal text-muted-foreground"> ({breakdown})</span>}
            </span>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="space-y-3 pt-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Track</TableHead>
                  <TableHead>Local file</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {matches.slice(0, limit).map(match => (
                  <TableRow key={queueRowKey(match)} data-source={match.source}>
                    <TableCell className="align-top">
                      <QueueTrackCell row={match} alsoOn={alsoOn(match)} />
                    </TableCell>
                    <TableCell className="align-top">
                      <div>{localTrackTitle(match.localTrack)}</div>
                      <div className="text-sm text-muted-foreground">
                        {match.localTrack.artist || 'Unknown artist'}
                        {match.localTrack.album && ` · ${match.localTrack.album}`}
                      </div>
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
