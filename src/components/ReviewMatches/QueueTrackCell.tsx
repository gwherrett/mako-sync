import React from 'react';
import { Disc3, Music } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type {
  QueueAutoConfirmed,
  QueueConfirmedMissing,
  QueueReviewItem,
  TrackSource,
} from '@/services/reviewQueue.service';
import { queueRowDisplay, SOURCE_LABEL } from './reviewQueue.utils';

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

/**
 * The track a queue row is about: its source badge, title and artist. A vinyl row adds the
 * position and record title, with the record's cover.
 */
export function QueueTrackCell({ row }: { row: QueueReviewItem | QueueAutoConfirmed | QueueConfirmedMissing }) {
  const { title, artist, detail, coverImageUrl } = queueRowDisplay(row);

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
        </div>
        <div className="text-sm text-muted-foreground">{artist}</div>
        {detail && <div className="text-sm text-muted-foreground">{detail}</div>}
      </div>
    </div>
  );
}
