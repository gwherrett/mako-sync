import React from 'react';
import { Disc3, Music } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { QueueRow, TrackSource } from '@/services/reviewQueue.service';
import { formatLength } from '@/services/trackMatchingEngine';
import { alsoOnLabel, queueRowDisplay, queueRowLength, SOURCE_LABEL } from './reviewQueue.utils';

/** A Spotify or Vinyl badge, so rows from both sources can be told apart in one list. */
export function SourceBadge({ source }: { source: TrackSource }) {
  const Icon = source === 'vinyl' ? Disc3 : Music;
  return (
    <Badge variant="outline" className="gap-1 whitespace-nowrap px-1.5 py-0 text-xs font-normal" data-source={source}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {SOURCE_LABEL[source]}
    </Badge>
  );
}

/** "Also on vinyl" or "Also on Spotify": the song is in the other source too (MAK-226). */
export function AlsoOnBadge({ source }: { source: TrackSource }) {
  return (
    <Badge
      variant="outline"
      className="whitespace-nowrap border-dashed px-1.5 py-0 text-xs font-normal text-muted-foreground"
      data-also-on={source}
    >
      {alsoOnLabel(source)}
    </Badge>
  );
}

/**
 * The track a queue row is about: its source badge, title and artist. A vinyl row adds the
 * position and record title, with the record's cover. `alsoOn` names the other source when the
 * same song is there too.
 */
export function QueueTrackCell({
  row,
  alsoOn = null,
}: {
  row: QueueRow;
  alsoOn?: TrackSource | null;
}) {
  const { title, artist, detail, coverImageUrl } = queueRowDisplay(row);
  const length = formatLength(queueRowLength(row));

  return (
    <div className="flex items-start gap-3">
      {row.source === 'vinyl' &&
        (coverImageUrl ? (
          <img src={coverImageUrl} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded object-cover" />
        ) : (
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted">
            <Disc3 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          </div>
        ))}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{title}</span>
          <SourceBadge source={row.source} />
          {alsoOn && <AlsoOnBadge source={alsoOn} />}
        </div>
        <div className="text-sm text-muted-foreground">
          {artist}
          {length && <span className="tabular-nums" data-length> · {length}</span>}
        </div>
        {detail && <div className="text-sm text-muted-foreground">{detail}</div>}
      </div>
    </div>
  );
}
