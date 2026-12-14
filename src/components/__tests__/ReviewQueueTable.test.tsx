import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AutoConfirmedSummary } from '@/components/ReviewMatches/AutoConfirmedSummary';
import { NotWantedSummary } from '@/components/ReviewMatches/NotWantedSummary';
import { ReviewQueueTable } from '@/components/ReviewMatches/ReviewQueueTable';
import { pairAcrossSources } from '@/services/crossSourcePairs';
import {
  alsoOnFrom,
  alsoOnLabel,
  applyToCopiesLabel,
  countBySource,
  getRowActions,
  getTierBadge,
  lengthMismatchWarning,
  localTrackTitle,
  parseSourceFilter,
  queueRowDisplay,
  queueRowKey,
  queueRowLength,
  recordTracksToReview,
  searchLocalTracks,
  sourceBreakdown,
  splitByCandidate,
  toReviewCountByRecord,
} from '@/components/ReviewMatches/reviewQueue.utils';
import type { QueueAutoConfirmed, QueueNotWanted, QueueReviewItem } from '@/services/reviewQueue.service';
import type { VinylFlatTrack } from '@/services/trackMatching.service';
import type { LocalTrack, SpotifyTrack } from '@/services/trackMatchingEngine';

/**
 * Tests for the review queue table (MAK-180, MAK-223). The suite runs without a DOM, so rows
 * are rendered to static markup and the per-row logic is tested through its pure helpers.
 */

type ReviewItem = QueueReviewItem;

function spotify(id: string, title: string, artist: string): SpotifyTrack {
  return {
    id, spotify_id: `sp-${id}`, title, artist, primary_artist: artist, album: 'Album', genre: 'deep house',
    super_genre: 'House', super_genre_manual_override: false,
  };
}

function local(id: string, title: string | null, artist: string | null): LocalTrack {
  return { id, title, artist, primary_artist: artist, album: 'Local Album', genre: null, file_path: `${id}.mp3` };
}

function vinyl(trackIndex: number, title: string, coverImageUrl: string | null = 'https://img/cover.jpg'): VinylFlatTrack {
  return {
    recordId: 'rec-1', recordTitle: 'Atmospheric Beats', recordArtist: 'Kerri Chandler', coverImageUrl,
    super_genre: 'House', position: `A${trackIndex}`, title, trackIndex,
  };
}

const coreTitleItem: ReviewItem = {
  source: 'spotify',
  spotifyTrack: spotify('s2', 'Rain (Remastered)', 'Kerri Chandler'),
  candidate: local('m2', 'Rain', 'Kerri Chandler'),
  tier: 2,
  rejectedMp3Ids: [],
};
const fuzzyItem: ReviewItem = {
  source: 'spotify',
  spotifyTrack: spotify('s3', 'Bar A Thym', 'Kerri Chandler'),
  candidate: local('m3', 'Bar A Thyme', 'Kerri Chandler'),
  tier: 3,
  similarity: 86.6,
  rejectedMp3Ids: [],
};
const noMatchItem: ReviewItem = {
  source: 'spotify',
  spotifyTrack: spotify('s4', 'Atmosphere', 'Kerri Chandler'),
  candidate: null,
  tier: null,
  rejectedMp3Ids: [],
};

/** The markup of each body row, keyed by its data-tier attribute. */
function renderRows(items: ReviewItem[], pendingKeys: string[] = []): Record<string, string> {
  const noop = () => {};
  const html = renderToStaticMarkup(
    <ReviewQueueTable
      items={items}
      localTracks={[]}
      pendingKeys={new Set(pendingKeys)}
      onConfirm={noop}
      onPick={noop}
      onConfirmMissing={noop}
    />
  );
  const rows: Record<string, string> = {};
  for (const [row, tier] of html.matchAll(/<tr[^>]*data-tier="([^"]+)"[^>]*>.*?<\/tr>/gs)) {
    rows[tier] = row;
  }
  return rows;
}

