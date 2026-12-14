-- MAK-242: Matching uses track length to choose between local files with the same title (an
-- Extended Mix and a Radio Edit, say). Save each liked song's length as Spotify gives it.
--
-- Existing rows stay NULL until the next full sync, which updates every row in place. Matching
-- treats NULL as no length: it changes nothing.

ALTER TABLE public.spotify_liked
  ADD COLUMN duration_ms integer NULL;

COMMENT ON COLUMN public.spotify_liked.duration_ms IS
  'Track length in milliseconds, from Spotify''s track.duration_ms. NULL until a sync saves it.';
