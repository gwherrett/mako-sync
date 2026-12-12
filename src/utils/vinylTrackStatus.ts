import type { TrackReviewStatus } from '@/services/reviewDecisions';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import type { VinylTrackReview } from '@/services/vinylMatch.service';

/**
 * How the Vinyl tab's detail panel shows a track. Only a confirmed or exact match counts as
 * in the library: a core-title or fuzzy candidate stays a possible match until it is reviewed.
 */
export type VinylTrackDisplay = 'inLibrary' | 'possibleMatch' | 'notFound' | 'confirmedMissing';

export function vinylTrackDisplay(review: TrackReviewStatus): VinylTrackDisplay {
  if (review.status === 'matched') return 'inLibrary';
  if (review.status === 'confirmedMissing') return 'confirmedMissing';
  return review.candidate ? 'possibleMatch' : 'notFound';
}

export type RecordReviewCounts = Record<VinylTrackDisplay, number>;

/** How many tracks on a record are in each state. */
export function summarizeRecordReview(reviews: VinylTrackReview[]): RecordReviewCounts {
  const counts: RecordReviewCounts = { inLibrary: 0, possibleMatch: 0, notFound: 0, confirmedMissing: 0 };
  for (const { review } of reviews) counts[vinylTrackDisplay(review)]++;
  return counts;
}

function fileLabel(track: LocalTrack | undefined): string | null {
  if (!track) return null;
  return track.file_path || [track.artist, track.title].filter(Boolean).join(' - ') || null;
}

/** The tooltip for a track's status icon. `localById` finds the file a decision points at. */
export function vinylTrackTooltip(review: TrackReviewStatus, localById: Map<string, LocalTrack>): string {
  switch (review.status) {
    case 'matched': {
      const file = fileLabel(review.tier1Track ?? localById.get(review.mp3Id));
      return file ? `In library: ${file}` : 'In library';
    }
    case 'confirmedMissing':
      return review.decision.notes ? `Confirmed missing: ${review.decision.notes}` : 'Confirmed missing';
    case 'review': {
      if (!review.candidate) return 'Not found in library. Not reviewed yet.';
      const how =
        review.tier === 3
          ? `fuzzy${review.similarity !== undefined ? ` ${Math.round(review.similarity)}%` : ''}`
          : 'core title';
      return `Possible match (${how}): ${fileLabel(review.candidate)}. Review it in Review Matches.`;
    }
  }
}
