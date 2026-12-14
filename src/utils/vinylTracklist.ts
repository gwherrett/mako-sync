/**
 * Discogs tracklists mix real tracks with entries that have no audio of their own:
 * side headings ("This Side", "Other Side") and index-track titles ("Medley").
 */

import type { Json } from '@/integrations/supabase/types';
import type { DiscogsTrack } from '@/types/discogs';

/** Discogs `type_` values that are never a track. */
const NON_TRACK_TYPES = new Set(['heading', 'index']);

/** The fields of a saved tracklist entry that decide whether it is a track. */
export interface TracklistEntry {
  position?: string | null;
  title?: string | null;
  /** Discogs' `track`, `heading` or `index`. Absent on tracklists saved before MAK-219. */
  type_?: string | null;
}

function textOrNull(value: Json | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * A saved tracklist (the jsonb `physical_media.tracklist`) as Discogs tracks, or null when there
 * is none. Every entry keeps its index, because a track's index identifies it in the saved vinyl
 * decisions: a malformed entry becomes a blank one, which `isVinylTrack` rejects.
 */
export function readTracklist(tracklist: Json | null | undefined): DiscogsTrack[] | null {
  if (!Array.isArray(tracklist)) return null;
  return tracklist.map((entry) => {
    const fields = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
    return {
      position: textOrNull(fields.position) ?? '',
      title: textOrNull(fields.title) ?? '',
      duration: textOrNull(fields.duration),
      type_: textOrNull(fields.type_),
    };
  });
}

/**
 * A Discogs track length ("6:32", "1:02:05") in seconds, or null when it's blank or not a
 * length. Discogs leaves the length blank on many vinyl releases.
 */
export function parseTrackLength(duration: string | null | undefined): number | null {
  const text = duration?.trim();
  // Minutes after an hour field, and seconds, are two digits under 60: "6:75" and "1:2" are typos.
  if (!text || !/^\d+(:[0-5]\d){1,2}$/.test(text)) return null;
  const seconds = text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds > 0 ? seconds : null;
}

/**
 * Whether a saved Discogs tracklist entry is a track you can have a file for.
 *
 * Headings and index titles have no position, which is the only signal on tracklists
 * pull sync saved before it kept `type_`. When `type_` is present it is checked too.
 */
export function isVinylTrack(entry: TracklistEntry): boolean {
  if (!entry.title?.trim() || !entry.position?.trim()) return false;
  if (entry.type_ && NON_TRACK_TYPES.has(entry.type_)) return false;
  return true;
}
