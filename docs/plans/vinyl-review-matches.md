# Vinyl Review Matches: one gap list across Spotify and vinyl

**Status:** Done. Every phase in [Phases](#phases) has landed, MAK-218 through MAK-227, then the mix work in MAK-239 to MAK-241 (MAK-237 also moved the Vinyl tab beside Spotify). Review Matches is one review flow for Spotify likes and the tracks on your records, with a Source filter, and the read-only Vinyl Gaps view is gone. "Current state" below describes the codebase before this project.
**Linear project:** [Vinyl Review Matches](https://linear.app/mako-sync/project/vinyl-review-matches-1420291bdc7f)
**Builds on:** [Manual Match Review](manual-match-review.md), which built the Spotify review flow and the `track_matches` table this plan mirrors.

---

## Goal

One gap list, wherever a track comes from. Review Matches shows every track you want locally, Spotify likes and the tracks on your records, in one review flow. That flow has the filters, **Load Review Queue**, auto-confirmed exact matches, Potential Matches, Review Queue, saved decisions with Undo, and Confirmed Missing actions that Spotify has today.

The source is a badge on each row and an optional filter (**All**, Spotify, Vinyl). It is not a mode you switch between.

## Current state (before this project)

Review Matches has three source buttons: **Spotify**, **Vinyl** and **Both** (`ReviewSource` in `src/components/ReviewMatches/ReviewMatches.tsx`, read from `?source=` in `src/pages/Index.tsx`, default `spotify`). Only Spotify uses the review flow. Vinyl shows the read-only Vinyl Gaps view. Both shows the Spotify flow with that view under it.

|  | Spotify | Vinyl today |
| -- | -- | -- |
| Filters | Supergenre (with SuperDJ) → Genre → Artist, Clear All | Supergenre only, no SuperDJ |
| Start | **Load Review Queue** button | Loads as soon as the source is picked |
| Exact matches | Auto-confirmed, saved, shown in a collapsed summary | Counted as found, not shown |
| Core-title and fuzzy matches | Potential Matches: Confirm, Reject and pick, Confirm Missing | Counted as found, never reviewed |
| No match | Review Queue: pick a file, or Confirm Missing | Listed as missing under the record, no actions |
| Decisions | Saved in `track_matches`, with an Undo toast | Nothing saved; worked out again on every load |
| Confirmed Missing | Artist → album groups, Export CSV, Push to slskd, Edit SuperGenre, Unlike, Undo | None |
| Matching code | Shared engine (`trackMatchingEngine.ts`) | Its own copy of the tier loop, in the Vinyl Gaps hook, `useVinylMissingTracks` and `TrackMatchingService.matchTracklistAgainstLocal()` |

The biggest gap is that vinyl counts every core-title and fuzzy match as found. Manual Match Review decided that only exact matches can skip review. On vinyl, a wrong fuzzy match hides a missing track.

### What the data shows

Checked on 2026-11-11 for the main account, and re-checked on 2026-12-11 where marked.

- 5,500 Spotify likes and about 7,000 vinyl tracks. 906 records, nearly all with a tracklist (2026-12-11). Vinyl is the bigger source, so an unfiltered load grows from 5,500 tracks to about 12,500.
- 118 tracklist entries have no position. They are Discogs side headings ("This Side", "Other Side") and index-track titles ("Medley"), across 58 records (2026-12-11). Pull sync didn't save Discogs' `type_`, so each one was listed as a missing track. MAK-219 fixes this.
- 4 records repeat a position, so position alone can't identify a vinyl track.
- 39 records are "Various" compilations. Only the record artist is saved, so their tracks will rarely get a candidate.
- Discogs pull sync is insert-only (`ignoreDuplicates`). Record ids and saved tracklists don't change after the first pull, so decisions can safely point at a record. Spotify needed MAK-152 for this; vinyl doesn't.
- About 304 songs are in both sources (rough SQL match on artist and title, ignoring bracketed text). About 280 have the same full title in both. At least 38 are different versions: the record has a remix or 12″ mix and Spotify has another, for example "Plastic Dreams (Original 12″ Mix)" against "Plastic Dreams".

---

## Decisions

### 1. Source is a filter, not a mode

**Chosen:** replace the Spotify / Vinyl / Both buttons with a source filter: **All**, Spotify, Vinyl. The default is All.

- `?source=spotify` and `?source=vinyl` keep working and set the filter. `?source=both` opens All. A missing `source` opens All, not Spotify as today.
- The filter sits with the other filters and is applied when you press **Load Review Queue**, like they are.

**Why:** what you want to know is "what am I missing locally", and that doesn't depend on where you heard the track. With a mode, the vinyl and Spotify gaps are two lists you have to check separately, and Both stacks one under the other. A filter gives one list and still lets you narrow it to one source.

### 2. Vinyl decisions live in a new `vinyl_track_matches` table

**Chosen:** a new table, separate from `track_matches`, with the same row semantics.

- `track_matches.spotify_track_id` is `NOT NULL`, with an `ON DELETE CASCADE` foreign key to `spotify_liked`. Widening that table for vinyl means a nullable key, a CHECK that exactly one source key is set, a second set of unique constraints, and rewritten RLS, all on the table that holds every Spotify decision.
- A separate table leaves Spotify decisions alone. Its RLS is one rule: the record belongs to the user.
- The combined queue reads both tables (decision 5 explains why decisions stay per source). Matching Eval Rework can read both through a view later.

Sketch for MAK-221:

| Column | Type | Notes |
| -- | -- | -- |
| `id` | uuid PK | `gen_random_uuid()` |
| `physical_media_id` | uuid NOT NULL | FK `physical_media(id)` ON DELETE CASCADE |
| `track_index` | integer NOT NULL | See decision 3 |
| `position` | text | Copy of the entry, for display |
| `title` | text NOT NULL | Copy of the entry, for display and to spot a changed tracklist |
| `mp3_id` | uuid NULL | FK `local_mp3s(id)` ON DELETE CASCADE. NULL with `is_confirmed = true` means confirmed missing |
| `match_confidence`, `match_method`, `is_confirmed`, `matched_at`, `reviewed_at`, `failure_category`, `notes`, `source` | | Same types, defaults and meaning as `track_matches` after MAK-153 (`is_confirmed`: true / false / null = confirmed / rejected / unreviewed) |

- Unique `(physical_media_id, track_index, mp3_id)`, a plain constraint so supabase-js can upsert on it (same reason as `track_matches`).
- Partial unique index: one confirmed row per `(physical_media_id, track_index)` where `is_confirmed = true`.
- Index on `mp3_id`, for the `local_mp3s` delete cascade.
- RLS: select, insert, update and delete when `physical_media_id` belongs to `auth.uid()`. Insert and update also check that `mp3_id` is NULL or belongs to `auth.uid()`.
- No `user_id` column, the same as `track_matches`. Ownership comes from the record.

**Why not one table:** Spotify decisions are the only review data there is, and they are working. A vinyl change shouldn't be able to break them.

### 3. A vinyl track is identified by record id + tracklist index

**Chosen:** `(physical_media_id, track_index)`, where `track_index` is the entry's index in the saved `tracklist` array, counted **before** side headings are skipped. Position and title are saved on the row too, for display.

- Position isn't unique: 4 records repeat one.
- Pull sync is insert-only, so a saved tracklist never changes and the index stays valid.
- Counting before headings are skipped means the index doesn't move if the rule for what counts as a heading changes. MAK-219 already carries it as `VinylFlatTrack.trackIndex`.
- If tracklists are ever re-fetched from Discogs (out of scope here), that change has to move decisions to the new indexes. The saved `title` lets it check that a row still points at the same entry.

### 4. Filters: shared Supergenre and Artist; Genre or Style depending on source

**Chosen:**

- **Supergenre (with SuperDJ) → Artist** works for every source filter. Vinyl records already have `physical_media.super_genre` from the Discogs genre map (MAK-134).
- **Genre** shows when the source filter is Spotify. **Style** shows when it's Vinyl. With All, neither shows.
- **Clear All** resets the source filter to All along with the rest.

**Why:** Spotify genres ("deep house") and Discogs styles ("Deep House", "Garage House") are different word lists from different taxonomies. One select mixing both would offer half its options for tracks they can never match. Supergenre is the level the two already share.

### 5. Songs in both sources: separate decisions, joined at the edges

**Chosen:**

- **Decisions stay per source track.** A Spotify like and a record track are never merged into one saved song.
- **"Same song" means** the same artist and the same full title after the engine's `normalize()` and `normalizeArtist()`. For vinyl the artist is the record artist. A core-title match doesn't count, so "Plastic Dreams (Original 12″ Mix)" and "Plastic Dreams" are different songs.
- **Rows show Also on vinyl or Also on Spotify** when the other source has the same song.
- **Push to slskd and Export CSV send the song once**, whichever copies are selected.
- **One extra click applies a decision to both copies** when they're the same song (for example "Confirm missing for both"). It writes one row to each table.

**Why:**

- At least 38 of about 304 pairs are different versions. Merging by song would let the original hide a missing remix.
- The two sources have different lifecycles. Unliking a Spotify track deletes its decisions (cascade from `spotify_liked`), but the record and its track stay.
- A pair that isn't spotted (a "feat." credit, a spelling difference) only means you decide or push that song twice. It never hides a gap.

### 6. A vinyl track can be Not wanted

**Chosen** (added 2026-12-12, after the first vinyl reviews): a third outcome for a vinyl track, next to matched and confirmed missing. A not-wanted track leaves the queue and is never in Confirmed Missing, the CSV export or the slskd push.

- Stored as a confirmed row with no file and `not_wanted = true` in `vinyl_track_matches` (MAK-239). It takes the one-confirmed-row-per-track slot, so a track can't be both matched and not wanted. Undo deletes the row.
- **Choose mixes** (MAK-240) decides a whole record at once: tick the mixes you want, and the rest of the record's tracks still to review are marked not wanted.
- Spotify rows can't be not wanted: a liked song is one you want.

**Why:** a 12″ is a bundle. It often holds 3 to 6 mixes of one song, and you want one or two. Before this, the only way out of the queue for a mix you didn't want was Confirm Missing, which put it on the download list. Example: 187 Lockdown, *Gunman*, where all four mixes share the core title `gunman` and were each offered the same local file.

---

## Phases

Each step keeps production working, as Review Matches UI 1–3 did. The combined flow goes in above Vinyl Gaps first, and Vinyl Gaps is removed last.

| Phase | Issue | What |
| -- | -- | -- |
| 0 Decide | [MAK-218](https://linear.app/mako-sync/issue/MAK-218) | This plan |
| 1 Inputs | [MAK-219](https://linear.app/mako-sync/issue/MAK-219) | Stop listing side headings as missing tracks (`isVinylTrack()`); pull sync saves `type_` |
| 1 Inputs | [MAK-220](https://linear.app/mako-sync/issue/MAK-220) | Match vinyl with the shared engine, keeping tier, similarity and candidate file. Replaces the three copies of the tier loop |
| 2 Data | [MAK-221](https://linear.app/mako-sync/issue/MAK-221) | `vinyl_track_matches` table (decisions 2 and 3) |
| 2 Data | [MAK-222](https://linear.app/mako-sync/issue/MAK-222) | Vinyl review service and hook, and a combined queue across sources |
| 3 UI | [MAK-223](https://linear.app/mako-sync/issue/MAK-223) | One review flow across sources (decisions 1 and 4). Measures the load time |
| 3 UI | [MAK-225](https://linear.app/mako-sync/issue/MAK-225) | Confirmed Missing across sources; Vinyl Gaps leaves the page |
| 3 UI | [MAK-226](https://linear.app/mako-sync/issue/MAK-226) | Songs that are in both sources (decision 5) |
| 4 Tidy | [MAK-224](https://linear.app/mako-sync/issue/MAK-224) | The Vinyl tab's detail panel uses the saved decisions |
| 4 Tidy | [MAK-227](https://linear.app/mako-sync/issue/MAK-227) | Remove the Vinyl Gaps view and the old vinyl gap code; update docs |
| 5 Mixes | [MAK-239](https://linear.app/mako-sync/issue/MAK-239) | Mark a vinyl track Not wanted (decision 6) |
| 5 Mixes | [MAK-240](https://linear.app/mako-sync/issue/MAK-240) | Choose mixes: decide a whole record in one step |
| 5 Mixes | [MAK-241](https://linear.app/mako-sync/issue/MAK-241) | Engine: rank core-title files by mix name, and suggest the next one after a reject |

```
MAK-218 ── MAK-221 ─┐
MAK-219 ── MAK-220 ─┴─ MAK-222 ─┬─ MAK-223 ── MAK-225 ── MAK-226 ─┬─ MAK-227
                                └─ MAK-224 ───────────────────────┘
```

## Risks

- **More to review at first.** Core-title and fuzzy vinyl matches stop counting as found, so the first load may queue a lot of potential matches.
- **Bigger loads.** An unfiltered All load is about 12,500 tracks, more than twice today's Spotify load, and auto-confirm writes more rows. MAK-223 measures the load time.
- **Engine switch changes counts.** The engine's fuzzy step can pick differently from the old vinyl loop. MAK-220 reports before and after numbers.
- **Compilations.** "Various" records will mostly land in the Review Queue with no candidate, and need picking by hand.
- **Matching songs across sources is rough.** See decision 5: a missed pair costs a second decision, never a hidden gap.
- **slskd push is changing.** slskd Reintegration ([MAK-215](https://linear.app/mako-sync/issue/MAK-215)) decides how a push adds tracks. This project uses whatever lands there.
- **Re-tagged files.** Since MAK-235, `local_mp3s.hash` covers the audio only, so a tag edit keeps the row and its matches. A file that is re-encoded or replaced still gets a new row, and the `mp3_id` cascade deletes its decisions in both tables.

## Out of scope

- Merging a Spotify like and a record track into one saved song (decision 5).
- **Edit SuperGenre** and **Unlike** on vinyl rows. Vinyl supergenres come from the Discogs genre map in Genre Tools, and a record has nothing to unlike.
- Saving per-track artists for compilations, saving index-track parts (`sub_tracks`), or re-fetching old tracklists from Discogs.
- The eval pipeline (Matching Eval Rework).
