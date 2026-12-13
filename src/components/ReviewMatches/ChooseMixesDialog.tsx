import React, { useState } from 'react';
import { Disc3, MinusCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { queueRowKey, type VinylQueueReviewItem } from './reviewQueue.utils';

interface ChooseMixesDialogProps {
  /** The record's tracks still in the review queue, in tracklist order. Empty closes the dialog. */
  tracks: VinylQueueReviewItem[];
  onOpenChange: (open: boolean) => void;
  /** Mark these tracks not wanted. The dialog closes once called. */
  onConfirm: (notWanted: VinylQueueReviewItem[]) => void;
  /** A write is in flight. */
  isSaving?: boolean;
}

/**
 * Choose the mixes you want from a record in one step (MAK-240). Every track you don't tick is
 * marked not wanted; ticked tracks stay in the queue for the usual review.
 */
export function ChooseMixesDialog({ tracks, onOpenChange, onConfirm, isSaving = false }: ChooseMixesDialogProps) {
  const open = tracks.length > 0;
  const record = tracks[0]?.vinylTrack;
  // Keyed by record, so reopening the dialog on another record starts with nothing ticked.
  const [wanted, setWanted] = useState<{ recordId: string | null; keys: ReadonlySet<string> }>({
    recordId: null,
    keys: new Set(),
  });
  const wantedKeys = wanted.recordId === record?.recordId ? wanted.keys : new Set<string>();
  const notWanted = tracks.filter(track => !wantedKeys.has(queueRowKey(track)));

  const toggle = (key: string, checked: boolean) => {
    const keys = new Set(wantedKeys);
    if (checked) keys.add(key);
    else keys.delete(key);
    setWanted({ recordId: record?.recordId ?? null, keys });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            {record?.coverImageUrl ? (
              <img src={record.coverImageUrl} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />
            ) : (
              <Disc3 className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="min-w-0">
              <span className="block truncate">{record?.recordTitle}</span>
              <span className="block truncate text-sm font-normal text-muted-foreground">{record?.recordArtist}</span>
            </span>
          </DialogTitle>
          <DialogDescription>
            Tick the mixes you want. The rest are marked not wanted: they leave the queue and are never listed
            as missing. Tracks on this record that already have a decision aren&apos;t listed.
          </DialogDescription>
        </DialogHeader>

        <ul className="max-h-80 space-y-1 overflow-y-auto" aria-label="Tracks still to review">
          {tracks.map(track => {
            const key = queueRowKey(track);
            const id = `choose-mix-${key}`;
            const checked = wantedKeys.has(key);
            return (
              <li key={key}>
                <label
                  htmlFor={id}
                  className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                >
                  <Checkbox
                    id={id}
                    checked={checked}
                    onCheckedChange={value => toggle(key, value === true)}
                    disabled={isSaving}
                  />
                  <span className="w-8 shrink-0 font-mono text-xs text-muted-foreground">
                    {track.vinylTrack.position}
                  </span>
                  <span className={checked ? 'font-medium' : 'text-muted-foreground'}>{track.vinylTrack.title}</span>
                </label>
              </li>
            );
          })}
        </ul>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            Cancel
          </Button>
          <Button onClick={() => onConfirm(notWanted)} disabled={isSaving || notWanted.length === 0}>
            <MinusCircle className="mr-1.5 h-4 w-4" />
            Mark {notWanted.length} not wanted
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
