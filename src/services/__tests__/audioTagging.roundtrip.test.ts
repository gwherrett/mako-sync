/**
 * Runs the scanner against a real tagged MP3 and the real music-metadata parser (no mocks).
 * The other tests mock `parseBlob`, so they cannot notice when the shape of what the parser
 * returns changes between versions; this one can.
 */
import { describe, it, expect } from 'vitest';
import { parseBlob } from 'music-metadata';
import { extractMetadata } from '../metadataExtractor';
import { splitLegacyId3Genres } from '@/utils/audioTags';
import {
  comment,
  frame,
  object,
  picture,
  PNG,
  popularimeter,
  silentMp3Frames,
  tag,
  text,
  uniqueFileId,
  userText,
} from './fixtures/id3';

/** An ID3v2.3 MP3 tagged the way DJ and library tools do, and analysed by Serato. */
const taggedMp3 = (): File => {
  const frames = [
    frame(3, 'TIT2', text('Real Title')),
    frame(3, 'TPE1', text('Real Artist')),
    frame(3, 'TALB', text('Real Album')),
    frame(3, 'TYER', text('2021')),
    frame(3, 'TRCK', text('3/12')),
    frame(3, 'TCON', text('Hip Hop/Rap')), // one frame holding two genres, as ID3v2.3 taggers write them
    frame(3, 'TBPM', text('124')),
    frame(3, 'TKEY', text('Am')),
    frame(3, 'TIT1', text('Old Grouping')),
    frame(3, 'COMM', comment('', 'plain comment')),
    frame(3, 'COMM', comment('Songs-DB_Custom1', 'House')),
    frame(3, 'COMM', comment('iTunNORM', ' 00000721 00000834')),
    frame(3, 'TXXX', userText('SERATO_PLAYCOUNT', '12')),
    frame(3, 'GEOB', object('Serato Markers2', [0x01, 0x01, 0x41, 0x51, 0x3d])),
    frame(3, 'POPM', popularimeter('traktor@native-instruments.de', 196, 7)),
    frame(3, 'UFID', uniqueFileId('http://musicbrainz.org', 'b1a9c0e9')),
    frame(3, 'APIC', picture(3, PNG, 'front')),
    frame(3, 'APIC', picture(3, PNG, 'back')),
  ];
  return new File([tag(3, frames, { padding: 256 }), silentMp3Frames()], 'track.mp3', { type: 'audio/mpeg' });
};

describe('scanner against the real music-metadata parser', () => {
  it('scans the fields stored for each local file', async () => {
    const result = await extractMetadata(taggedMp3());

    expect(result).toMatchObject({
      title: 'Real Title',
      artist: 'Real Artist',
      album: 'Real Album',
      year: 2021,
      genre: 'Hip Hop', // first part of the slash-joined genre
      bpm: 124,
      key: 'Am',
      super_genre: 'Old Grouping',
      sample_rate: 44100,
      audio_format: 'mp3',
    });
    expect(result.bitrate).toBe(128);
    expect(result.duration_seconds).toBeGreaterThan(0);
  });

  it('splits a slash-joined ID3v2.3 genre into its parts', async () => {
    const { common, format } = await parseBlob(taggedMp3());

    expect(splitLegacyId3Genres(common.genre, format.tagTypes)).toEqual(['Hip Hop', 'Rap']);
  });
});
