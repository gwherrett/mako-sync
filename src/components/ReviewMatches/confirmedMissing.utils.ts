import type { SpotifyTrackForGenreEdit } from '@/components/EditSpotifyTrackGenreDialog';
import type { QueueConfirmedMissing } from '@/services/reviewQueue.service';
import type { SuperGenre } from '@/types/genreMapping';
import type { SlskdTrackToSync } from '@/types/slskd';
import { queueRowKey, SOURCE_LABEL } from './reviewQueue.utils';

/**
 * Helpers for the Confirmed Missing section. Moved from the old Missing Tracks tab (MAK-181), and
 * kept the same so the CSV and the slskd payload for Spotify tracks match what that tab made.
 * Vinyl tracks (MAK-225) use the record artist, and the record title as the album.
 */

/** A confirmed-missing track from either source. */
export type MissingTrack = QueueConfirmedMissing;
export type SpotifyMissingTrack = Extract<MissingTrack, { source: 'spotify' }>;

/** What the section, the CSV and the slskd push read from a track, whichever its source. */
export interface MissingTrackInfo {
  /** Unique across sources. */
  key: string;
  title: string;
  artist: string;
  /** The Spotify album, or the record title. */
  album: string | null;
  /** The Spotify genre. Records have none here: their styles stay on the record. */
  genre: string | null;
  superGenre: string | null;
}

export function missingTrackInfo(track: MissingTrack): MissingTrackInfo {
  if (track.source === 'spotify') {
    const { title, artist, album, genre, super_genre } = track.spotifyTrack;
    return { key: queueRowKey(track), title, artist, album: album ?? null, genre: genre ?? null, superGenre: super_genre ?? null };
  }
  const { title, recordArtist, recordTitle, super_genre } = track.vinylTrack;
  return { key: queueRowKey(track), title, artist: recordArtist, album: recordTitle || null, genre: null, superGenre: super_genre };
}

/** What a track's actions menu offers. */
export type MissingTrackAction = 'editSuperGenre' | 'undo' | 'unlike';

/**
 * A Spotify track can be edited, undone and unliked. A record track can only be undone: a record
 * has nothing to unlike, and its supergenre comes from the Discogs genre map in Genre Tools.
 */
export function missingTrackActions(track: Pick<MissingTrack, 'source'>): MissingTrackAction[] {
  return track.source === 'spotify' ? ['editSuperGenre', 'undo', 'unlike'] : ['undo'];
}

export interface ArtistGroup {
  artist: string;
  /** Sorted by album, then title. Spotify and vinyl tracks by the same artist share a group. */
  tracks: MissingTrack[];
  /** The tracks' Spotify genres and supergenres, without repeats. */
  genres: string[];
}

export interface AlbumGroup {
  album: string | null;
  tracks: MissingTrack[];
}

export const CSV_COLUMNS = ['Artist', 'Track Count', 'Track Title', 'Album', 'Spotify Genre', 'Supergenre', 'Source'] as const;

/** Group tracks by artist, most tracks first. Each artist's tracks are sorted by album, then title. */
export function groupByArtist(tracks: MissingTrack[]): ArtistGroup[] {
  const groups = new Map<string, { tracks: MissingTrack[]; genres: Set<string> }>();
  for (const track of tracks) {
    const { artist, genre, superGenre: super_genre } = missingTrackInfo(track);
    let group = groups.get(artist);
    if (!group) {
      group = { tracks: [], genres: new Set() };
      groups.set(artist, group);
    }
    group.tracks.push(track);
    if (genre) group.genres.add(genre);
    if (super_genre) group.genres.add(super_genre);
  }

  return [...groups]
    .map(([artist, group]) => ({
      artist,
      genres: [...group.genres],
      tracks: group.tracks.slice().sort((a, b) => {
        const infoA = missingTrackInfo(a);
        const infoB = missingTrackInfo(b);
        const albumA = infoA.album || '';
        const albumB = infoB.album || '';
        if (albumA !== albumB) return albumA.localeCompare(albumB);
        return infoA.title.localeCompare(infoB.title);
      }),
    }))
    .sort((a, b) => b.tracks.length - a.tracks.length || a.artist.localeCompare(b.artist));
}

