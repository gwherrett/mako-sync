-- MAK-235: local_mp3s.hash is unique per user, not across all users (step 1 of 2).
--
-- hash is now a hash of the audio only. Two users who own the same release, tagged
-- differently, get the same hash, where the old whole-file hash kept them apart. With a
-- global UNIQUE (hash), the second user's scan would conflict with the first user's row: the
-- upsert's UPDATE is refused by RLS and the whole scan fails.
--
-- The new scanner inserts with onConflict 'user_id,hash', which needs this constraint. The
-- existing rows already satisfy it, since a globally unique hash is also unique per user.
--
-- The old global constraint stays until the new scanner is live, because the old scanner
-- upserts with onConflict 'hash' and fails without it. It is dropped by
-- supabase/post-deploy/20261206000002_drop_global_local_mp3s_hash_unique.sql, applied after
-- the deploy.

ALTER TABLE public.local_mp3s
  ADD CONSTRAINT local_mp3s_user_id_hash_key UNIQUE (user_id, hash);
