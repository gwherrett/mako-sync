-- Fix Supabase advisor error 0010 (security_definer_view) on
-- public.v_effective_discogs_term_map.
--
-- The view was created in 20260428000000_discogs_genre_mapping.sql (and
-- recreated in 20260608000000_add_soundtrack_super_genre.sql) without
-- security_invoker, so it ran with its owner's rights and skipped row-level
-- security on discogs_term_map_base and discogs_genre_map_overrides.
--
-- With security_invoker the caller's RLS applies. Signed-in users still see
-- every base term ("read discogs term base" policy) and only their own
-- overrides, so the discogs-genre-mapping edge function gets the same rows.
-- Signed-out (anon) callers no longer get the base term map through the view.
-- Matches the earlier fix for v_effective_spotify_genre_map.

ALTER VIEW public.v_effective_discogs_term_map SET (security_invoker = true);