/** Split an artist's sorted tracks into runs of the same album, for rendering. */
export function groupTracksByAlbum(tracks: MissingTrack[]): AlbumGroup[] {
  const result: AlbumGroup[] = [];
  for (const track of tracks) {
    const { album } = missingTrackInfo(track);
    const last = result[result.length - 1];
    if (last && last.album === album) last.tracks.push(track);
    else result.push({ album, tracks: [track] });
  }
  return result;
}

/** The groups for the selected artists, in display order. */
export function selectedGroups(groups: ArtistGroup[], selectedArtists: ReadonlySet<string>): ArtistGroup[] {
  return groups.filter(group => selectedArtists.has(group.artist));
}

/** Quote a CSV field. A quote inside the value is doubled, so it can't end the field early. */
function csvField(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * The CSV the old Missing Tracks tab exported: one row per track, grouped by artist. The
 * artist's first row carries the artist and track count; the rest leave those cells empty.
 * Source is added last, so the old columns keep their places.
 */
export function buildMissingTracksCsv(groups: ArtistGroup[]): string {
  const rows: string[] = [CSV_COLUMNS.join(',')];
  for (const group of groups) {
    group.tracks.forEach((track, index) => {
      const { title, album, genre, superGenre } = missingTrackInfo(track);
      rows.push(
        [
          index === 0 ? csvField(group.artist) : '""',
          index === 0 ? group.tracks.length.toString() : '""',
          csvField(title),
          csvField(album || ''),
          csvField(genre || ''),
          csvField(superGenre || ''),
          csvField(SOURCE_LABEL[track.source]),
        ].join(',')
      );
    });
  }
  return rows.join('\n');
}

/** Same file name as the old export: the UTC date it was made. */
export function missingTracksCsvFileName(date: Date = new Date()): string {
  return `missing-tracks-by-artist-${date.toISOString().split('T')[0]}.csv`;
}

/**
 * The id a track goes to slskd with: the spotify_liked id, as on the old tab, or the vinyl
 * track key. slskd searches are built from the artist, title and album only.
 */
function slskdTrackId(track: MissingTrack): string {
  return track.source === 'spotify' ? track.spotifyTrack.id : missingTrackInfo(track).key;
}

/**
 * The slskd payload for every track in `groups`. The full artist goes in `primary_artist` too,
 * as it did on the old tab, so the slskd searches stay the same. A vinyl track is searched by
 * its record artist and track title.
 */
export function slskdTracksForGroups(groups: ArtistGroup[]): SlskdTrackToSync[] {
  return groups.flatMap(group =>
    group.tracks.map(track => {
      const { title, artist } = missingTrackInfo(track);
      return { id: slskdTrackId(track), title, artist, primary_artist: artist };
    })
  );
}

/**
 * The slskd payload for an album push: an album, or a record. The first track stands for it.
 */
export function slskdAlbumTrack(albumTracks: MissingTrack[], album: string): SlskdTrackToSync {
  const [first] = albumTracks;
  const { title, artist } = missingTrackInfo(first);
  return { id: slskdTrackId(first), title, artist, primary_artist: artist, album };
}

/** The track the Edit SuperGenre dialog edits. Spotify tracks only. */
export function genreEditTrack({ spotifyTrack }: Pick<SpotifyMissingTrack, 'spotifyTrack'>): SpotifyTrackForGenreEdit {
  return {
    id: spotifyTrack.id,
    title: spotifyTrack.title,
    artist: spotifyTrack.artist,
    genre: spotifyTrack.genre,
    super_genre: spotifyTrack.super_genre as SuperGenre | null,
    super_genre_manual_override: spotifyTrack.super_genre_manual_override,
  };
}
