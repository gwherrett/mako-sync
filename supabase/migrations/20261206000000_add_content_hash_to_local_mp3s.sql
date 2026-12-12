-- MAK-235: a rescan after a tag edit updates the file's row instead of adding a second one.
--
-- local_mp3s.hash becomes a hash of the audio only (no tags), so a tag edit keeps the row and
-- its id, and the track_matches rows that point at it (track_matches.mp3_id cascades on delete).
-- content_hash is the hash of the whole file: a rescan compares it to see whether the tags
-- changed and the row needs re-reading.
--
-- Rows written before MAK-235 have content_hash NULL, and their hash is still the whole-file
-- hash. The scanner moves each one to the new fingerprints in place the next time it sees the
-- file (src/services/localScanPlan.ts). Only the user's own files can produce the audio hash,
-- so this can't be backfilled in SQL.
--
-- No index: the scanner loads all of a user's rows and compares in the browser.

ALTER TABLE public.local_mp3s
  ADD COLUMN IF NOT EXISTS content_hash text NULL;

COMMENT ON COLUMN public.local_mp3s.content_hash IS
  'SHA-256 of the whole file at the last scan. NULL for rows not yet moved to the audio-only hash (MAK-235).';

COMMENT ON COLUMN public.local_mp3s.hash IS
  'SHA-256 of the audio only, without tags (MAK-235). Rows with content_hash NULL still hold the whole-file hash.';
