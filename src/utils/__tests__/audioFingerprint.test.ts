import { describe, it, expect } from 'vitest';
import { findAudioRanges, fingerprintBytes, fingerprintFile } from '../audioFingerprint';
import { writeId3GroupingTag } from '@/services/id3TagWriter';
import { writeFlacGroupingTag } from '@/services/flacTagWriter';
import { concatBytes, frame, id3v1, silentMp3Frames, tag, text } from '@/services/__tests__/fixtures/id3';

const latin1 = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

/** Audio bytes that differ from silentMp3Frames, for "different audio" cases. */
const otherMp3Frames = (): Uint8Array => {
  const frames = silentMp3Frames();
  frames[100] = 0x42;
  return frames;
};

const mp3 = (tagFrames: Uint8Array[], audio = silentMp3Frames(), padding = 64): Uint8Array =>
  concatBytes(tag(3, tagFrames, { padding }), audio);

const genre = (value: string) => frame(3, 'TCON', text(value));
const grouping = (value: string) => frame(3, 'TIT1', text(value));

/** An APEv2 tag with a header and footer around `items` bytes of items. */
const apeTag = (items: number): Uint8Array => {
  const headerOrFooter = (isHeader: boolean): Uint8Array => {
    const bytes = new Uint8Array(32);
    bytes.set(latin1('APETAGEX'));
    const view = new DataView(bytes.buffer);
    view.setUint32(8, 2000, true); // version
    view.setUint32(12, items + 32, true); // tag size: items + footer
    view.setUint32(16, 1, true); // item count
    view.setUint32(20, 0x80000000 | (isHeader ? 0x20000000 : 0), true); // has header
    return bytes;
  };
  return concatBytes(headerOrFooter(true), new Uint8Array(items).fill(0x61), headerOrFooter(false));
};

// FLAC ------------------------------------------------------------------------

const flacBlock = (isLast: boolean, type: number, data: Uint8Array): Uint8Array =>
  concatBytes([(isLast ? 0x80 : 0) | type, (data.length >> 16) & 0xff, (data.length >> 8) & 0xff, data.length & 0xff], data);

const streaminfo = (): Uint8Array => {
  const data = new Uint8Array(34);
  data.set([0x10, 0x00, 0x10, 0x00]); // min/max block size 4096
  data.set([0x0a, 0xc4, 0x42, 0xf0], 10); // 44.1 kHz, 2 channels, 16 bit
  return data;
};

const vorbisComment = (comments: string[]): Uint8Array => {
  const vendor = latin1('test');
  const parts: number[] = [];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff];
  parts.push(...u32(vendor.length), ...vendor, ...u32(comments.length));
  for (const comment of comments) parts.push(...u32(comment.length), ...latin1(comment));
  return Uint8Array.from(parts);
};

const FLAC_AUDIO = Uint8Array.from({ length: 2048 }, (_, i) => (i * 7) & 0xff);

const flac = (comments: string[], audio = FLAC_AUDIO, padding = 0): Uint8Array => {
  const blocks = [flacBlock(false, 0, streaminfo())];
  if (padding > 0) {
    blocks.push(flacBlock(false, 4, vorbisComment(comments)));
    blocks.push(flacBlock(true, 1, new Uint8Array(padding)));
  } else {
    blocks.push(flacBlock(true, 4, vorbisComment(comments)));
  }
  return concatBytes(latin1('fLaC'), ...blocks, audio);
};

// MP4 -------------------------------------------------------------------------

