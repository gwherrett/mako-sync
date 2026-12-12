/**
 * Discogs tracklists mix real tracks with entries that have no audio of their own:
 * side headings ("This Side", "Other Side") and index-track titles ("Medley").
 */

/** Discogs `type_` values that are never a track. */
const NON_TRACK_TYPES = new Set(['heading', 'index']);

/** The fields of a saved tracklist entry that decide whether it is a track. */
export interface TracklistEntry {
  position?: string | null;
  title?: string | null;
  /** Discogs' `track`, `heading` or `index`. Absent on tracklists saved before MAK-219. */
  type_?: string | null;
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
