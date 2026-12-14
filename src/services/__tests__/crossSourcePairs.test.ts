import { describe, it, expect, vi } from 'vitest';
import {
  applyDecisionToCopies,
  canApplyDecision,
  foldCrossSourceCopies,
  otherSource,
  pairAcrossSources,
  saveDecision,
  songKey,
  type QueueDecisionWrites,
} from '../crossSourcePairs';
import {
  queueTrackKey,
  queueTrackRef,
  type QueueDecisionRef,
  type QueueReviewItem,
  type QueueRow,
  type QueueTrackRef,
} from '../reviewQueue.service';
import type { LocalTrack } from '../trackMatchingEngine';

/** Songs in both Spotify and vinyl (MAK-226, docs/plans/vinyl-review-matches.md decision 5). */

function local(id: string, title = 'File', artist = 'Artist'): LocalTrack {
  return { id, title, artist, primary_artist: artist, album: null, genre: null, file_path: `/music/${id}.mp3` };
}

function spotifyRow(
  id: string,
  title: string,
  artist: string,
  extra: Partial<Pick<QueueReviewItem, 'candidate' | 'tier' | 'similarity' | 'rejectedMp3Ids'>> & {
    primary_artist?: string | null;
  } = {}
): Extract<QueueReviewItem, { source: 'spotify' }> {
  const { primary_artist = artist, ...review } = extra;
  return {
    source: 'spotify',
    spotifyTrack: {
      id, spotify_id: `sp-${id}`, title, artist, primary_artist, album: 'Album', genre: 'deep house',
      super_genre: 'House', super_genre_manual_override: false,
    },
    candidate: null,
    tier: null,
    rejectedMp3Ids: [],
    ...review,
  };
}

function vinylRow(
  trackIndex: number,
  title: string,
  recordArtist: string,
  extra: Partial<Pick<QueueReviewItem, 'candidate' | 'tier' | 'similarity' | 'rejectedMp3Ids'>> & { recordId?: string } = {}
): Extract<QueueReviewItem, { source: 'vinyl' }> {
  const { recordId = 'rec-1', ...review } = extra;
  return {
    source: 'vinyl',
    vinylTrack: {
      recordId, recordTitle: 'Record', recordArtist, coverImageUrl: null, super_genre: 'House',
      position: `A${trackIndex + 1}`, title, trackIndex,
    },
    candidate: null,
    tier: null,
    rejectedMp3Ids: [],
    ...review,
  };
}

const key = (row: QueueRow) => queueTrackKey(queueTrackRef(row));
const keys = (rows: QueueRow[] | undefined) => (rows ?? []).map(key);

describe('songKey', () => {
  it('is the same for a like and a record track with the same artist and full title', () => {
    expect(songKey(spotifyRow('s1', 'Plastic Dreams (Original 12" Mix)', 'Jaydee'))).toBe(
      songKey(vinylRow(0, 'Plastic Dreams (Original 12" Mix)', 'Jaydee'))
    );
  });

  it('ignores case, accents and punctuation, as the engine does', () => {
    expect(songKey(spotifyRow('s1', 'Café Del Mar!', 'Energy 52'))).toBe(songKey(vinylRow(0, 'cafe del mar', 'ENERGY 52')));
  });

  it('keeps the mix text, so a different version is a different song', () => {
    expect(songKey(spotifyRow('s1', 'Plastic Dreams', 'Jaydee'))).not.toBe(
      songKey(vinylRow(0, 'Plastic Dreams (Original 12" Mix)', 'Jaydee'))
    );
  });

  it('uses a like\'s primary artist, so a "feat." credit still pairs with the record artist', () => {
    const like = spotifyRow('s1', 'Rain', 'Kerri Chandler feat. Jerome Sydenham', { primary_artist: 'Kerri Chandler' });
    expect(songKey(like)).toBe(songKey(vinylRow(0, 'Rain', 'Kerri Chandler')));
  });

  it('drops a "feat." credit from the artist when a like has no primary artist', () => {
    const like = spotifyRow('s1', 'Rain', 'Kerri Chandler feat. Jerome Sydenham', { primary_artist: null });
    expect(songKey(like)).toBe(songKey(vinylRow(0, 'Rain', 'Kerri Chandler')));
  });

  it('drops a leading "The" from the artist', () => {
    expect(songKey(spotifyRow('s1', 'She\'s Gone', 'The Black Madonna'))).toBe(
      songKey(vinylRow(0, 'She\'s Gone', 'Black Madonna'))
    );
  });

  it('is null when the title or the artist is blank, so blank rows never pair', () => {
    expect(songKey(vinylRow(0, '', 'Jaydee'))).toBeNull();
    expect(songKey(vinylRow(0, 'Untitled', ''))).toBeNull();
    expect(songKey(vinylRow(0, '!!!', 'Jaydee'))).toBeNull();
  });
});

