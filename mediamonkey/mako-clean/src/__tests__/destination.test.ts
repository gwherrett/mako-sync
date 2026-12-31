import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { holdConflicts, isInside, planDestination, safeName } from '../core/destination';
import { buildPreviewPayload, planTrack } from '../core/runner';
import { RULES } from '../core/rules';
import { DEFAULT_FOLDERS, moveFolders } from '../core/settings';
import type { RuleContext, TrackFields, TrackPlan, TrackSource } from '../core/types';

const folders = { downloads: 'C:\\DL', supercrates: 'C:\\SC\\0_READY', supercollection: 'C:\\COL\\0_READY' };
const ctx: RuleContext = {
  genreMap: new Map([
    ['acid jazz', 'Jazz'],
    ['deep house', 'House'],
    ['disco', 'Disco'],
    ['hip hop', 'Hip Hop'],
    ['jazz', 'Jazz'],
    ['rock', 'Rock'],
  ]),
  genreSeparator: '; ',
  folders,
};

function plan(genre: string, source: Partial<TrackSource> = {}, fields: Partial<TrackFields> = {}, at = folders) {
  return planDestination(
    { path: 'C:\\DL\\Album (2001)\\01 song.flac', artist: 'Artist', title: 'Title', album: 'Album', trackNumber: '5', ...source },
    { genre, grouping: '', albumArtist: '', ...fields },
    ctx,
    at
  );
}
const stay = (reason: unknown) => ({ kind: 'stay', reason });

describe('planDestination', () => {
  it('sends a single Supercrates genre to SuperGenre\\Genre\\Artist - Title', () => {
    expect(plan('Deep House')).toEqual({
      kind: 'move', target: 'Supercrates', to: 'C:\\SC\\0_READY\\House\\Deep House\\Artist - Title.flac',
    });
  });

  it('counts Hip Hop as Supercrates', () => {
    expect(plan('Hip Hop')).toMatchObject({ target: 'Supercrates' });
  });

  it.each(['Deep House; Rock', 'Deep House/Rock', 'Deep House, Rock', 'Deep House: Rock'])('files by the first genre: %s', (genre) => {
    expect(plan(genre)).toMatchObject({ to: 'C:\\SC\\0_READY\\House\\Deep House\\Artist - Title.flac' });
  });

  it.each([['Deep-House', 'House\\Deep House'], ['HipHop', 'Hip Hop\\Hip Hop']])("names a spelling variant's folder from the map: %s", (genre, folder) => {
    expect(plan(genre)).toMatchObject({ to: `C:\\SC\\0_READY\\${folder}\\Artist - Title.flac` });
  });

  it.each(['Jazz', 'Jazz; Rock', 'Rock; Disco', 'Acid  Jazz'])('sends other SuperGenres to Supercollection: %s', (genre) => {
    expect(plan(genre)).toEqual({
      kind: 'move', target: 'Supercollection', to: 'C:\\COL\\0_READY\\1_Artists\\Artist\\Album\\5 Title.flac',
    });
  });

  it.each(['', 'Zydeco', 'Zydeco; Jazz', 'Progressive Deep House'])('keeps a blank, unmapped or uncertain genre, leaving the reason to the rule: "%s"', (genre) => {
    expect(plan(genre)).toEqual({ kind: 'stay' });
  });

  it.each(['C:\\SC\\House\\a.mp3', 'C:\\DL2\\a.mp3', ''])('gives no destination outside downloads: "%s"', (at) => {
    expect(plan('Deep House', { path: at })).toBeUndefined();
  });

  it('prefers Album Artist, and uses the first of several', () => {
    expect(plan('Jazz', {}, { albumArtist: 'Main; Guest' })).toMatchObject({ to: expect.stringContaining('\\1_Artists\\Main\\Album\\') });
  });

  it.each(['Various Artists', 'various', 'VA'])('files "%s" under 2_COMPILATIONS, by album', (albumArtist) => {
    expect(plan('Rock', {}, { albumArtist })).toMatchObject({ to: 'C:\\COL\\0_READY\\2_COMPILATIONS\\Album\\Artist - Title.flac' });
  });

  it('uses Unknown for a blank artist or album in Supercollection', () => {
    expect(plan('Jazz', { artist: '', album: '' })).toMatchObject({ to: 'C:\\COL\\0_READY\\1_Artists\\Unknown\\Unknown\\5 Title.flac' });
  });

  it('matches how 1_Artists is laid out today', () => {
    expect(plan('Rock', { path: 'C:\\DL\\x.mp3', artist: 'Bruce Springsteen', album: 'The River', title: 'Stolen Car', trackNumber: '05/11' }))
      .toMatchObject({ to: 'C:\\COL\\0_READY\\1_Artists\\Bruce Springsteen\\The River\\5 Stolen Car.mp3' });
  });

  it.each([{ trackNumber: '' }, { trackNumber: '0' }, { title: '' }])('keeps the file name when it has no %o', (missing) => {
    expect(plan('Jazz', missing)).toMatchObject({ to: 'C:\\COL\\0_READY\\1_Artists\\Artist\\Album\\01 song.flac' });
  });

  it('keeps a Supercrates track with no artist or title', () => {
    expect(plan('Disco', { title: ' ' })).toEqual(stay(expect.stringContaining('No artist or title')));
  });

  it('joins several artists with commas and cleans the file name', () => {
    expect(plan('Disco', { artist: 'AC/DC; B', title: 'What? "Now": 1.' })).toMatchObject({
      to: "C:\\SC\\0_READY\\Disco\\Disco\\AC-DC, B - What 'Now'- 1.flac",
    });
  });

  it('keeps a track when the path would be too long or the ready folder is blank', () => {
    expect(plan('Disco', { title: 'x'.repeat(260) })).toEqual(stay(expect.stringContaining('too long')));
    expect(plan('Disco', {}, {}, { ...folders, supercrates: '' })).toEqual(stay('No Supercrates ready folder is set'));
  });
});

