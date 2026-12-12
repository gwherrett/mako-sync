import { describe, it, expect } from 'vitest';
import { trackReviewStatus, type ReviewDecision, type EngineVerdict } from '@/services/reviewDecisions';
import type { LocalTrack } from '@/services/trackMatchingEngine';
import type { VinylTrackReview } from '@/services/vinylMatch.service';
import { summarizeRecordReview, vinylTrackDisplay, vinylTrackTooltip } from '@/utils/vinylTrackStatus';

/** Tests for the review status shown in the Vinyl tab's detail panel (MAK-224). */

function local(id: string, title: string): LocalTrack {
  return { id, title, artist: 'Artist A', primary_artist: 'Artist A', album: null, genre: null, file_path: `${id}.mp3` };
}

function decision(id: string, mp3Id: string | null, isConfirmed: boolean | null, notes: string | null = null): ReviewDecision {
  return { id, mp3_id: mp3Id, is_confirmed: isConfirmed, reviewed_at: '2026-12-01T00:00:00.000Z', failure_category: null, notes };
}

const L1 = local('l1', 'Track One');
const L2 = local('l2', 'Track Two');
const TIER1: EngineVerdict = { matched: true, tier: 1, matchedLocalTrack: L1 };
const TIER2: EngineVerdict = { matched: true, tier: 2, matchedLocalTrack: L2 };
const TIER3: EngineVerdict = { matched: true, tier: 3, matchedLocalTrack: L2, similarity: 91.4 };
const NONE: EngineVerdict = { matched: false, tier: null };

describe('trackReviewStatus', () => {
  it('counts an unsaved Tier 1 result as matched, with no decision yet', () => {
    expect(trackReviewStatus(TIER1, [])).toEqual({ status: 'matched', mp3Id: 'l1', decisionId: null, tier1Track: L1 });
  });

  it('keeps Tier 2 and Tier 3 candidates in review until a person decides', () => {
    expect(trackReviewStatus(TIER2, [])).toEqual({ status: 'review', candidate: L2, tier: 2, rejectedMp3Ids: [] });
    expect(trackReviewStatus(TIER3, [])).toMatchObject({ status: 'review', candidate: L2, tier: 3, similarity: 91.4 });
  });

  it("matches a person's pick of another file, without a Tier 1 track", () => {
    expect(trackReviewStatus(TIER2, [decision('d1', 'l9', true)])).toEqual({ status: 'matched', mp3Id: 'l9', decisionId: 'd1' });
  });

  it('keeps the Tier 1 track when the confirmed row is the engine file', () => {
    expect(trackReviewStatus(TIER1, [decision('d1', 'l1', true)])).toEqual({
      status: 'matched', mp3Id: 'l1', decisionId: 'd1', tier1Track: L1,
    });
  });

  it('reports a confirmed-missing row', () => {
    const missing = decision('d1', null, true);
    expect(trackReviewStatus(TIER1, [missing])).toEqual({ status: 'confirmedMissing', decision: missing });
  });

  it('drops a rejected candidate, even at Tier 1', () => {
    expect(trackReviewStatus(TIER1, [decision('d1', 'l1', false)])).toEqual({
      status: 'review', candidate: null, tier: null, rejectedMp3Ids: ['l1'],
    });
  });

  it('leaves an unreviewed suggestion row in review', () => {
    expect(trackReviewStatus(TIER2, [decision('d1', 'l2', null)])).toMatchObject({ status: 'review', candidate: L2 });
  });
});

describe('vinylTrackDisplay and summarizeRecordReview', () => {
  const reviews = [TIER1, TIER2, TIER3, NONE].map((match, i) => ({
    vinylTrack: { trackIndex: i } as VinylTrackReview['vinylTrack'],
    review: trackReviewStatus(match, []),
  }));
  reviews.push({
    vinylTrack: { trackIndex: 4 } as VinylTrackReview['vinylTrack'],
    review: trackReviewStatus(NONE, [decision('d1', null, true)]),
  });

  it('shows only confirmed and exact matches as in the library', () => {
    expect(reviews.map(r => vinylTrackDisplay(r.review))).toEqual([
      'inLibrary', 'possibleMatch', 'possibleMatch', 'notFound', 'confirmedMissing',
    ]);
  });

  it('counts each state', () => {
    expect(summarizeRecordReview(reviews)).toEqual({ inLibrary: 1, possibleMatch: 2, notFound: 1, confirmedMissing: 1 });
    expect(summarizeRecordReview([])).toEqual({ inLibrary: 0, possibleMatch: 0, notFound: 0, confirmedMissing: 0 });
  });
});

describe('vinylTrackTooltip', () => {
  const localById = new Map([['l9', local('l9', 'Picked By Hand')]]);

  it('names the file for a match, looking up a person pick by id', () => {
    expect(vinylTrackTooltip(trackReviewStatus(TIER1, []), localById)).toBe('In library: l1.mp3');
    expect(vinylTrackTooltip(trackReviewStatus(NONE, [decision('d1', 'l9', true)]), localById)).toBe('In library: l9.mp3');
    expect(vinylTrackTooltip(trackReviewStatus(NONE, [decision('d1', 'gone', true)]), localById)).toBe('In library');
  });

  it('says how a possible match was found', () => {
    expect(vinylTrackTooltip(trackReviewStatus(TIER2, []), localById))
      .toBe('Possible match (core title): l2.mp3. Review it in Review Matches.');
    expect(vinylTrackTooltip(trackReviewStatus(TIER3, []), localById))
      .toBe('Possible match (fuzzy 91%): l2.mp3. Review it in Review Matches.');
  });

  it('separates not found from confirmed missing, with notes', () => {
    expect(vinylTrackTooltip(trackReviewStatus(NONE, []), localById)).toBe('Not found in library. Not reviewed yet.');
    expect(vinylTrackTooltip(trackReviewStatus(NONE, [decision('d1', null, true)]), localById)).toBe('Confirmed missing');
    expect(vinylTrackTooltip(trackReviewStatus(NONE, [decision('d1', null, true, 'white label')]), localById))
      .toBe('Confirmed missing: white label');
  });
});
