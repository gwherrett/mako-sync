import { parseBlob } from 'music-metadata';
import { generateFileHash } from '@/utils/fileHash';
import { splitLegacyId3Genres } from '@/utils/audioTags';
import { NormalizationService } from './normalization.service';
import { z } from 'zod';
import { withTimeout } from '@/utils/promiseUtils';

// Timeout constants for metadata extraction
const PARSE_BLOB_TIMEOUT_MS = 30000; // 30 seconds per file

// Binary ID3v2 frame IDs to filter from logging (contain large binary data from DJ software like Serato)
const BINARY_FRAME_IDS = ['GEOB', 'APIC', 'PRIV', 'SYLT', 'SYTC', 'ETCO', 'MLLT', 'AENC', 'ENCR', 'GRID', 'COMR', 'SIGN'];

// Set to true for detailed per-file logging (causes memory issues with large scans)
const VERBOSE_LOGGING = false;

/**
 * Extracts year from various value formats
 */
const extractYearFromValue = (value: unknown): number | null => {
  if (typeof value === 'number' && value > 1800 && value < 2100) {
    return value;
  }
  if (typeof value === 'string') {
    return extractYearFromString(value);
  }
  return null;
};

/**
 * Extracts year from string formats like "2023", "2023-01-01", "01/01/2023", etc.
 */
const extractYearFromString = (dateStr: string): number | null => {
  if (!dateStr) return null;
  
  // Try direct year format (4 digits)
  const directYear = dateStr.match(/\b(19|20)\d{2}\b/);
  if (directYear) {
    const year = parseInt(directYear[0]);
    if (year > 1800 && year < 2100) {
      return year;
    }
  }
  
  // Try ISO date format (YYYY-MM-DD)
  const isoMatch = dateStr.match(/^(\d{4})-\d{2}-\d{2}/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1]);
    if (year > 1800 && year < 2100) {
      return year;
    }
  }
  
  return null;
};

// Validation schema for MP3 metadata to prevent malicious data
const metadataSchema = z.object({
  title: z.string().max(500).nullable(),
  artist: z.string().max(500).nullable(),
  album: z.string().max(500).nullable(),
  genre: z.string().max(200).nullable(),
  super_genre: z.string().max(200).nullable(),
  year: z.number().int().min(1900).max(new Date().getFullYear() + 1).nullable(),
  bitrate: z.number().int().min(0).max(10000).nullable(),
  bpm: z.number().min(0).max(500).nullable(),
  key: z.string().max(50).nullable(),
  sample_rate: z.number().int().min(0).max(384000).nullable(),
  duration_seconds: z.number().min(0).nullable(),
  audio_format: z.string().max(10).nullable(),
  normalized_title: z.string().max(500),
  normalized_artist: z.string().max(500),
  core_title: z.string().max(500),
  primary_artist: z.string().max(500),
  featured_artists: z.array(z.string().max(500)).max(50),
  mix: z.string().max(200).nullable(),
  file_path: z.string().max(1000),
  file_size: z.number().int().min(0).max(10737418240), // 10GB max
  hash: z.string().max(128).nullable(),
  last_modified: z.string(),
});

export interface ScannedTrack {
  file_path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  year: number | null;
  genre: string | null;
  super_genre: string | null;
  bpm: number | null;
  key: string | null;
  bitrate: number | null;
  sample_rate: number | null;
  duration_seconds: number | null;
  audio_format: string | null;
  hash: string | null;
  file_size: number;
  last_modified: string;
  user_id?: string; // Optional for backward compatibility
  // Normalized fields
  normalized_title: string;
  normalized_artist: string;
  core_title: string;
  primary_artist: string;
  featured_artists: string[];
  mix: string | null;
}

/** A scanned track, and whether its tags were read. When ok is false, the metadata fields are null. */
export interface ExtractedTrack {
  track: ScannedTrack;
  ok: boolean;
}

/**
 * Extracts metadata from an audio file. If the tags can't be read, returns a track with null
 * metadata and ok: false, rather than throwing.
 */