describe('paths', () => {
  it('compares folders ignoring case, slash direction and a trailing slash', () => {
    expect(isInside('c:/dl/x/a.mp3', 'C:\\DL\\')).toBe(true);
    expect(isInside('C:\\DL', 'C:\\DL')).toBe(false);
    expect(isInside('C:\\DL\\a.mp3', '')).toBe(false);
  });

  it.each([['Name...', 'Name'], ['..', ''], ['CON', '_CON'], ['nul.x', '_nul.x'], ['Console', 'Console'], ['a\tb  c', 'ab c']])(
    'makes "%s" safe', (from, to) => expect(safeName(from)).toBe(to)
  );
});

describe('holdConflicts', () => {
  const move = (id: string, to: string): TrackPlan => ({
    id, label: id, file: `${id}.mp3`, changes: [], skipReasons: [], destination: { kind: 'move', target: 'Supercrates', to },
  });

  it('keeps a track whose destination exists, ignoring case', () => {
    const [a, b] = holdConflicts([move('a', 'C:\\X\\A.mp3'), move('b', 'C:\\X\\B.mp3')], ['c:\\x\\a.MP3']);
    expect(a.destination).toEqual(stay('Already exists: C:\\X\\A.mp3'));
    expect(b.destination?.kind).toBe('move');
  });

  it('keeps both tracks that share a destination', () => {
    const held = holdConflicts([move('a', 'C:\\X\\A.mp3'), move('b', 'C:\\x\\a.mp3'), move('c', 'C:\\X\\C.mp3')], []);
    expect(held.map((p) => p.destination?.kind)).toEqual(['stay', 'stay', 'move']);
  });
});

describe('preview', () => {
  const input = (id: string, genre: string, at = `C:\\DL\\${id}.mp3`) => ({
    id, label: id, file: `${id}.mp3`, fields: { genre, grouping: '', albumArtist: '' },
    source: { path: at, artist: 'A', title: id, album: '', trackNumber: '' },
  });

  it('lists moves, and gives each staying track one reason', () => {
    const plans = [input('go', 'Disco'), input('unsure', 'Nu Disco'), input('none', ''), input('lib', 'Disco', 'C:\\SC\\x.mp3')]
      .map((t) => planTrack(t, RULES, ctx));
    const payload = buildPreviewPayload(plans, '');
    expect(payload.moves.map((m) => m.track)).toEqual(['go']);
    expect(payload.notes.map((n) => [n.track, n.reason])).toEqual([
      ['unsure', expect.stringContaining('closest: "disco"')],
      ['none', 'No genre, so no SuperGenre'],
    ]);
    expect(payload.rows.map((r) => r.track)).toEqual(['go', 'lib']);
  });
});

describe('settings', () => {
  it('fills in folders never saved, and keeps one saved blank', () => {
    expect(moveFolders({ mapPath: 'x' })).toEqual(DEFAULT_FOLDERS);
    expect(moveFolders({ supercratesReady: '' }).supercrates).toBe('');
    expect(moveFolders({ downloadsFolder: '"D:\\in"' }).downloads).toBe('D:\\in');
  });

  it('has the same defaults as config.js', () => {
    const config = readFileSync(path.resolve(import.meta.dirname, '../../config.js'), 'utf8');
    for (const folder of Object.values(DEFAULT_FOLDERS)) {
      expect(config).toContain(`'${folder.replace(/\\/g, '\\\\')}'`);
    }
  });
});
