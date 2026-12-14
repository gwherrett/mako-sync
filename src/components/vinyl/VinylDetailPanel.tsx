import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';

import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Loader2, Disc3, CheckCircle2, XCircle, CircleHelp, MinusCircle } from 'lucide-react';
import { useVinylRecordReview } from '@/hooks/useVinylRecordReview';
import { usePhysicalMedia } from '@/hooks/usePhysicalMedia';
import { useIsMobile } from '@/hooks/use-mobile';
import type { PhysicalMediaRecord } from '@/types/discogs';
import { isVinylTrack, readTracklist } from '@/utils/vinylTracklist';
import {
  REVIEW_VINYL_PATH,
  vinylTrackDisplay,
  vinylTrackTooltip,
  type VinylTrackDisplay,
} from '@/utils/vinylTrackStatus';

interface VinylDetailPanelProps {
  record: PhysicalMediaRecord | null;
  open: boolean;
  onClose: () => void;
}

const RATING_LABELS: Record<number, string> = {
  5: 'Mint',
  4: 'Very Good Plus',
  3: 'Good',
  2: 'Fair',
  1: 'Poor',
};

/** The status icon for each way a track can stand in review. */
const STATUS_ICONS: Record<VinylTrackDisplay, React.ReactNode> = {
  found: <CheckCircle2 className="h-4 w-4 text-green-500 shrink-0" />,
  toReview: <CircleHelp className="h-4 w-4 text-amber-500 shrink-0" />,
  missing: <XCircle className="h-4 w-4 text-red-400 shrink-0" />,
  notWanted: <MinusCircle className="h-4 w-4 text-muted-foreground shrink-0" />,
};

function RatingDisplay({ rating }: { rating: number | null }) {
  if (rating === null) return null;
  const filled = '★'.repeat(rating);
  const empty = '☆'.repeat(5 - rating);
  return (
    <Badge variant="outline" className="text-xs">
      {filled}{empty} {RATING_LABELS[rating]}
    </Badge>
  );
}

export const VinylDetailPanel: React.FC<VinylDetailPanelProps> = ({ record, open, onClose }) => {
  const { byTrackIndex, counts, localById, isLoading: isMatching } = useVinylRecordReview(record);

  const isMobile = useIsMobile();

  // Push a history entry when the sheet opens so Android back-swipe closes
  // the sheet instead of exiting the app.
  useEffect(() => {
    if (!open) return;
    window.history.pushState({ vinylDetail: true }, '');
    const handlePopState = () => onClose();
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (window.history.state?.vinylDetail) {
        window.history.back();
      }
    };
  }, [open, onClose]);

  if (!record) return null;

  const tracklist = readTracklist(record.tracklist);
  const trackCount = tracklist?.filter(isVinylTrack).length ?? 0;

  return (
    <Sheet open={open} onOpenChange={open => { if (!open) onClose(); }}>
      <SheetContent
        side={isMobile ? 'bottom' : 'right'}
        className={isMobile
          ? 'max-h-[70vh] rounded-t-2xl flex flex-col overflow-hidden'
          : 'w-full sm:max-w-lg flex flex-col'
        }
      >
        {isMobile && (
          <div className="flex justify-center pt-3 pb-1 shrink-0">
            <div className="w-12 h-1.5 rounded-full bg-muted-foreground/30" />
          </div>
        )}
        <SheetHeader>
          <SheetTitle className="flex items-start gap-3">
            {record.cover_image_url ? (
              <img
                src={record.cover_image_url}
                alt=""
                className="w-14 h-14 object-cover rounded shrink-0"
              />
            ) : (
              <div className="w-14 h-14 bg-muted rounded flex items-center justify-center shrink-0">
                <Disc3 className="h-7 w-7 text-muted-foreground/40" />
              </div>
            )}
            <div className="min-w-0">
              <p className="font-bold text-base leading-tight truncate">{record.title}</p>
              <p className="text-sm text-muted-foreground truncate">{record.artist}</p>
              <div className="flex flex-wrap gap-1 mt-1">
                {record.year && <Badge variant="secondary" className="text-xs">{record.year}</Badge>}
                {record.format && <Badge variant="outline" className="text-xs">{record.format}</Badge>}
                <RatingDisplay rating={record.rating} />
              </div>
            </div>
          </SheetTitle>
        </SheetHeader>

        <ScrollArea className="flex-1 mt-4 -mx-6 px-6">
          {/* Metadata */}
          <div className="space-y-1 text-sm">
            {record.label && <p><span className="text-muted-foreground">Label:</span> {record.label}</p>}
            {record.catalogue_number && <p><span className="text-muted-foreground">Cat. no:</span> {record.catalogue_number}</p>}
            {record.country && <p><span className="text-muted-foreground">Country:</span> {record.country}</p>}
            {record.pressing && <p><span className="text-muted-foreground">Pressing:</span> {record.pressing}</p>}
            {record.format_details && <p><span className="text-muted-foreground">Format:</span> {record.format_details}</p>}
            {record.genres && record.genres.length > 0 && (
              <p><span className="text-muted-foreground">Genres:</span> {record.genres.join(', ')}</p>
            )}
            {record.notes && <p className="text-muted-foreground italic mt-1">{record.notes}</p>}
          </div>

          {/* Tracklist + cross-reference */}
          {tracklist && tracklist.length > 0 && (
            <>
              <Separator className="my-4" />
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-semibold text-sm">Tracklist</h3>
                  {isMatching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                  {!isMatching && trackCount > 0 && (
                    <span className="text-xs text-muted-foreground text-right">
                      {counts.found}/{trackCount} in library
                      {counts.toReview > 0 && ` · ${counts.toReview} to review`}
                      {counts.missing > 0 && ` · ${counts.missing} missing`}
                      {counts.notWanted > 0 && ` · ${counts.notWanted} not wanted`}
                      {counts.toReview > 0 && (
                        <>
                          {' · '}
                          {/* replace: the panel's own history entry gives way, so closing it
                              doesn't step back over this navigation */}
                          <Link to={REVIEW_VINYL_PATH} replace onClick={onClose} className="underline hover:text-foreground">
                            Review in Review Matches
                          </Link>
                        </>
                      )}
                    </span>
                  )}
                </div>
                <div className="space-y-1">
                  {tracklist.map((t, i) => {
                    // Side headings and index titles label the tracks under them; they aren't tracks
                    if (!isVinylTrack(t)) {
                      if (!t.title?.trim()) return null;
                      return (
                        <p key={i} className="text-xs font-medium text-muted-foreground pt-2 first:pt-0">
                          {t.title}
                        </p>
                      );
                    }
                    const entry = byTrackIndex.get(i);
                    return (
                      <div key={i} className="flex items-center gap-2 text-sm py-0.5">
                        <span className="text-muted-foreground w-6 text-right shrink-0 text-xs">
                          {t.position}
                        </span>
                        <span className="flex-1 truncate">{t.title}</span>
                        {!isMatching && entry && (
                          <span title={vinylTrackTooltip(entry.review, localById)} className="shrink-0">
                            {STATUS_ICONS[vinylTrackDisplay(entry.review)]}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {!tracklist && (
            <p className="text-sm text-muted-foreground mt-4 italic">
              No tracklist available. Sync from Discogs to populate release data.
            </p>
          )}
        </ScrollArea>


      </SheetContent>
    </Sheet>
  );
};

export default VinylDetailPanel;
