/**
 * Fingerprints a local audio file twice (MAK-235):
 *
 * - `audioHash`: SHA-256 of the audio only, without the tags. It identifies the file in
 *   `local_mp3s.hash`, so a tag edit (Step 5, MediaMonkey, any tagger) keeps the row and its id,
 *   and the matches that point at it.
 * - `fileHash`: SHA-256 of the whole file. Stored in `local_mp3s.content_hash`, it tells a rescan
 *   whether anything (tags included) changed since the row was written.
 *
 * Where the audio starts and ends:
 * - MP3: after any ID3v2 tags (and zero padding left after them), before a trailing APE tag and
 *   ID3v1 tag.
 * - FLAC: after the last metadata block (and any ID3v2 tag before the `fLaC` marker), before a
 *   trailing ID3v1 tag.
 * - M4A: the contents of the top-level `mdat` boxes.
 *
 * When the layout can't be read, `audioHash` falls back to the whole-file hash and `audioOnly`
 * is false: the file is still scanned, but a tag edit will change its fingerprint.
 */

export interface FileFingerprint {
  audioHash: string;
  fileHash: string;
  /** False when the audio couldn't be located and audioHash is the whole-file hash. */
  audioOnly: boolean;
}

export type AudioContainer = 'mp3' | 'flac' | 'mp4';

export interface AudioRanges {
  container: AudioContainer;
  /** [start, end) byte ranges, in file order. */
  ranges: Array<[number, number]>;
}

const ascii = (bytes: Uint8Array, offset: number, length: number): string =>
  offset < 0 || offset + length > bytes.length
    ? ''
    : String.fromCharCode(...bytes.subarray(offset, offset + length));

const uint32BE = (b: Uint8Array, o: number): number =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const uint32LE = (b: Uint8Array, o: number): number =>
  ((b[o + 3] << 24) | (b[o + 2] << 16) | (b[o + 1] << 8) | b[o]) >>> 0;

/** Length of the ID3v2 tag at `offset` (header, body and footer), or 0 if there isn't one. */
function id3v2LengthAt(b: Uint8Array, offset: number): number {
  if (offset + 10 > b.length || ascii(b, offset, 3) !== 'ID3') return 0;
  const sizeBytes = b.subarray(offset + 6, offset + 10);
  if (sizeBytes.some((byte) => byte & 0x80)) return 0; // not synchsafe, so not a real tag
  const size = (sizeBytes[0] << 21) | (sizeBytes[1] << 14) | (sizeBytes[2] << 7) | sizeBytes[3];
  const hasFooter = (b[offset + 5] & 0x10) !== 0;
  return 10 + size + (hasFooter ? 10 : 0);
}

/** Offset just past any ID3v2 tags at the start of the file. */
function skipLeadingId3v2(b: Uint8Array): number {
  let offset = 0;
  for (let length = id3v2LengthAt(b, offset); length > 0; length = id3v2LengthAt(b, offset)) {
    offset += length;
  }
  return offset;
}

/** End of the data before a trailing ID3v1 tag. */
function stripId3v1(b: Uint8Array, end: number): number {
  return end >= 128 && ascii(b, end - 128, 3) === 'TAG' ? end - 128 : end;
}

/** End of the data before a trailing APE tag (APEv1 or APEv2). */
function stripApe(b: Uint8Array, end: number): number {
  if (end < 32 || ascii(b, end - 32, 8) !== 'APETAGEX') return end;
  const tagSize = uint32LE(b, end - 20); // items + footer
  const hasHeader = (uint32LE(b, end - 12) & 0x80000000) !== 0;
  const total = tagSize + (hasHeader ? 32 : 0);
  return total <= end ? end - total : end;
}

function flacRanges(b: Uint8Array, markerOffset: number): AudioRanges | null {
  let offset = markerOffset + 4;
  for (;;) {
    if (offset + 4 > b.length) return null;
    const isLast = (b[offset] & 0x80) !== 0;
    const length = (b[offset + 1] << 16) | (b[offset + 2] << 8) | b[offset + 3];
    offset += 4 + length;
    if (offset > b.length) return null;
    if (isLast) break;
  }
  const end = stripId3v1(b, b.length);
  return end > offset ? { container: 'flac', ranges: [[offset, end]] } : null;
}

function mp4Ranges(b: Uint8Array): AudioRanges | null {
  const ranges: Array<[number, number]> = [];
  let offset = 0;
  while (offset + 8 <= b.length) {
    let size = uint32BE(b, offset);
    const type = ascii(b, offset + 4, 4);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > b.length) return null;
      size = uint32BE(b, offset + 8) * 2 ** 32 + uint32BE(b, offset + 12);
      header = 16;
    } else if (size === 0) {
      size = b.length - offset; // box runs to the end of the file
    }
    if (size < header) return null;
    if (type === 'mdat') ranges.push([offset + header, Math.min(offset + size, b.length)]);
    offset += size;
  }
  return ranges.length > 0 ? { container: 'mp4', ranges } : null;
}

function mp3Ranges(b: Uint8Array, afterTags: number): AudioRanges | null {
  let start = afterTags;
  while (start < b.length && b[start] === 0) start++; // padding some taggers leave after the tag
  const end = stripId3v1(b, stripApe(b, stripId3v1(b, b.length)));
  return end > start ? { container: 'mp3', ranges: [[start, end]] } : null;
}

/** Where the audio is in a file's bytes, or null when the layout isn't recognised. */
export function findAudioRanges(bytes: Uint8Array): AudioRanges | null {
  if (ascii(bytes, 4, 4) === 'ftyp') return mp4Ranges(bytes);

  const afterTags = skipLeadingId3v2(bytes);
  if (ascii(bytes, afterTags, 4) === 'fLaC') return flacRanges(bytes, afterTags);

  const isFrameSync = bytes[afterTags] === 0xff && (bytes[afterTags + 1] & 0xe0) === 0xe0;
  if (afterTags > 0 || isFrameSync) return mp3Ranges(bytes, afterTags);

  return null;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  // Files are read into ordinary ArrayBuffers, never SharedArrayBuffers.
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function concatRanges(bytes: Uint8Array, ranges: Array<[number, number]>): Uint8Array {
  if (ranges.length === 1) return bytes.subarray(ranges[0][0], ranges[0][1]);
  const out = new Uint8Array(ranges.reduce((total, [start, end]) => total + (end - start), 0));
  let offset = 0;
  for (const [start, end] of ranges) {
    out.set(bytes.subarray(start, end), offset);
    offset += end - start;
  }
  return out;
}

/** Both fingerprints of a file's bytes. */
export async function fingerprintBytes(bytes: Uint8Array): Promise<FileFingerprint> {
  const fileHash = await sha256Hex(bytes);
  const audio = findAudioRanges(bytes);
  if (!audio) return { audioHash: fileHash, fileHash, audioOnly: false };
  return { audioHash: await sha256Hex(concatRanges(bytes, audio.ranges)), fileHash, audioOnly: true };
}

/** Both fingerprints of a file. Reads the whole file once. */
export async function fingerprintFile(file: Blob): Promise<FileFingerprint> {
  return fingerprintBytes(new Uint8Array(await file.arrayBuffer()));
}
