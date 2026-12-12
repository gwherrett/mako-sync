-- MAK-235: local_mp3s.hash is unique per user, not across all users (step 2 of 2).
--
-- Apply only after the MAK-235 scanner is deployed: the scanner before it upserts with
-- onConflict 'hash', which needs this constraint. Step 1
-- (migrations/20261206000001_local_mp3s_hash_unique_per_user.sql) added UNIQUE (user_id, hash).
--
-- This file sits outside supabase/migrations so that `supabase db push` can't apply it before
-- the deploy. Once it has been applied, move it into supabase/migrations to keep the history
-- complete.

ALTER TABLE public.local_mp3s
  DROP CONSTRAINT IF EXISTS unique_mp3_hash;
