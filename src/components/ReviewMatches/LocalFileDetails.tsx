import React from 'react';
import { TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatLength, type LocalTrack } from '@/services/trackMatchingEngine';
import { lengthMismatchWarning } from './reviewQueue.utils';

interface LocalFileDetailsProps {
  file: LocalTrack;
  /** The Spotify or vinyl track's length in seconds, or null when unknown. */
  trackLength: number | null;
}

/**
 * A local file's "Artist · Album · 4:12" line, with a warning when its length is far from the
 * track's. Shared by the review queue and the auto-confirmed list so the two read the same.
 */
export function LocalFileDetails({ file, trackLength }: LocalFileDetailsProps) {
  const length = formatLength(file.duration_seconds);
  const warning = lengthMismatchWarning(trackLength, file.duration_seconds);

  return (
    <>
      <div className="text-sm text-muted-foreground">
        {file.artist || 'Unknown artist'}
        {file.album && ` · ${file.album}`}
        {length && <span className="tabular-nums" data-length> · {length}</span>}
      </div>
      {warning && (
        <Badge
          variant="outline"
          className="mt-1 gap-1 whitespace-nowrap border-amber-500/50 bg-amber-500/10 px-1.5 py-0 text-xs font-normal text-amber-600"
          title="The lengths are far apart: this may be a different mix or edit."
          data-length-mismatch
        >
          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          Length differs: {warning}
        </Badge>
      )}
    </>
  );
}