describe('otherSource', () => {
  it('names the other source', () => {
    expect(otherSource('spotify')).toBe('vinyl');
    expect(otherSource('vinyl')).toBe('spotify');
  });
});

describe('pairAcrossSources', () => {
  const like = spotifyRow('s1', 'Plastic Dreams', 'Jaydee');
  const sameOnVinyl = vinylRow(0, 'Plastic Dreams', 'Jaydee');
  const remixOnVinyl = vinylRow(1, 'Plastic Dreams (Original 12" Mix)', 'Jaydee');
  const likeOnly = spotifyRow('s2', 'Strings of Life', 'Rhythim Is Rhythim');

  it('pairs each copy with the other source\'s copies, both ways', () => {
    const pairs = pairAcrossSources<QueueRow>([like, sameOnVinyl, remixOnVinyl, likeOnly]);
    expect(keys(pairs.get(key(like)))).toEqual([key(sameOnVinyl)]);
    expect(keys(pairs.get(key(sameOnVinyl)))).toEqual([key(like)]);
  });

  it('leaves out a different version and a song in one source only', () => {
    const pairs = pairAcrossSources<QueueRow>([like, sameOnVinyl, remixOnVinyl, likeOnly]);
    expect(pairs.has(key(remixOnVinyl))).toBe(false);
    expect(pairs.has(key(likeOnly))).toBe(false);
    expect(pairs.size).toBe(2);
  });

  it('does not pair two copies from the same source', () => {
    const pairs = pairAcrossSources<QueueRow>([
      vinylRow(0, 'Rain', 'Kerri Chandler', { recordId: 'rec-1' }),
      vinylRow(0, 'Rain', 'Kerri Chandler', { recordId: 'rec-2' }),
    ]);
    expect(pairs.size).toBe(0);
  });

  it('lists every copy in the other source when a song is on two records', () => {
    const first = vinylRow(0, 'Rain', 'Kerri Chandler', { recordId: 'rec-1' });
    const second = vinylRow(3, 'Rain', 'Kerri Chandler', { recordId: 'rec-2' });
    const rain = spotifyRow('s1', 'Rain', 'Kerri Chandler');
    const pairs = pairAcrossSources<QueueRow>([rain, first, second]);
    expect(keys(pairs.get(key(rain)))).toEqual([key(first), key(second)]);
    expect(keys(pairs.get(key(second)))).toEqual([key(rain)]);
  });

  it('pairs rows whatever part of the queue they are in', () => {
    const missingOnVinyl: QueueRow = {
      source: 'vinyl',
      vinylTrack: sameOnVinyl.vinylTrack,
      trackMatchId: 'vm-1',
      failureCategory: null,
      notes: null,
      reviewedAt: null,
    };
    expect(keys(pairAcrossSources<QueueRow>([like, missingOnVinyl]).get(key(like)))).toEqual([key(missingOnVinyl)]);
  });
});