export const extractMetadataWithStatus = async (file: File): Promise<ExtractedTrack> => {
  if (VERBOSE_LOGGING) {
    console.log(`🚀 STARTING metadata extraction for: ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)} MB)`);
    console.log(`📊 File details:`, {
      name: file.name,
      size: file.size,
      type: file.type,
      lastModified: new Date(file.lastModified).toISOString()
    });
    console.log(`🔍 About to call parseBlob for: ${file.name}`);
  }

  try {
    // Try parseBlob with specific error handling and timeout protection
    const metadata = await withTimeout(
      parseBlob(file, {
        includeChapters: false,
        skipCovers: true,
        skipPostHeaders: false
      }),
      PARSE_BLOB_TIMEOUT_MS,
      `Metadata parsing timed out for ${file.name} after ${PARSE_BLOB_TIMEOUT_MS / 1000}s`
    ).catch((parseError: Error) => {
      console.error(`❌ parseBlob FAILED for ${file.name}:`, parseError.message);
      throw new Error(`parseBlob failed: ${parseError.message}`);
    });

    // Validate metadata object structure
    if (!metadata) {
      console.error(`❌ metadata is null/undefined for: ${file.name}`);
      throw new Error('Metadata object is null or undefined');
    }

    if (VERBOSE_LOGGING) {
      // Log metadata summary without binary data (GEOB frames can be huge from Serato/DJ software)
      const metadataSummary = {
        format: metadata.format,
        common: metadata.common,
        nativeFormats: metadata.native ? Object.keys(metadata.native) : [],
        nativeTagCounts: metadata.native
          ? Object.fromEntries(
              Object.entries(metadata.native).map(([format, tags]) => [
                format,
                Array.isArray(tags) ? tags.length : 0
              ])
            )
          : {}
      };
      console.log(`📋 Metadata summary for "${file.name}":`, JSON.stringify(metadataSummary, null, 2));

      // Check for expected properties
      console.log(`📊 Metadata validation for "${file.name}":`, {
        hasFormat: !!metadata.format,
        hasCommon: !!metadata.common,
        hasNative: !!metadata.native,
        formatKeys: metadata.format ? Object.keys(metadata.format) : [],
        commonKeys: metadata.common ? Object.keys(metadata.common) : [],
        nativeKeys: metadata.native ? Object.keys(metadata.native) : []
      });

      // Log available tag formats (filter out binary frames like GEOB, APIC, PRIV)
      if (metadata.native) {
        Object.keys(metadata.native).forEach(tagFormat => {
          const tags = metadata.native[tagFormat];
          const textTags = Array.isArray(tags)
            ? tags.filter((tag: { id: string }) => !BINARY_FRAME_IDS.includes(tag.id))
            : tags;
          const skippedCount = Array.isArray(tags) ? tags.length - textTags.length : 0;
          console.log(`🏷️  ${tagFormat} tags (${skippedCount} binary frames filtered):`, textTags);
        });
      }
    }
    
    const hash = await generateFileHash(file);
    
    // Enhanced metadata extraction with multiple fallback attempts
    let title = null;
    let artist = null;
    let album = null;
    let year = null;
    let genre = null;
    let super_genre = null;
    let bpm = null;
    let key = null;
    let bitrate = null;

    // Primary extraction from common metadata
    if (metadata.common) {
      title = metadata.common.title || null;
      artist = metadata.common.artist || null;
      album = metadata.common.album || null;
      year = metadata.common.year || null;
      genre = splitLegacyId3Genres(metadata.common.genre, metadata.format?.tagTypes)[0] || null;
      super_genre = metadata.common.grouping || null;
      bpm = metadata.common.bpm || null;
      key = metadata.common.key || null;

      if (VERBOSE_LOGGING) {
        console.log(`📊 Common metadata for "${file.name}":`, {
          title: metadata.common.title,
          artist: metadata.common.artist,
          album: metadata.common.album,
          year: metadata.common.year,
          date: metadata.common.date,
          originaldate: metadata.common.originaldate,
          genre: metadata.common.genre,
          track: metadata.common.track,
          albumartist: metadata.common.albumartist
        });
      }

      // Try additional common fields for year if not found
      if (!year) {
        const dateStr = metadata.common.date || metadata.common.originaldate;
        if (dateStr) {
          const extractedYear = extractYearFromString(dateStr);
          if (extractedYear) {
            year = extractedYear;
            if (VERBOSE_LOGGING) console.log(`📅 Extracted year from date field: ${year}`);
          }
        }
      }
    }

    // Extract format metadata (bitrate, sample rate, duration, audio format)
    let sample_rate = null;
    let duration_seconds = null;
    let audio_format = null;
    if (metadata.format) {
      bitrate = metadata.format.bitrate ? Math.round(metadata.format.bitrate / 1000) : null;
      sample_rate = metadata.format.sampleRate ?? null;
      duration_seconds = metadata.format.duration ?? null;
      const ext = file.name.split('.').pop()?.toLowerCase() ?? null;
      audio_format = ext ?? (metadata.format.container ? metadata.format.container.toLowerCase() : null);
      if (VERBOSE_LOGGING) {
        console.log(`🎵 Format metadata for "${file.name}":`, {
          bitrate: metadata.format.bitrate,
          roundedBitrate: bitrate,
          sampleRate: metadata.format.sampleRate,
          numberOfChannels: metadata.format.numberOfChannels,
          duration: metadata.format.duration
        });
      }
    }

    // Fallback: Try extracting from native tags if common is missing
    if (metadata.native && (!title || !artist || !album || !year || !genre || !super_genre || !bpm || !key)) {
      if (VERBOSE_LOGGING) console.log(`🔄 Attempting fallback extraction from native tags...`);

      // Try ID3v2.4 first, then ID3v2.3, then ID3v1
      const tagFormats = ['ID3v2.4', 'ID3v2.3', 'ID3v1', 'vorbis'];

      for (const format of tagFormats) {
        if (metadata.native[format]) {
          const tags = metadata.native[format];
          
          // Extract from native tags
          for (const tag of tags) {
            if (!title && (tag.id === 'TIT2' || tag.id === 'TITLE' || tag.id === 'Title')) {
              title = typeof tag.value === 'string' ? tag.value : null;
            }
            if (!artist && (tag.id === 'TPE1' || tag.id === 'ARTIST' || tag.id === 'Artist')) {
              artist = typeof tag.value === 'string' ? tag.value : null;
            }
            if (!album && (tag.id === 'TALB' || tag.id === 'ALBUM' || tag.id === 'Album')) {
              album = typeof tag.value === 'string' ? tag.value : null;
            }
            if (!year && (
              tag.id === 'TYER' || tag.id === 'TDRC' || tag.id === 'TDAT' ||
              tag.id === 'TORY' || tag.id === 'TDOR' || tag.id === 'TRDA' ||
              tag.id === 'DATE' || tag.id === 'Date' || tag.id === 'YEAR' ||
              tag.id === 'Year' || tag.id === 'ORIGINALDATE'
            )) {
              const extractedYear = extractYearFromValue(tag.value);
              if (extractedYear) {
                year = extractedYear;
                if (VERBOSE_LOGGING) console.log(`📅 Extracted year from ${tag.id}: ${year}`);
              }
            }
            if (!genre && (tag.id === 'TCON' || tag.id === 'GENRE' || tag.id === 'Genre')) {
              // ID3v2.3 TCON values like "Hip Hop/Rap" hold several genres (see splitLegacyId3Genres)
              genre = typeof tag.value === 'string'
                ? splitLegacyId3Genres([tag.value], [format])[0] || null
                : null;
            }
            if (!super_genre && tag.id === 'TIT1') {
              super_genre = typeof tag.value === 'string' ? tag.value : null;
            }
            if (!bpm && (tag.id === 'TBPM' || tag.id === 'BPM' || tag.id === 'Bpm')) {
              const bpmValue = typeof tag.value === 'string' ? parseFloat(tag.value) : (typeof tag.value === 'number' ? tag.value : null);
              if (bpmValue && bpmValue > 0 && bpmValue < 300) {
                bpm = Math.round(bpmValue);
              }
            }
            if (!key && (tag.id === 'TKEY' || tag.id === 'KEY' || tag.id === 'Key' || tag.id === 'INITIALKEY')) {
              key = typeof tag.value === 'string' ? tag.value : null;
            }
          }
          
          // If we found some data in this format, break out
          if (title || artist || album || year || genre || super_genre || bpm || key) {
            if (VERBOSE_LOGGING) console.log(`✅ Found metadata in ${format}:`, { title, artist, album, year, genre, super_genre, bpm, key });
            break;
          }
        }
      }
    }
    
    // Apply normalization
    const normalizationService = new NormalizationService();
    const normalized = normalizationService.processMetadata(title, artist);
    
    const trackData = {
      file_path: file.name,
      title,
      artist,
      album,
      year,
      genre,
      super_genre,
      bpm,
      key,
      bitrate,
      sample_rate,
      duration_seconds,
      audio_format,
      hash,
      file_size: file.size,
      last_modified: new Date(file.lastModified).toISOString(),
      // Normalized fields (map camelCase to snake_case for DB)
      normalized_title: normalized.normalizedTitle,
      normalized_artist: normalized.normalizedArtist,
      core_title: normalized.coreTitle,
      primary_artist: normalized.primaryArtist,
      featured_artists: normalized.featuredArtists,
      mix: normalized.mix,
    };

    // Validate the extracted metadata before returning
    const validationResult = metadataSchema.safeParse(trackData);

    if (!validationResult.success) {
      console.error(`❌ Metadata validation failed for ${file.name}:`, validationResult.error.issues);
      throw new Error(`Invalid metadata in ${file.name}: ${validationResult.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ')}`);
    }

    return { track: validationResult.data as ScannedTrack, ok: true };
  } catch (error) {
    console.error(`❌ Failed to extract metadata from ${file.name}:`, error);
    
    // Apply normalization even for failed extractions (with null values)
    const normalizationService = new NormalizationService();
    const normalized = normalizationService.processMetadata(null, null);
    
    // Return track with all metadata fields as null (no filename fallback)
    const errorTrackData = {
      file_path: file.name,
      title: null,
      artist: null,
      album: null,
      year: null,
      genre: null,
      super_genre: null,
      bpm: null,
      key: null,
      bitrate: null,
      sample_rate: null,
      duration_seconds: null,
      audio_format: null,
      hash: await generateFileHash(file),
      file_size: file.size,
      last_modified: new Date(file.lastModified).toISOString(),
      // Normalized fields (empty when extraction fails, map camelCase to snake_case)
      normalized_title: normalized.normalizedTitle,
      normalized_artist: normalized.normalizedArtist,
      core_title: normalized.coreTitle,
      primary_artist: normalized.primaryArtist,
      featured_artists: normalized.featuredArtists,
      mix: normalized.mix,
    };
    
    // Validate even error case data
    const validationResult = metadataSchema.safeParse(errorTrackData);
    if (!validationResult.success) {
      console.error(`❌ Error case validation failed for ${file.name}:`, validationResult.error.issues);
      throw new Error(`Failed to extract and validate metadata from ${file.name}`, { cause: error });
    }
    
    return { track: validationResult.data as ScannedTrack, ok: false };
  }
};

