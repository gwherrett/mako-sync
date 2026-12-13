-- MAK-239: Vinyl Review 10. A vinyl track can be marked Not wanted: a mix on a record you don't
-- want locally. It leaves the review queue and is never listed as missing, exported or pushed.
--
-- A not-wanted row is a confirmed row with no file, like confirmed missing, so it takes the
-- one-confirmed-row-per-track slot (vinyl_track_matches_one_confirmed_per_track): a track can't
-- be both matched and not wanted. Undo deletes the row, as for any reviewed decision.
--
-- Row semantics after this migration:
--   is_confirmed true,  mp3_id set,  not_wanted false = confirmed match
--   is_confirmed true,  mp3_id NULL, not_wanted false = confirmed missing
--   is_confirmed true,  mp3_id NULL, not_wanted true  = not wanted
--   is_confirmed false                                = rejected candidate
--   is_confirmed null                                 = engine suggestion, not yet reviewed

ALTER TABLE public.vinyl_track_matches
  ADD COLUMN not_wanted boolean NOT NULL DEFAULT false;

ALTER TABLE public.vinyl_track_matches
  ADD CONSTRAINT vinyl_track_matches_not_wanted_check
  CHECK (NOT not_wanted OR (mp3_id IS NULL AND is_confirmed = true));

COMMENT ON COLUMN public.vinyl_track_matches.not_wanted IS
  'true = the person does not want this track locally. Only on a confirmed row with mp3_id NULL.';