/** The text of every button in a row, in order. */
function buttonLabels(rowHtml: string): string[] {
  return [...rowHtml.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, inner]) =>
    inner.replace(/<[^>]+>/g, '').trim()
  );
}

describe('ReviewQueueTable — buttons per tier', () => {
  const rows = renderRows([coreTitleItem, fuzzyItem, noMatchItem]);

  it('renders one row per Spotify track', () => {
    expect(Object.keys(rows).sort()).toEqual(['2', '3', 'none']);
  });

  it('offers Confirm, Reject and Confirm Missing on a Core Title row', () => {
    expect(buttonLabels(rows['2'])).toEqual(['Confirm', 'Reject', 'Confirm Missing']);
  });

  it('offers Confirm, Reject and Confirm Missing on a Fuzzy row', () => {
    expect(buttonLabels(rows['3'])).toEqual(['Confirm', 'Reject', 'Confirm Missing']);
  });

  it('offers the picker and Confirm Missing on a no-match row', () => {
    expect(buttonLabels(rows['none'])).toEqual(['Pick file', 'Confirm Missing']);
  });

  it('treats a row whose candidate was rejected as a no-match row', () => {
    const rejected: ReviewItem = { ...noMatchItem, rejectedMp3Ids: ['m9'] };
    expect(buttonLabels(renderRows([rejected])['none'])).toEqual(['Pick file', 'Confirm Missing']);
  });

  it('disables every button on a row while its decision is saving', () => {
    const pending = renderRows([coreTitleItem, noMatchItem], ['spotify:s2']);
    expect(pending['2'].match(/<button[^>]*\sdisabled=""/g)).toHaveLength(3);
    expect(pending['none']).not.toMatch(/<button[^>]*\sdisabled=""/);
  });
});

describe('ReviewQueueTable — row content', () => {
  const rows = renderRows([coreTitleItem, fuzzyItem, noMatchItem]);

  it('shows the Spotify title and artist', () => {
    expect(rows['2']).toContain('Rain (Remastered)');
    expect(rows['2']).toContain('Kerri Chandler');
  });

  it('shows the candidate by its tags: title, artist and album', () => {
    expect(rows['3']).toContain('Bar A Thyme');
    expect(rows['3']).toContain('Kerri Chandler · Local Album');
  });

  it('does not show the candidate file path (MAK-207)', () => {
    expect(rows['3']).not.toContain('m3.mp3');
  });

  it('shows the file name for a candidate with no title tag', () => {
    const untagged: ReviewItem = {
      ...fuzzyItem,
      candidate: { ...local('m5', null, null), file_path: 'D:\\Music\\House/Metro - Hold Your Wig.mp3' },
    };
    const row = renderRows([untagged])['3'];
    expect(row).toContain('Metro - Hold Your Wig');
    expect(row).not.toContain('Music');
    expect(row).not.toContain('.mp3');
  });

  it('says there is no candidate on a no-match row', () => {
    expect(rows['none']).toContain('No candidate');
  });
});

describe('tier badge', () => {
  it('labels each tier', () => {
    expect(getTierBadge(coreTitleItem).label).toBe('Core Title');
    expect(getTierBadge(fuzzyItem).label).toBe('Fuzzy 87%');
    expect(getTierBadge(noMatchItem).label).toBe('No Match');
  });

  it('leaves the % off a Fuzzy badge with no similarity', () => {
    expect(getTierBadge({ tier: 3 }).label).toBe('Fuzzy');
  });

  it('gives Fuzzy an amber colour that Core Title and No Match do not have', () => {
    expect(getTierBadge(fuzzyItem).className).toContain('amber');
    expect(getTierBadge(coreTitleItem).className).not.toContain('amber');
    expect(getTierBadge(noMatchItem).className).toContain('text-muted-foreground');
  });

  it('applies the badge text and colour classes to the rendered badge', () => {
    const rows = renderRows([coreTitleItem, fuzzyItem, noMatchItem]);
    expect(rows['3']).toMatch(/class="[^"]*bg-amber-500\/10[^"]*text-amber-600[^"]*"[^>]*>Fuzzy 87%</);
    expect(rows['2']).toMatch(/class="[^"]*bg-muted[^"]*text-foreground[^"]*"[^>]*>Core Title</);
    expect(rows['none']).toMatch(/class="[^"]*text-muted-foreground[^"]*"[^>]*>No Match</);
  });
});

