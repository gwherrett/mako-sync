-- MAK-249: genres Mako Clean can't get right from spelling alone.
-- 'rhythm and blues' looked like 'blues', and 'electro house' like 'electro' (Dance).
INSERT INTO public.spotify_genre_map_base (spotify_genre, super_genre) VALUES
  ('rhythm and blues', 'Urban'),
  ('electro house', 'House')
ON CONFLICT (spotify_genre) DO UPDATE SET super_genre = EXCLUDED.super_genre;
