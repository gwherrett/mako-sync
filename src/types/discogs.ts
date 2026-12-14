import type { Tables, TablesInsert } from '@/integrations/supabase/types';

export type DiscogsConnection = Tables<'discogs_connections'>;

export interface DiscogsSearchResult {
  id: number;
  master_id: number | null;
  title: string;
  year: string | null;
  label: string[] | null;
  country: string | null;
  format: string[] | null;
  catno: string | null;
  thumb: string | null;
  cover_image: string | null;
  resource_url: string;
  // Parsed fields (split from "Artist - Title" title string)
  artist?: string;
  releaseTitle?: string;
}

// A type alias, not an interface, so a DiscogsTrack[] is assignable to the Json tracklist column
export type DiscogsTrack = {
  position: string;
  title: string;
  duration: string | null;
  type_: string | null;
};

export interface DiscogsRelease {
  id: number;
  master_id: number | null;
  title: string;
  artists: Array<{ name: string; id: number }>;
  year: number | null;
  labels: Array<{ name: string; catno: string }> | null;
  formats: Array<{ name: string; descriptions: string[] | null; qty: string | null }> | null;
  country: string | null;
  genres: string[] | null;
  styles: string[] | null;
  tracklist: DiscogsTrack[];
  images: Array<{ uri: string; type: string }> | null;
  thumb: string | null;
}

/**
 * A physical_media row. `tracklist` is jsonb, so it's typed as Json: read it with
 * `readTracklist` from `@/utils/vinylTracklist`. `format` is LP, 12", 7", 10", EP, Single or
 * Other, and `pressing` is original, reissue or remaster; the table doesn't constrain either.
 * `rating` is Discogs' 1-5 scale (1 = Poor, 5 = Mint), null when unrated.
 */
export type PhysicalMediaRecord = Tables<'physical_media'>;

export type NewPhysicalMedia = Omit<TablesInsert<'physical_media'>, 'id' | 'user_id' | 'created_at' | 'updated_at'>;

export interface VinylIdentifyResult {
  artist: string | null;
  title: string | null;
  label: string | null;
  catalogue_number: string | null;
  year: number | null;
  format_hints: string | null;
  confidence: number;
}