describe('foldCrossSourceCopies', () => {
  it('folds a record track into the like of the same song, in the like\'s place', () => {
    const vinyl = vinylRow(0, 'Rain', 'Kerri Chandler');
    const other = vinylRow(1, 'Atmosphere', 'Kerri Chandler');
    const like = spotifyRow('s1', 'Rain', 'Kerri Chandler');
    expect(foldCrossSourceCopies<QueueRow>([vinyl, other, like]).map(f => [key(f.track), f.sources])).toEqual([
      [key(other), ['vinyl']],
      [key(like), ['spotify', 'vinyl']],
    ]);
  });

  it('folds copies one to one, so a second record copy stays its own entry', () => {
    const like = spotifyRow('s1', 'Rain', 'Kerri Chandler');
    const first = vinylRow(0, 'Rain', 'Kerri Chandler', { recordId: 'rec-1' });
    const second = vinylRow(0, 'Rain', 'Kerri Chandler', { recordId: 'rec-2' });
    expect(foldCrossSourceCopies<QueueRow>([like, first, second]).map(f => [key(f.track), f.sources])).toEqual([
      [key(like), ['spotify', 'vinyl']],
      [key(second), ['vinyl']],
    ]);
  });

  it('keeps a different version and two likes of one song as separate entries', () => {
    const rows: QueueRow[] = [
      spotifyRow('s1', 'Plastic Dreams', 'Jaydee'),
      vinylRow(0, 'Plastic Dreams (Original 12" Mix)', 'Jaydee'),
      spotifyRow('s2', 'Rain', 'Kerri Chandler'),
      spotifyRow('s3', 'Rain', 'Kerri Chandler'),
    ];
    expect(foldCrossSourceCopies(rows).map(f => f.sources)).toEqual([['spotify'], ['vinyl'], ['spotify'], ['spotify']]);
  });
});

/**
 * An in-memory stand-in for both decision tables. Each write adds a row named by its table, so a
 * test can check that a decision landed in each source's own table, and that Undo empties both.
 */
function fakeTables() {
  const rows = new Map<string, { source: string; track: string; kind: string; mp3Id: string | null }>();
  let next = 0;
  const write =
    (kind: string) =>
    async ({ track, mp3Id = null }: { track: QueueTrackRef; mp3Id?: string | null }) => {
      const id = `${track.source}-${++next}`;
      rows.set(id, { source: track.source, track: queueTrackKey(track), kind, mp3Id });
      return id;
    };
  const writes = {
    confirmMatch: vi.fn(write('confirm')),
    rejectCandidate: vi.fn(write('reject')),
    confirmTrueMissing: vi.fn(write('missing')),
  } satisfies QueueDecisionWrites;
  const undo = async ({ source, trackMatchId }: QueueDecisionRef) => {
    expect(rows.get(trackMatchId)?.source).toBe(source);
    rows.delete(trackMatchId);
  };
  return { rows, writes, undo };
}

describe('saveDecision', () => {
  const file = local('l-1');
  const other = local('l-2');

  it('confirms the row\'s candidate with the tier that suggested it, and the fuzzy similarity', async () => {
    const { writes } = fakeTables();
    const row = vinylRow(0, 'Rain', 'Kerri Chandler', { candidate: file, tier: 3, similarity: 91 });
    const refs = await saveDecision(row, { kind: 'file', file }, writes);
    expect(writes.confirmMatch).toHaveBeenCalledWith({
      track: queueTrackRef(row),
      mp3Id: 'l-1',
      options: { method: 'tier3_fuzzy', confidence: 91, source: 'human' },
    });
    expect(writes.rejectCandidate).not.toHaveBeenCalled();
    expect(refs).toEqual([{ source: 'vinyl', trackMatchId: 'vinyl-1' }]);
  });

  it('records no confidence for a core-title candidate', async () => {
    const { writes } = fakeTables();
    await saveDecision(spotifyRow('s1', 'Rain', 'K', { candidate: file, tier: 2 }), { kind: 'file', file }, writes);
    expect(writes.confirmMatch.mock.calls[0][0].options).toEqual({ method: 'tier2_core', confidence: null, source: 'human' });
  });

  it('rejects a different candidate first, then confirms the file as a manual pick; Undo deletes the confirm first', async () => {
    const { writes, rows } = fakeTables();
    const row = spotifyRow('s1', 'Rain', 'K', { candidate: other, tier: 2 });
    const refs = await saveDecision(row, { kind: 'file', file }, writes);
    expect(writes.rejectCandidate).toHaveBeenCalledWith({
      track: queueTrackRef(row),
      mp3Id: 'l-2',
      options: { method: 'tier2_core' },
    });
    expect(writes.confirmMatch.mock.calls[0][0]).toMatchObject({ mp3Id: 'l-1', options: { method: 'manual', source: 'human' } });
    expect(refs.map(ref => rows.get(ref.trackMatchId)?.kind)).toEqual(['confirm', 'reject']);
  });

  it('confirms a pick with no reject when the row has no candidate', async () => {
    const { writes } = fakeTables();
    const refs = await saveDecision(vinylRow(0, 'Rain', 'K'), { kind: 'file', file }, writes);
    expect(writes.rejectCandidate).not.toHaveBeenCalled();
    expect(refs).toHaveLength(1);
  });

  it('confirms a track missing', async () => {
    const { writes } = fakeTables();
    const row = vinylRow(0, 'Rain', 'K');
    expect(await saveDecision(row, { kind: 'missing' }, writes)).toEqual([{ source: 'vinyl', trackMatchId: 'vinyl-1' }]);
    expect(writes.confirmTrueMissing).toHaveBeenCalledWith({ track: queueTrackRef(row) });
  });
});