/** Extracts metadata from an audio file. A file whose tags can't be read gets null metadata. */
export const extractMetadata = async (file: File): Promise<ScannedTrack> =>
  (await extractMetadataWithStatus(file)).track;

// Small delay to allow browser to release file handles and GC
const FILE_READ_DELAY_MS = 10;

/**
 * Process multiple files sequentially to extract metadata.
 * Sequential processing prevents File System Access API exhaustion
 * that occurs when processing many files in parallel.
 */
export const extractMetadataBatch = async (
  files: File[],
  onProgress?: (current: number, total: number) => void
): Promise<ScannedTrack[]> => {
  const results = await extractMetadataBatchWithStatus(files, onProgress);
  return results.map((result, i) => {
    if (!result) throw new Error(`Failed to read ${files[i].name}`);
    return result.track;
  });
};

/**
 * Like extractMetadataBatch, but reports per file whether the tags were read. A file that
 * can't be read at all (moved, locked) gives null instead of failing the batch.
 */
export const extractMetadataBatchWithStatus = async (
  files: File[],
  onProgress?: (current: number, total: number) => void
): Promise<Array<ExtractedTrack | null>> => {
  const results: Array<ExtractedTrack | null> = [];

  // Process files sequentially to avoid exhausting File System Access API
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    try {
      results.push(await extractMetadataWithStatus(file));
    } catch (error) {
      console.error(`❌ Couldn't read ${file.name}:`, error);
      results.push(null);
    }

    if (onProgress) {
      onProgress(i + 1, files.length);
    }

    // Small delay every few files to allow browser cleanup
    if (i > 0 && i % 5 === 0) {
      await new Promise(resolve => setTimeout(resolve, FILE_READ_DELAY_MS));
    }
  }

  return results;
};