describe('row helpers', () => {
  it('lists the actions for each kind of row', () => {
    expect(getRowActions(fuzzyItem)).toEqual(['confirm', 'reject', 'confirmMissing']);
    expect(getRowActions(noMatchItem)).toEqual(['pick', 'confirmMissing']);
  });
});

describe('localTrackTitle', () => {
  it('uses the title tag when there is one', () => {
    expect(localTrackTitle({ title: 'Rain', file_path: 'a/b/other.mp3' })).toBe('Rain');
  });

  it('falls back to the file name without folders or extension', () => {
    expect(localTrackTitle({ title: null, file_path: 'a/b/Metro - Hold Your Wig.flac' })).toBe('Metro - Hold Your Wig');
    expect(localTrackTitle({ title: '  ', file_path: 'C:\\Music\\Track 01.mp3' })).toBe('Track 01');
  });

  it('says Untitled when there is no title and no file name', () => {
    expect(localTrackTitle({ title: null, file_path: '' })).toBe('Untitled');
  });
});

describe('searchLocalTracks — picker search', () => {
  const tracks = [
    local('a', 'Rain', 'Kerri Chandler'),
    local('b', 'Atmosphere', 'Kerri Chandler'),
    local('c', 'Rain Dance', 'Moodymann'),
    local('d', null, null),
  ];
  const ids = (result: LocalTrack[]) => result.map(track => track.id);

  it('returns every file when nothing is typed', () => {
    expect(ids(searchLocalTracks(tracks, ''))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('matches the title, ignoring case', () => {
    expect(ids(searchLocalTracks(tracks, 'RAIN'))).toEqual(['a', 'c']);
  });

  it('matches the artist', () => {
    expect(ids(searchLocalTracks(tracks, 'moody'))).toEqual(['c']);
  });

  it('matches the file name, for files with wrong or empty tags', () => {
    const untagged: LocalTrack = { ...local('e', null, null), file_path: 'Metro - Hold Your Wig.mp3' };
    expect(ids(searchLocalTracks([...tracks, untagged], 'hold wig'))).toEqual(['e']);
  });

  it('needs every typed word, across title and artist', () => {
    expect(ids(searchLocalTracks(tracks, 'rain kerri'))).toEqual(['a']);
  });

  it('leaves out excluded files', () => {
    expect(ids(searchLocalTracks(tracks, 'rain', { excludeIds: ['a'] }))).toEqual(['c']);
  });

  it('lists files by the preferred artist first', () => {
    expect(ids(searchLocalTracks(tracks, '', { preferredArtist: 'Moodymann' }))).toEqual(['c', 'a', 'b', 'd']);
  });

  it('stops at the limit', () => {
    expect(searchLocalTracks(tracks, '', { limit: 2 })).toHaveLength(2);
  });
});

describe('splitByCandidate', () => {
  it('puts rows with a candidate in potentialMatches and keeps the order of each group', () => {
    const { potentialMatches, noCandidate } = splitByCandidate([noMatchItem, coreTitleItem, fuzzyItem]);

    expect(potentialMatches.map(item => item.spotifyTrack.id)).toEqual(['s2', 's3']);
    expect(noCandidate.map(item => item.spotifyTrack.id)).toEqual([noMatchItem.spotifyTrack.id]);
  });
});

const vinylItem: ReviewItem = {
  source: 'vinyl',
  vinylTrack: vinyl(2, 'Bar A Thym'),
  candidate: local('m7', 'Bar A Thyme', 'Kerri Chandler'),
  tier: 3,
  similarity: 90,
  rejectedMp3Ids: [],
};

/** The markup of each body row, keyed by its data-source attribute. */
function rowsBySource(html: string): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const [row, source] of html.matchAll(/<tr[^>]*data-source="([^"]+)"[^>]*>.*?<\/tr>/gs)) rows[source] = row;
  return rows;
}

function renderMixed(pendingKeys: string[] = []) {
  const noop = () => {};
  return rowsBySource(
    renderToStaticMarkup(
      <ReviewQueueTable
        items={[coreTitleItem, vinylItem]}
        localTracks={[]}
        pendingKeys={new Set(pendingKeys)}
        onConfirm={noop}
        onPick={noop}
        onConfirmMissing={noop}
      />
    )
  );
}

describe('ReviewQueueTable — Spotify and vinyl rows together (MAK-223)', () => {
  const rows = renderMixed();

  it('badges each row with its source', () => {
    expect(rows.spotify).toMatch(/data-source="spotify"[^>]*>.*Spotify/s);
    expect(rows.vinyl).toMatch(/data-source="vinyl"[^>]*>.*Vinyl/s);
  });

  it('shows a vinyl row by record artist, position, record title and track title, with the cover', () => {
    expect(rows.vinyl).toContain('Bar A Thym');
    expect(rows.vinyl).toContain('Kerri Chandler');
    expect(rows.vinyl).toContain('A2 · Atmospheric Beats');
    expect(rows.vinyl).toContain('src="https://img/cover.jpg"');
  });

  it('shows no cover on a Spotify row', () => {
    expect(rows.spotify).not.toContain('<img');
  });

  it('offers the same buttons on a vinyl row', () => {
    expect(buttonLabels(rows.vinyl)).toEqual(['Confirm', 'Reject', 'Confirm Missing']);
  });

  it('disables only the row whose track is saving, keyed across sources', () => {
    const pending = renderMixed(['vinyl:rec-1:2']);
    expect(pending.vinyl.match(/<button[^>]*\sdisabled=""/g)).toHaveLength(3);
    expect(pending.spotify).not.toMatch(/<button[^>]*\sdisabled=""/);
  });

  it('shows a placeholder for a record with no cover', () => {
    const noCover: ReviewItem = { ...vinylItem, vinylTrack: vinyl(2, 'Bar A Thym', null) };
    const html = renderToStaticMarkup(
      <ReviewQueueTable items={[noCover]} localTracks={[]} pendingKeys={new Set()} onConfirm={() => {}} onPick={() => {}} onConfirmMissing={() => {}} />
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('bg-muted');
  });
});

/** Songs in both sources (MAK-226): "Bar A Thym" is liked and on the record. */
describe('Also on vinyl / Also on Spotify', () => {
  const likedToo: ReviewItem = {
    source: 'spotify',
    spotifyTrack: spotify('s5', 'Bar A Thym', 'Kerri Chandler'),
    candidate: null,
    tier: null,
    rejectedMp3Ids: [],
  };
  const alsoOn = alsoOnFrom(pairAcrossSources<ReviewItem>([likedToo, vinylItem, coreTitleItem]));

  it('names the other source for each copy, and nothing for a song in one source', () => {
    expect(alsoOn(likedToo)).toBe('vinyl');
    expect(alsoOn(vinylItem)).toBe('spotify');
    expect(alsoOn(coreTitleItem)).toBeNull();
  });

  it('marks both copies in the queue table, and no other row', () => {
    const html = renderToStaticMarkup(
      <ReviewQueueTable
        items={[likedToo, vinylItem, coreTitleItem]}
        localTracks={[]}
        pendingKeys={new Set()}
        onConfirm={() => {}}
        onPick={() => {}}
        onConfirmMissing={() => {}}
        alsoOn={alsoOn}
      />
    );
    expect(html).toMatch(/Bar A Thym<\/span>.*?Spotify.*?Also on vinyl/s);
    expect(html).toMatch(/Bar A Thym<\/span>.*?Vinyl.*?Also on Spotify/s);
    expect(html.match(/data-also-on=/g)).toHaveLength(2);
  });

  it('marks nothing when no marker function is given', () => {
    const html = renderToStaticMarkup(
      <ReviewQueueTable items={[likedToo, vinylItem]} localTracks={[]} pendingKeys={new Set()} onConfirm={() => {}} onPick={() => {}} onConfirmMissing={() => {}} />
    );
    expect(html).not.toContain('data-also-on');
  });

  it('labels the marker and the toast button by the other source', () => {
    expect(alsoOnLabel('vinyl')).toBe('Also on vinyl');
    expect(alsoOnLabel('spotify')).toBe('Also on Spotify');
    expect(applyToCopiesLabel('vinyl', 1)).toBe('Apply to vinyl copy');
    expect(applyToCopiesLabel('vinyl', 2)).toBe('Apply to 2 vinyl copies');
    expect(applyToCopiesLabel('spotify', 1)).toBe('Apply to Spotify copy');
  });
});

describe('AutoConfirmedSummary', () => {
  const matches: QueueAutoConfirmed[] = [
    { source: 'spotify', spotifyTrack: spotify('s1', 'Rain', 'Kerri Chandler'), localTrack: local('m1', 'Rain', 'Kerri Chandler'), trackMatchId: 'tm1' },
    { source: 'vinyl', vinylTrack: vinyl(1, 'Atmosphere'), localTrack: local('m2', 'Atmosphere', 'Kerri Chandler'), trackMatchId: 'tm2' },
  ];

  function render(open: boolean, breakdown: string | null = '1 Spotify · 1 Vinyl') {
    return renderToStaticMarkup(
      <AutoConfirmedSummary
        matches={matches}
        breakdown={breakdown}
        open={open}
        onOpenChange={() => {}}
        limit={100}
        onShowMore={() => {}}
      />
    );
  }

  it('gives the total and the count per source on its line', () => {
    expect(render(false)).toContain('2 exact matches auto-confirmed');
    expect(render(false)).toContain('(1 Spotify · 1 Vinyl)');
  });

  it('leaves the per-source counts off when one source is loaded', () => {
    expect(render(false, null)).not.toContain('Spotify ·');
  });

  it('lists rows from both sources with their badges when open', () => {
    const rows = rowsBySource(render(true));
    expect(rows.spotify).toContain('Rain');
    expect(rows.vinyl).toContain('A1 · Atmospheric Beats');
  });
});

describe('source helpers', () => {
  it('opens All for ?source=both, a missing value and anything unknown', () => {
    expect(parseSourceFilter('both')).toBe('all');
    expect(parseSourceFilter(null)).toBe('all');
    expect(parseSourceFilter('cassette')).toBe('all');
    expect(parseSourceFilter('all')).toBe('all');
  });

  it('opens Spotify and Vinyl from their own values', () => {
    expect(parseSourceFilter('spotify')).toBe('spotify');
    expect(parseSourceFilter('vinyl')).toBe('vinyl');
  });

  it('names a Spotify row by its title and artist, picking by its primary artist', () => {
    const item: ReviewItem = {
      source: 'spotify',
      spotifyTrack: { ...spotify('s9', 'Atmosphere', 'A feat. B'), primary_artist: 'A' },
      candidate: null,
      tier: null,
      rejectedMp3Ids: [],
    };
    expect(queueRowDisplay(item)).toEqual({
      title: 'Atmosphere', artist: 'A feat. B', detail: null, coverImageUrl: null, preferredArtist: 'A',
    });
  });

  it('names a vinyl row by track title and record artist, with position and record title', () => {
    expect(queueRowDisplay(vinylItem)).toEqual({
      title: 'Bar A Thym',
      artist: 'Kerri Chandler',
      detail: 'A2 · Atmospheric Beats',
      coverImageUrl: 'https://img/cover.jpg',
      preferredArtist: 'Kerri Chandler',
    });
  });

  it('leaves an empty position out of a vinyl row', () => {
    const item: ReviewItem = { ...vinylItem, vinylTrack: { ...vinyl(2, 'Bar A Thym'), position: '' } };
    expect(queueRowDisplay(item).detail).toBe('Atmospheric Beats');
  });

  it('keys rows so a Spotify id and a record track never collide', () => {
    expect(queueRowKey(coreTitleItem)).toBe('spotify:s2');
    expect(queueRowKey(vinylItem)).toBe('vinyl:rec-1:2');
  });

  it('counts rows per source', () => {
    expect(countBySource([coreTitleItem, fuzzyItem, vinylItem])).toEqual({ spotify: 2, vinyl: 1 });
    expect(countBySource([])).toEqual({ spotify: 0, vinyl: 0 });
  });

  it('writes the per-source counts only when more than one source is loaded', () => {
    expect(sourceBreakdown({ spotify: 40, vinyl: 17 }, ['spotify', 'vinyl'])).toBe('40 Spotify · 17 Vinyl');
    expect(sourceBreakdown({ spotify: 0, vinyl: 3 }, ['spotify', 'vinyl'])).toBe('0 Spotify · 3 Vinyl');
    expect(sourceBreakdown({ spotify: 40, vinyl: 0 }, ['spotify'])).toBeNull();
  });
});

/**
 * Not wanted (MAK-239) and Choose mixes (MAK-240). 187 Lockdown's "Gunman" 12-inch: four mixes
 * of one song, where the person wants one.
 */
describe('Not wanted and Choose mixes on vinyl rows', () => {
  function gunman(trackIndex: number, title: string, recordId = 'gunman'): VinylFlatTrack {
    return {
      recordId, recordTitle: 'Gunman', recordArtist: '187 Lockdown', coverImageUrl: null,
      super_genre: 'House', position: ['A1', 'A2', 'B1', 'B2'][trackIndex], title, trackIndex,
    };
  }
  const clubMix = local('gg', 'Gunman (Gun Groove Club Mix)', '187 Lockdown');
  const mix = (trackIndex: number, title: string): ReviewItem => ({
    source: 'vinyl', vinylTrack: gunman(trackIndex, title), candidate: clubMix, tier: 2, rejectedMp3Ids: [],
  });
  // Out of tracklist order, with a Spotify row and another record's track mixed in, as a merged queue is.
  const b1 = mix(2, 'Gunman (Natural Born Chillers Remix)');
  const a1 = mix(0, 'Gunman (Original Mix)');
  const b2 = mix(3, 'Gunman (Pointed Radio Edit)');
  const a2 = mix(1, "Gunman (Nu-Birth's Gun Groove Dub)");
  const otherRecord: ReviewItem = { ...vinylItem, vinylTrack: vinyl(2, 'Bar A Thym') };
  const queue = [b1, coreTitleItem, a1, otherRecord, b2, a2];

  it('lists a record\'s tracks still to review in tracklist order, and nothing else', () => {
    expect(recordTracksToReview(queue, 'gunman').map(row => row.vinylTrack.position)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(recordTracksToReview(queue, 'rec-1')).toEqual([otherRecord]);
    expect(recordTracksToReview(queue, 'nope')).toEqual([]);
  });

  it('counts the tracks to review per record, leaving Spotify rows out', () => {
    expect(Object.fromEntries(toReviewCountByRecord(queue))).toEqual({ gunman: 4, 'rec-1': 1 });
  });

  function renderWith(items: ReviewItem[], pendingKeys: string[] = []) {
    const noop = () => {};
    return renderToStaticMarkup(
      <ReviewQueueTable
        items={items}
        localTracks={[]}
        pendingKeys={new Set(pendingKeys)}
        onConfirm={noop}
        onPick={noop}
        onConfirmMissing={noop}
        onNotWanted={noop}
        onChooseMixes={noop}
        toReviewByRecord={toReviewCountByRecord(queue)}
      />
    );
  }

  function rowsOf(html: string): string[] {
    return [...html.matchAll(/<tr[^>]*data-source="[^"]+"[^>]*>.*?<\/tr>/gs)].map(([row]) => row);
  }

  it('offers Not wanted on vinyl rows only, after Confirm Missing', () => {
    const [vinylRow, spotifyRow] = rowsOf(renderWith([a1, coreTitleItem]));
    expect(buttonLabels(vinylRow).slice(-2)).toEqual(['Confirm Missing', 'Not wanted']);
    expect(buttonLabels(spotifyRow)).toEqual(['Confirm', 'Reject', 'Confirm Missing']);
  });

  it('offers Choose mixes on a record with two or more tracks to review, and not on one with one', () => {
    const [gunmanRow, otherRow] = rowsOf(renderWith([a1, otherRecord]));
    expect(buttonLabels(gunmanRow)[0]).toBe('Choose mixes (4 to review on this record)');
    expect(buttonLabels(otherRow)).not.toContainEqual(expect.stringContaining('Choose mixes'));
  });

  it('shows neither button when the page does not pass the handlers', () => {
    const html = renderToStaticMarkup(
      <ReviewQueueTable items={[a1]} localTracks={[]} pendingKeys={new Set()} onConfirm={() => {}} onPick={() => {}} onConfirmMissing={() => {}} />
    );
    expect(html).not.toContain('Not wanted');
    expect(html).not.toContain('Choose mixes');
  });

  it('disables Not wanted and Choose mixes while the row is saving', () => {
    const [row] = rowsOf(renderWith([a1], ['vinyl:gunman:0']));
    expect(row.match(/<button[^>]*\sdisabled=""/g)).toHaveLength(5);
  });

  describe('NotWantedSummary', () => {
    const tracks: QueueNotWanted[] = [
      { source: 'vinyl', vinylTrack: gunman(1, "Gunman (Nu-Birth's Gun Groove Dub)"), trackMatchId: 'nw1', reviewedAt: null },
      { source: 'vinyl', vinylTrack: gunman(2, 'Gunman (Natural Born Chillers Remix)'), trackMatchId: 'nw2', reviewedAt: null },
    ];
    const render = (open: boolean, list = tracks) =>
      renderToStaticMarkup(
        <NotWantedSummary tracks={list} open={open} onOpenChange={() => {}} limit={100} onShowMore={() => {}} onUndo={() => {}} />
      );

    it('shows a count line, closed', () => {
      const html = render(false);
      expect(html).toContain('2 vinyl tracks not wanted');
      expect(html).not.toContain('Natural Born Chillers');
    });

    it('lists each track with Undo when open', () => {
      const html = render(true);
      expect(html).toContain('Natural Born Chillers');
      expect(html.match(/>Undo</g)).toHaveLength(2);
    });

    it('renders nothing when no track is not wanted', () => {
      expect(render(true, [])).toBe('');
    });
  });
});

describe('track length in Review (MAK-242)', () => {
  const longSpotify = { ...spotify('s9', 'Blue Monday (Extended Mix)', 'New Order'), duration_ms: 449_000 };
  const shortFile = { ...local('m9', 'Blue Monday', 'New Order'), duration_seconds: 241 };
  const closeFile = { ...local('m10', 'Blue Monday (Club Mix)', 'New Order'), duration_seconds: 452 };
  const item = (candidate: LocalTrack): ReviewItem => ({
    source: 'spotify', spotifyTrack: longSpotify, candidate, tier: 2, rejectedMp3Ids: [],
  });

  it('reads a row\'s length from Spotify or from the vinyl tracklist', () => {
    expect(queueRowLength(item(shortFile))).toBe(449);
    expect(queueRowLength({ ...coreTitleItem })).toBeNull();
    const vinylRow: ReviewItem = { source: 'vinyl', vinylTrack: { ...vinyl(1, 'Rain'), durationSeconds: 392 }, candidate: null, tier: null, rejectedMp3Ids: [] };
    expect(queueRowLength(vinylRow)).toBe(392);
    expect(queueRowLength({ ...vinylRow, vinylTrack: vinyl(1, 'Rain') })).toBeNull();
  });

  it('warns only when both lengths are known and far apart', () => {
    expect(lengthMismatchWarning(449, 241)).toBe('Track 7:29, file 4:01');
    expect(lengthMismatchWarning(449, 452)).toBeNull();
    expect(lengthMismatchWarning(null, 241)).toBeNull();
    expect(lengthMismatchWarning(449, null)).toBeNull();
  });

  it('shows both lengths and flags a candidate whose length is far off', () => {
    const row = renderRows([item(shortFile)])['2'];
    expect(row).toContain('7:29');
    expect(row).toContain('4:01');
    expect(row).toContain('data-length-mismatch');
    expect(row).toContain('Length differs: Track 7:29, file 4:01');
  });

  it('shows the lengths without a flag when they agree', () => {
    const row = renderRows([item(closeFile)])['2'];
    expect(row).toContain('7:32');
    expect(row).not.toContain('data-length-mismatch');
  });

  it('shows no length and no flag when neither side has one', () => {
    const row = renderRows([coreTitleItem])['2'];
    expect(row).not.toContain('data-length');
  });

  describe('in the auto-confirmed list (MAK-244)', () => {
    /** The Local file cell, the row's last; the Track cell shows the track's own length. */
    function localFileCell(html: string): string {
      const cells = [...html.matchAll(/<td[^>]*>(.*?)<\/td>/gs)];
      return cells[cells.length - 1][1];
    }

    function renderMatch(spotifyTrack: SpotifyTrack, localTrack: LocalTrack): string {
      return localFileCell(renderToStaticMarkup(
        <AutoConfirmedSummary
          matches={[{ source: 'spotify', spotifyTrack, localTrack, trackMatchId: 'tm9' }]}
          breakdown={null}
          open
          onOpenChange={() => {}}
          limit={100}
          onShowMore={() => {}}
        />
      ));
    }

    it('shows the file\'s length after artist and album, without a flag when the lengths agree', () => {
      const html = renderMatch(longSpotify, closeFile);
      expect(html).toContain('New Order · Local Album<span class="tabular-nums" data-length="true"> · 7:32</span>');
      expect(html).not.toContain('data-length-mismatch');
    });

    it('flags a file whose length is far from the track\'s', () => {
      const html = renderMatch(longSpotify, shortFile);
      expect(html).toContain(' · 4:01');
      expect(html).toContain('Length differs: Track 7:29, file 4:01');
    });

    it('flags a vinyl row against the tracklist\'s length', () => {
      const html = renderToStaticMarkup(
        <AutoConfirmedSummary
          matches={[{ source: 'vinyl', vinylTrack: { ...vinyl(1, 'Blue Monday'), durationSeconds: 449 }, localTrack: shortFile, trackMatchId: 'tm10' }]}
          breakdown={null}
          open
          onOpenChange={() => {}}
          limit={100}
          onShowMore={() => {}}
        />
      );
      expect(html).toContain('Length differs: Track 7:29, file 4:01');
    });

    it('looks as before when the file has no length', () => {
      const html = renderMatch(longSpotify, local('m11', 'Blue Monday', 'New Order'));
      expect(html).toContain('New Order · Local Album</div>');
      expect(html).not.toContain('data-length');
    });
  });
});
