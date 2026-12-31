#!/usr/bin/env python3
"""
Report on the collection from a COPY of MediaMonkey's library database (MAK-196).

Read-only: the database is opened in SQLite's read-only mode, so there is no
--apply flag. It reads the database, not audio files, so it covers every format
MediaMonkey has in its library, not only MP3.

Give it either:
  * a backup zip MediaMonkey made (%APPDATA%\\MediaMonkey5\\MM_<date>.zip), which
    is safe to use while MediaMonkey is open. It is unpacked to a temp folder.
  * a copy of MM5.DB, made while MediaMonkey was closed.
It refuses the live file, %APPDATA%\\MediaMonkey5\\MM5.DB.

Reports:
  * How many tracks have each column Mako would need
  * Tracks in Supercrates with a blank Grouping
  * Tracks whose Grouping doesn't match their Supercrates folder
  * Album Artists starting with "Mixed by"
"""

import argparse
import os
import sqlite3
import sys
import tempfile
import time
import zipfile
from collections import Counter
from contextlib import closing

# Fix Windows console encoding
if os.name == 'nt':
    sys.stdout.reconfigure(encoding='utf-8')

DB_NAME = 'MM5.DB'
READY_FOLDER = '0_READY'
MIXED_BY_PREFIX = 'mixed by '

# What Mako's Local scan needs -> the column in MediaMonkey's Songs table
COLUMNS = [
    ('path', 'SongPath'),
    ('artist', 'Artist'),
    ('title', 'SongTitle'),
    ('album', 'Album'),
    ('genre', 'Genre'),
    ('grouping', 'GroupDesc'),
    ('album_artist', 'AlbumArtist'),
    ('bitrate', 'Bitrate'),        # bits per second
    ('duration', 'SongLength'),    # milliseconds
]


def compare_iunicode(a, b):
    """Stand-in for MediaMonkey's IUNICODE collation: case-insensitive. Its order may differ from MM's."""
    a, b = a.casefold(), b.casefold()
    return (a > b) - (a < b)


def open_database(path):
    """Open a database copy read-only. immutable=1 also stops SQLite creating files beside it."""
    uri = 'file:' + os.path.abspath(path).replace('\\', '/').replace('%', '%25').replace('?', '%3f').replace('#', '%23')
    conn = sqlite3.connect(f'{uri}?mode=ro&immutable=1', uri=True)
    conn.create_collation('IUNICODE', compare_iunicode)
    conn.row_factory = sqlite3.Row
    return conn


def is_live_database(path):
    appdata = os.environ.get('APPDATA')
    if not appdata:
        return False
    live = os.path.join(appdata, 'MediaMonkey5', DB_NAME)
    return os.path.exists(live) and os.path.samefile(path, live)


def load_tracks(conn):
    """Every track with a file path, as dicts keyed by the names in COLUMNS."""
    fields = ', '.join(f'Songs.{column} AS {name}' for name, column in COLUMNS)
    rows = conn.execute(
        f'SELECT {fields}, Medias.DriveLetter AS drive FROM Songs '
        'LEFT JOIN Medias ON Medias.IDMedia = Songs.IDMedia')
    tracks = []
    for row in rows:
        track = dict(row)
        drive = track.pop('drive')
        path = track['path'] or ''
        # Local paths are stored as ":\\Folder\\file"; the drive is a number, 0 for A
        if path.startswith(':') and drive is not None and 0 <= drive < 26:
            track['path'] = chr(ord('A') + drive) + path
        tracks.append(track)
    return tracks


def crate_folder(path, root):
    """The SuperGenre folder a track is in under Supercrates, or None if it's elsewhere."""
    prefix = root.replace('/', '\\').rstrip('\\') + '\\'
    if not (path or '').casefold().startswith(prefix.casefold()):
        return None
    parts = path[len(prefix):].split('\\')[:-1]
    if parts and parts[0].casefold() == READY_FOLDER.casefold():
        parts = parts[1:]
    return parts[0] if parts else ''


