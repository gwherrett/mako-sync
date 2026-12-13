import type { TrackReviewStatus } from '@/services/reviewDecisions';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import type { VinylTrackReview } from '@/services/vinylMatch.service';

/**
 * How the Vinyl tab's detail panel counts a track (MAK-224), by the same rules as Review
 * Matches:
 * - found: a confirmed match, or an exact (Tier 1) match.
 * - toReview: no decision yet, whether or not the engine has a core-title or fuzzy candidate.
 * - missing: confirmed missing.
 * - notWanted: the person doesn't want the track locally (MAK-239).
 */
export type VinylTrackDisplay = 'found' | 'toReview' | 'missing' | 'notWanted';

export function vinylTrackDisplay(review: TrackReviewStatus): VinylTrackDisplay {
  if (review.status === 'matched') return 'found';
  if (review.status === 'confirmedMissing') return 'missing';
  if (review.status === 'notWanted') return 'notWanted';
  return 'toReview';
}

export type RecordReviewCounts = Record<VinylTrackDisplay, number>;

/** How many tracks on a record are in each state. */
export function summarizeRecordReview(reviews: VinylTrackReview[]): RecordReviewCounts {
  const counts: RecordReviewCounts = { found: 0, toReview: 0, missing: 0, notWanted: 0 };
  for (const { review } of reviews) counts[vinylTrackDisplay(review)]++;
  return counts;
}

/** Review Matches with the Vinyl source selected. */
export const REVIEW_VINYL_PATH = '/?tab=missing&source=vinyl';

function fileLabel(track: LocalTrack | undefined): string | null {
  if (!track) return null;
  return track.file_path || [track.artist, track.title].filter(Boolean).join(' - ') || null;
}

/** The tooltip for a track's status icon. `localById` finds the file a decision points at. */
export function vinylTrackTooltip(review: TrackReviewStatus, localById: Map<string, LocalTrack>): string {
  switch (review.status) {
    case 'matched': {
      const file = fileLabel(review.tier1Track ?? localById.get(review.mp3Id));
      return file ? `Found: ${file}` : 'Found';
    }
    case 'confirmedMissing':
      return review.decision.notes ? `Confirmed missing: ${review.decision.notes}` : 'Confirmed missing';
    case 'notWanted':
      return 'Not wanted';
    case 'review': {
      if (!review.candidate) return 'To review: no likely file found.';
      const how =
        review.tier === 3
          ? `fuzzy${review.similarity !== undefined ? ` ${Math.round(review.similarity)}%` : ''}`
          : 'core title';
      return `To review: possible match (${how}) ${fileLabel(review.candidate)}`;
    }
  }
}