describe('canApplyDecision', () => {
  it('skips a copy that already rejected the file; missing applies to any copy', () => {
    const row = vinylRow(0, 'Rain', 'K', { rejectedMp3Ids: ['l-1'] });
    expect(canApplyDecision(row, { kind: 'file', file: local('l-1') })).toBe(false);
    expect(canApplyDecision(row, { kind: 'file', file: local('l-2') })).toBe(true);
    expect(canApplyDecision(row, { kind: 'missing' })).toBe(true);
  });
});

describe('applying a decision to both copies, then undoing it', () => {
  const like = spotifyRow('s1', 'Rain', 'Kerri Chandler', { candidate: local('l-1'), tier: 2 });
  const onVinyl = vinylRow(0, 'Rain', 'Kerri Chandler');

  it('confirms the same file for the vinyl copy, and one Undo deletes the rows in both tables', async () => {
    const { writes, rows, undo } = fakeTables();
    const decision = { kind: 'file', file: local('l-1') } as const;

    const saved = await saveDecision(like, decision, writes);
    const all = await applyDecisionToCopies([onVinyl], decision, saved, writes);

    expect([...rows.values()]).toEqual([
      { source: 'spotify', track: key(like), kind: 'confirm', mp3Id: 'l-1' },
      { source: 'vinyl', track: key(onVinyl), kind: 'confirm', mp3Id: 'l-1' },
    ]);
    // The vinyl copy had no candidate, so its row is a manual pick.
    expect(writes.confirmMatch.mock.calls[1][0].options.method).toBe('manual');
    expect(all.map(ref => ref.source)).toEqual(['vinyl', 'spotify']);

    for (const ref of all) await undo(ref);
    expect(rows.size).toBe(0);
  });

  it('confirms the vinyl copy missing too, and Undo brings both back', async () => {
    const { writes, rows, undo } = fakeTables();
    const saved = await saveDecision(onVinyl, { kind: 'missing' }, writes);
    const all = await applyDecisionToCopies([like], { kind: 'missing' }, saved, writes);

    expect([...rows.values()].map(row => [row.source, row.kind])).toEqual([
      ['vinyl', 'missing'],
      ['spotify', 'missing'],
    ]);
    for (const ref of all) await undo(ref);
    expect(rows.size).toBe(0);
  });

  it('skips a copy that rejected the file, and still returns the first copy\'s rows for Undo', async () => {
    const { writes, rows } = fakeTables();
    const decision = { kind: 'file', file: local('l-1') } as const;
    const saved = await saveDecision(like, decision, writes);
    const rejecting = vinylRow(0, 'Rain', 'Kerri Chandler', { rejectedMp3Ids: ['l-1'] });

    expect(await applyDecisionToCopies([rejecting], decision, saved, writes)).toEqual(saved);
    expect(rows.size).toBe(1);
  });
});