def build_report(tracks, supercrates):
    in_crates = 0
    blank, mismatched, mixed_by = [], [], []
    for track in tracks:
        grouping = (track['grouping'] or '').strip()
        if (track['album_artist'] or '').strip().casefold().startswith(MIXED_BY_PREFIX):
            mixed_by.append(track)
        folder = crate_folder(track['path'], supercrates)
        if folder is None:
            continue
        in_crates += 1
        if not grouping:
            blank.append(track)
        elif grouping.casefold() != folder.casefold():
            mismatched.append({**track, 'folder': folder})
    return {'in_crates': in_crates, 'blank': blank, 'mismatched': mismatched, 'mixed_by': mixed_by}


def print_list(title, tracks, limit, describe):
    print(f'\n{title}: {len(tracks)}')
    shown = tracks if limit == 0 else tracks[:limit]
    for track in shown:
        print(f'    {describe(track)}')
    if len(tracks) > len(shown):
        print(f'    ... and {len(tracks) - len(shown)} more (--limit 0 shows all)')


def print_report(tracks, report, supercrates, limit):
    total = len(tracks)
    print(f'{total:,} tracks in the library, {report["in_crates"]:,} in {supercrates}')
    print('=' * 80)

    print('\nColumns Mako would need (tracks with a value):')
    for name, column in COLUMNS:
        # MediaMonkey stores -1 for an unknown number
        filled = sum(1 for t in tracks if t[name] not in (None, '', 0, -1))
        percent = 100 * filled / total if total else 0
        print(f'  {name:13} Songs.{column:12} {filled:7,}  {percent:5.1f}%')

    by_path = lambda t: (t['path'] or '').casefold()
    print_list('In Supercrates with a blank Grouping', sorted(report['blank'], key=by_path), limit,
               lambda t: t['path'])

    pairs = Counter((t['folder'], t['grouping'].strip()) for t in report['mismatched'])
    print_list("Grouping doesn't match the Supercrates folder", sorted(report['mismatched'], key=by_path), limit,
               lambda t: f'[{t["grouping"].strip()}] {t["path"]}')
    if pairs:
        print('  By folder and Grouping:')
        for (folder, grouping), count in pairs.most_common():
            print(f'    {count:5}  {folder or "(top folder)"} -> {grouping}')

    print_list('Album Artist starts with "Mixed by"', sorted(report['mixed_by'], key=by_path), limit,
               lambda t: f'[{t["album_artist"]}] {t["path"]}')


def run(database, supercrates, limit):
    started = time.perf_counter()
    try:
        with closing(open_database(database)) as conn:
            tracks = load_tracks(conn)
    except sqlite3.DatabaseError as e:
        sys.exit(f"Couldn't read {database} as a MediaMonkey database: {e}")
    report = build_report(tracks, supercrates)
    seconds = time.perf_counter() - started
    print_report(tracks, report, supercrates, limit)
    print(f'\nRead and checked in {seconds:.2f} seconds')


def main():
    parser = argparse.ArgumentParser(
        description="Report on a copy of MediaMonkey's library database (read-only).")
    parser.add_argument('database', help='A MediaMonkey backup zip, or a copy of MM5.DB')
    parser.add_argument('--supercrates', default=r'C:\Supercrates', metavar='DIRECTORY',
                        help=r'Supercrates folder (default C:\Supercrates)')
    parser.add_argument('--limit', type=int, default=10, metavar='N',
                        help='Tracks to list per report, 0 for all (default 10)')
    args = parser.parse_args()

    if not os.path.isfile(args.database):
        sys.exit(f'File not found: {args.database}')
    if is_live_database(args.database):
        sys.exit('That is the live MediaMonkey database. Use a backup zip from the same folder '
                 '(MM_<date>.zip), or close MediaMonkey and copy the file.')

    if zipfile.is_zipfile(args.database):
        with zipfile.ZipFile(args.database) as archive, tempfile.TemporaryDirectory() as folder:
            name = next((n for n in archive.namelist() if n.upper() == DB_NAME), None)
            if name is None:
                sys.exit(f'No {DB_NAME} in {args.database}')
            run(archive.extract(name, folder), args.supercrates, args.limit)
    else:
        run(args.database, args.supercrates, args.limit)


if __name__ == '__main__':
    main()
