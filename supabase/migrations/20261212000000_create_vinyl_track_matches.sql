-- MAK-221: Vinyl Review 3. A table for vinyl match decisions, with the same row semantics
-- as track_matches after MAK-153 (20261108000000_extend_track_matches_for_manual_review.sql).
-- Design: docs/plans/vinyl-review-matches.md, decisions 2 and 3.
--
-- A vinyl track is (physical_media_id, track_index): the entry's index in the record's
-- saved tracklist array, counted before side headings are skipped. Discogs pull sync is
-- insert-only, so a saved tracklist never changes and the index stays valid.
--
-- Row semantics (is_confirmed is tri-state, no default):
--   true  = confirmed match, or confirmed missing when mp3_id IS NULL
--   false = explicitly rejected candidate
--   null  = suggested by the engine, not yet reviewed

CREATE TABLE public.vinyl_track_matches (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_media_id uuid        NOT NULL REFERENCES public.physical_media(id) ON DELETE CASCADE,
  track_index       integer     NOT NULL CHECK (track_index >= 0),
  track_position    text        NOT NULL,
  track_title       text        NOT NULL,
  mp3_id            uuid        NULL REFERENCES public.local_mp3s(id) ON DELETE CASCADE,
  is_confirmed      boolean     NULL,
  match_method      text        NULL,
  match_confidence  numeric     NULL,
  source            text        NOT NULL DEFAULT 'engine',
  matched_at        timestamptz DEFAULT now(),
  reviewed_at       timestamptz NULL,
  failure_category  text        NULL,
  notes             text        NULL,
  CONSTRAINT vinyl_track_matches_source_check CHECK (source IN ('engine', 'human')),
  -- No duplicate (vinyl track, file) pairs across review sessions. A plain constraint, not a
  -- partial index, so supabase-js upsert({ onConflict }) can target it. NULLs are distinct, so
  -- confirmed-missing rows (mp3_id NULL) never conflict. Its leading column also covers the
  -- physical_media delete cascade.
  CONSTRAINT vinyl_track_matches_track_mp3_key UNIQUE (physical_media_id, track_index, mp3_id)
);

COMMENT ON TABLE public.vinyl_track_matches IS
  'Review decisions for vinyl tracks against local files. Same row semantics as track_matches.';
COMMENT ON COLUMN public.vinyl_track_matches.track_index IS
  'Index of the entry in physical_media.tracklist, counted before side headings are skipped.';
COMMENT ON COLUMN public.vinyl_track_matches.track_position IS
  'Copy of the tracklist entry''s position, for display.';
COMMENT ON COLUMN public.vinyl_track_matches.track_title IS
  'Copy of the tracklist entry''s title, for display and to spot a changed tracklist.';
COMMENT ON COLUMN public.vinyl_track_matches.mp3_id IS
  'local_mp3s.id of the candidate. NULL with is_confirmed = true means confirmed missing: no local copy exists.';
COMMENT ON COLUMN public.vinyl_track_matches.is_confirmed IS
  'true = confirmed match (or confirmed missing when mp3_id IS NULL), false = rejected candidate, null = engine suggestion not yet reviewed.';
COMMENT ON COLUMN public.vinyl_track_matches.match_method IS
  'Free text. Convention: tier1_exact, tier2_core, tier3_fuzzy, manual.';
COMMENT ON COLUMN public.vinyl_track_matches.matched_at IS
  'When the row was created.';
COMMENT ON COLUMN public.vinyl_track_matches.reviewed_at IS
  'When a person last confirmed or rejected this row. NULL if never reviewed.';
COMMENT ON COLUMN public.vinyl_track_matches.failure_category IS
  'Why the engine got this wrong. Same vocabulary as FailureCategory in src/services/__tests__/fixtures/eval-types.ts.';
COMMENT ON COLUMN public.vinyl_track_matches.source IS
  'Who created the row: engine or human.';

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

-- At most one confirmed outcome (match or confirmed missing) per vinyl track.
CREATE UNIQUE INDEX vinyl_track_matches_one_confirmed_per_track
  ON public.vinyl_track_matches (physical_media_id, track_index)
  WHERE is_confirmed = true;

-- Postgres doesn't index FK columns, and every local_mp3s delete cascades into this table.
CREATE INDEX vinyl_track_matches_mp3_id_idx
  ON public.vinyl_track_matches (mp3_id);

-- ---------------------------------------------------------------------------
-- RLS: a person reads and writes rows only for their own records and their own files.
-- ---------------------------------------------------------------------------

ALTER TABLE public.vinyl_track_matches ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own vinyl track matches"
ON public.vinyl_track_matches
FOR SELECT
USING (
  physical_media_id IN (SELECT id FROM public.physical_media WHERE user_id = auth.uid())
);

CREATE POLICY "Users can create their own vinyl track matches"
ON public.vinyl_track_matches
FOR INSERT
WITH CHECK (
  physical_media_id IN (SELECT id FROM public.physical_media WHERE user_id = auth.uid())
  AND (
    mp3_id IS NULL
    OR mp3_id IN (SELECT id FROM public.local_mp3s WHERE user_id = auth.uid())
  )
);

-- An explicit WITH CHECK: without one Postgres reuses USING, which doesn't check mp3_id, so
-- an update could point a row at another user's file (see MAK-153).
CREATE POLICY "Users can update their own vinyl track matches"
ON public.vinyl_track_matches
FOR UPDATE
USING (
  physical_media_id IN (SELECT id FROM public.physical_media WHERE user_id = auth.uid())
)
WITH CHECK (
  physical_media_id IN (SELECT id FROM public.physical_media WHERE user_id = auth.uid())
  AND (
    mp3_id IS NULL
    OR mp3_id IN (SELECT id FROM public.local_mp3s WHERE user_id = auth.uid())
  )
);

CREATE POLICY "Users can delete their own vinyl track matches"
ON public.vinyl_track_matches
FOR DELETE
USING (
  physical_media_id IN (SELECT id FROM public.physical_media WHERE user_id = auth.uid())
);