const box = (type: string, payload: ArrayLike<number>): Uint8Array => {
  const size = 8 + payload.length;
  return concatBytes([(size >>> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff], latin1(type), payload);
};

const M4A_AUDIO = Uint8Array.from({ length: 1500 }, (_, i) => (i * 13) & 0xff);
const ftyp = () => box('ftyp', latin1('M4A \0\0\0\0M4A isom'));
const moov = (title: string) => box('moov', box('udta', box('meta', latin1(title))));

// -----------------------------------------------------------------------------

describe('findAudioRanges', () => {
  it('MP3: starts after the ID3v2 tag', () => {
    const audio = silentMp3Frames();
    const bytes = mp3([genre('House')], audio);
    const result = findAudioRanges(bytes);
    expect(result?.container).toBe('mp3');
    expect(result?.ranges).toEqual([[bytes.length - audio.length, bytes.length]]);
  });

  it('MP3: ends before a trailing ID3v1 tag', () => {
    const audio = silentMp3Frames();
    const bytes = concatBytes(mp3([genre('House')], audio), id3v1('Title'));
    const [[start, end]] = findAudioRanges(bytes)!.ranges;
    expect(end - start).toBe(audio.length);
  });

  it('MP3: ends before a trailing APE tag and ID3v1 tag', () => {
    const audio = silentMp3Frames();
    const bytes = concatBytes(mp3([genre('House')], audio), apeTag(40), id3v1('Title'));
    const [[start, end]] = findAudioRanges(bytes)!.ranges;
    expect(end - start).toBe(audio.length);
  });

  it('MP3: skips a second ID3v2 tag and zero padding left outside the tag', () => {
    const audio = silentMp3Frames();
    const bytes = concatBytes(tag(3, [genre('A')]), tag(4, [genre('B')]), new Uint8Array(20), audio);
    const [[start, end]] = findAudioRanges(bytes)!.ranges;
    expect(end - start).toBe(audio.length);
  });

  it('MP3: reads a file with no tags from the first frame', () => {
    const audio = silentMp3Frames();
    expect(findAudioRanges(audio)?.ranges).toEqual([[0, audio.length]]);
  });

  it('FLAC: starts after the last metadata block', () => {
    const bytes = flac(['GENRE=House'], FLAC_AUDIO, 100);
    const result = findAudioRanges(bytes);
    expect(result?.container).toBe('flac');
    expect(result?.ranges).toEqual([[bytes.length - FLAC_AUDIO.length, bytes.length]]);
  });

  it('FLAC: skips an ID3v2 tag before the fLaC marker', () => {
    const bytes = concatBytes(tag(3, [genre('House')]), flac(['GENRE=House']));
    expect(findAudioRanges(bytes)?.container).toBe('flac');
    const [[start, end]] = findAudioRanges(bytes)!.ranges;
    expect(end - start).toBe(FLAC_AUDIO.length);
  });

  it('FLAC: returns null when a metadata block runs past the end of the file', () => {
    const bytes = flac(['GENRE=House']).subarray(0, 30);
    expect(findAudioRanges(bytes)).toBeNull();
  });

  it('M4A: covers the mdat box contents', () => {
    const bytes = concatBytes(ftyp(), moov('Title'), box('mdat', M4A_AUDIO));
    const result = findAudioRanges(bytes);
    expect(result?.container).toBe('mp4');
    expect(result?.ranges).toEqual([[bytes.length - M4A_AUDIO.length, bytes.length]]);
  });

  it('M4A: reads a 64-bit mdat size and an mdat that runs to the end of the file', () => {
    const size = 16 + M4A_AUDIO.length;
    const largeMdat = concatBytes([0, 0, 0, 1], latin1('mdat'), [0, 0, 0, 0], [(size >>> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff], M4A_AUDIO);
    const [[largeStart, largeEnd]] = findAudioRanges(concatBytes(ftyp(), largeMdat))!.ranges;
    expect(largeEnd - largeStart).toBe(M4A_AUDIO.length);

    const toEnd = concatBytes(ftyp(), [0, 0, 0, 0], latin1('mdat'), M4A_AUDIO);
    const [[start, end]] = findAudioRanges(toEnd)!.ranges;
    expect(end - start).toBe(M4A_AUDIO.length);
  });

  it('M4A: returns null without an mdat box', () => {
    expect(findAudioRanges(concatBytes(ftyp(), moov('Title')))).toBeNull();
  });

  it('returns null for bytes it does not recognise', () => {
    expect(findAudioRanges(Uint8Array.from(latin1('not audio at all')))).toBeNull();
  });
});

describe('fingerprintBytes', () => {
  it('MP3: a tag-only change keeps the audio hash and changes the file hash', async () => {
    const before = await fingerprintBytes(mp3([genre('House')]));
    const after = await fingerprintBytes(mp3([genre('House'), grouping('Soul-Funk')], silentMp3Frames(), 512));
    expect(after.audioHash).toBe(before.audioHash);
    expect(after.fileHash).not.toBe(before.fileHash);
    expect(after.audioOnly).toBe(true);
  });

  it('MP3: adding an ID3v1 tag keeps the audio hash', async () => {
    const before = await fingerprintBytes(mp3([genre('House')]));
    const after = await fingerprintBytes(concatBytes(mp3([genre('House')]), id3v1('Title')));
    expect(after.audioHash).toBe(before.audioHash);
  });

  it('MP3: different audio gives a different audio hash', async () => {
    const a = await fingerprintBytes(mp3([genre('House')]));
    const b = await fingerprintBytes(mp3([genre('House')], otherMp3Frames()));
    expect(b.audioHash).not.toBe(a.audioHash);
  });

  it('MP3: Step 5 writing Grouping keeps the audio hash', async () => {
    const input = mp3([frame(3, 'TIT2', text('Title')), genre('Deep House')], silentMp3Frames(), 256);
    const written = new Uint8Array(await writeId3GroupingTag(input.slice().buffer, 'House').arrayBuffer());
    expect(written).not.toEqual(input);
    const before = await fingerprintBytes(input);
    const after = await fingerprintBytes(written);
    expect(after.audioHash).toBe(before.audioHash);
    expect(after.fileHash).not.toBe(before.fileHash);
  });

  it('FLAC: a tag-only change keeps the audio hash, with or without padding', async () => {
    const before = await fingerprintBytes(flac(['GENRE=House']));
    const longer = await fingerprintBytes(flac(['GENRE=House', 'GROUPING=Soul-Funk']));
    const padded = await fingerprintBytes(flac(['GENRE=House'], FLAC_AUDIO, 512));
    expect(longer.audioHash).toBe(before.audioHash);
    expect(padded.audioHash).toBe(before.audioHash);
    expect(longer.fileHash).not.toBe(before.fileHash);
  });

  it('FLAC: Step 5 writing Grouping keeps the audio hash', async () => {
    const input = flac(['TITLE=Title', 'GENRE=Deep House'], FLAC_AUDIO, 256);
    const written = new Uint8Array(await writeFlacGroupingTag(input.slice().buffer, 'House').arrayBuffer());
    expect(written).not.toEqual(input);
    const before = await fingerprintBytes(input);
    const after = await fingerprintBytes(written);
    expect(after.audioHash).toBe(before.audioHash);
    expect(after.fileHash).not.toBe(before.fileHash);
  });

  it('FLAC: different audio gives a different audio hash', async () => {
    const other = FLAC_AUDIO.slice();
    other[0] ^= 0xff;
    const a = await fingerprintBytes(flac(['GENRE=House']));
    const b = await fingerprintBytes(flac(['GENRE=House'], other));
    expect(b.audioHash).not.toBe(a.audioHash);
  });

  it('M4A: a tag change keeps the audio hash, even when moov moves after mdat', async () => {
    const before = await fingerprintBytes(concatBytes(ftyp(), moov('Old title'), box('mdat', M4A_AUDIO)));
    const after = await fingerprintBytes(concatBytes(ftyp(), box('mdat', M4A_AUDIO), moov('A much longer new title')));
    expect(after.audioHash).toBe(before.audioHash);
    expect(after.fileHash).not.toBe(before.fileHash);
  });

  it('M4A: hashes every mdat box', async () => {
    const half = M4A_AUDIO.length / 2;
    const one = await fingerprintBytes(concatBytes(ftyp(), moov('T'), box('mdat', M4A_AUDIO)));
    const two = await fingerprintBytes(
      concatBytes(ftyp(), moov('T'), box('mdat', M4A_AUDIO.subarray(0, half)), box('mdat', M4A_AUDIO.subarray(half)))
    );
    expect(two.audioHash).toBe(one.audioHash);
  });

  it('falls back to the whole-file hash when the layout is not recognised', async () => {
    const result = await fingerprintBytes(Uint8Array.from(latin1('not audio at all')));
    expect(result.audioOnly).toBe(false);
    expect(result.audioHash).toBe(result.fileHash);
  });

  it('returns 64-character hex hashes', async () => {
    const result = await fingerprintBytes(mp3([genre('House')]));
    expect(result.audioHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.fileHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('fingerprintFile', () => {
  it('fingerprints a File the same as its bytes', async () => {
    const bytes = mp3([genre('House')]);
    const fromFile = await fingerprintFile(new File([bytes as Uint8Array<ArrayBuffer>], 'track.mp3'));
    expect(fromFile).toEqual(await fingerprintBytes(bytes));
  });
});
