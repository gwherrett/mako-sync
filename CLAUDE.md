# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Mako-Sync is a web application built through an agentic development framework grounded in product requirements, automated quality validation, and enforceable coding guardrails. It helps music collectors identify gaps between their Spotify liked songs and local audio files (MP3, FLAC, M4A). Core features include Spotify library sync, local file scanning with metadata extraction, genre mapping/normalization, and missing tracks analysis.

## Commands

```bash
# Development
npm run dev              # Start Vite dev server on port 8080
npm run build            # Production build
npm run lint             # ESLint

# Testing
npx vitest run                    # Run all tests
npx vitest run --coverage         # Run with coverage (threshold: 80%)
npx vitest run src/services/__tests__/tokenPersistenceGateway.service.test.ts  # Single file
npx vitest run <pattern>          # Run by filename pattern
npm run eval:matching             # Run track matching eval suite (verbose)

# MediaMonkey add-on
npm run mm:package       # Build mediamonkey/dist/mako-clean.mmip (install in MM: Tools > Addons > Add)

# Agents framework (code validation)
npm run agents:validate  # Validate all agents
npm run agents:test      # Run agent tests (from agents/ dir)
npm run agents:fix       # Auto-fix violations
```

### Test locations
- `src/services/__tests__/` — service layer (in coverage scope)
- `src/utils/__tests__/` — utilities (in coverage scope)
- `src/hooks/__tests__/` — hook logic tests
- `src/components/__tests__/` — component logic tests

## Architecture

### Frontend Stack
- **React 18** with TypeScript, Vite, React Router
- **UI**: shadcn/ui components (in `src/components/ui/`), Tailwind CSS
- **State**: TanStack Query for server state, React Context for auth
- **Path alias**: `@/` maps to `src/`

### Backend
- **Supabase**: Auth, PostgreSQL database, Edge Functions, Vault (for OAuth tokens)
- **Edge Functions** (`supabase/functions/`):
  - `spotify-auth` - OAuth flow
  - `spotify-sync-liked` - Sync liked songs with progress tracking
  - `genre-mapping` - Fetch/export genre mappings
  - `ai-track-genre-suggest` - AI genre recommendations

### Key Database Tables
- `spotify_liked` - User's Spotify liked songs
- `local_mp3s` - Scanned local audio files with metadata *(name is historical; stores MP3, FLAC, and M4A)*
- `spotify_genre_map_base` / `spotify_genre_map_overrides` - Genre mappings
- `spotify_connections` - OAuth tokens (encrypted in vault)
- `sync_progress` - Tracks sync state for resume capability
- `physical_media` - Vinyl records from Discogs, with the saved `tracklist` (JSON) and the record's `super_genre`
- `track_matches` - Review Matches decisions for Spotify likes: one row per (`spotify_track_id`, `mp3_id`). `mp3_id` NULL with `is_confirmed = true` means confirmed missing
- `vinyl_track_matches` - The same decisions for record tracks, keyed by (`physical_media_id`, `track_index`), where `track_index` is the entry's place in the saved tracklist. A separate table so vinyl can't break Spotify decisions

### Key Services (`src/services/`)
- `normalization.service.ts` - Text normalization for track matching (critical for matching accuracy)
- `trackMatchingEngine.ts` - Core matching engine (3-tier: exact, core title, fuzzy). Track length (`local_mp3s.duration_seconds`, `spotify_liked.duration_ms`, a Discogs tracklist entry's `duration`) only chooses between files within a tier: a file within `LENGTH_AGREES_SECONDS` of the track ranks first. It never decides whether a track matches; a missing length changes nothing. Review flags a candidate more than `LENGTH_MISMATCH_SECONDS` off
- `trackMatching.service.ts` - Matching orchestration between Spotify and local files
- `metadataExtractor.ts` - Audio metadata extraction using music-metadata (MP3, FLAC, M4A); compatibility helpers for genres live in `src/utils/audioTags.ts`
- `crossSourcePairs.ts` - Songs in both Spotify and vinyl: same artist and same full title under the engine's exact key (a core-title match doesn't count). Marks rows **Also on vinyl / Also on Spotify**, applies one decision to both copies, and folds the pair into one Confirmed Missing CSV row and one slskd search. Decisions stay per source table
- `localScanPlan.ts` - Decides per file whether a local scan skips it, updates its row in place, or inserts it (see "Local File Identity" below)
- `spotifyAuthManager.service.ts` - Spotify connection management (singleton via `getInstance()`)
- `sessionCache.service.ts` - Auth session caching with timeouts
- `tokenPersistenceGateway.service.ts` - Guards queries against stale tokens after refresh events; tracks `sessionVerified` to skip redundant `setSession` calls on subsequent auth events (e.g. visibility-triggered SIGNED_IN)

### Eval Framework
Track matching accuracy is validated by an Eval suite (`src/services/__tests__/trackMatchingEval.test.ts`) with fixture-based test cases (`eval-cases.json`). The suite tracks false-negative rates and must never regress. Tighten `MAX_FALSE_NEGATIVE_RATE` as matching improves.

### Auth Flow
- Auth context: `src/contexts/NewAuthContext.tsx`
- Protected routes use `NewProtectedRoute` component
- Spotify OAuth handled via Edge Functions with PKCE flow
- Session validation with startup validator service

### Agents Framework (`agents/`)
Custom code validation framework for enforcing project patterns:
- `DebugAgent` - Pagination, timeouts, fetch wrapper rules
- `AuthAgent` - Auth context consolidation rules
- `CodeAgent` - Service layer, Supabase imports, edge function isolation

## Important Patterns

### Supabase Client Import
Always import from the integration path:
```typescript
import { supabase } from '@/integrations/supabase/client';
```

### Query Timeouts
Use `withTimeout` for database operations to prevent hangs (45+ seconds for edge functions with cold starts). Supabase `PostgrestFilterBuilder` is not a native `Promise` — call `.then(r => r)` to convert it before passing to `withTimeout`:
```typescript
import { withTimeout } from '@/utils/promiseUtils';
const result = await withTimeout(
  supabase.from('table').select('*').eq('user_id', id).then(r => r),
  60000,
  'Operation timed out'
);
```

### Batch Processing
For large data operations (6k+ files), batch inserts/updates to avoid timeouts:
```typescript
const DB_BATCH_SIZE = 100;
for (let i = 0; i < items.length; i += DB_BATCH_SIZE) {
  const batch = items.slice(i, i + DB_BATCH_SIZE);
  await supabase.from('table').upsert(batch);
}
```

### Normalization for Matching
Track matching relies on normalized metadata. The `NormalizationService` handles:
- Unicode normalization (NFKC)
- Case folding, accent removal
- Feature artist extraction ("feat.", "ft.")
- Mix/version extraction from parentheses

### Local File Identity
A `local_mp3s` row is identified by `hash`, a SHA-256 of the **audio only** (`src/utils/audioFingerprint.ts`), so a tag edit in MediaMonkey (including Mako Clean) keeps the row and its id. That matters because `track_matches.mp3_id` cascades on delete: a new row for a re-tagged file orphans its matches, and deleting the old row deletes them. `content_hash` (whole file) tells a rescan that the tags changed. Never key a row on `file_path`: it holds only the filename, and different files share names. Rows with `content_hash` NULL predate MAK-235 and are moved to the new fingerprints by the next scan.

### Concurrent DB Query Contention
Long-running scan operations (hash loading, batch upserts) compete with UI table queries on the same Supabase connection pool. When a scan starts, suppress in-flight UI queries by aborting their `AbortController` and skipping new fetches until the scan finishes. See `isScanInProgress` prop in `LocalTracksTable` and `onScanningChange` in `FileUploadScanner`.

### Auth Events During Long Operations
A tab visibility change triggers `_onVisibilityChanged` → `_recoverAndRefresh`, which emits `TOKEN_REFRESHED` then `SIGNED_IN` in sequence. The Supabase client's internal `setSession` lock (up to 1000ms) may still be held after `TOKEN_REFRESHED` fires. Listen for **both** events and wait for a settle window (1500ms from the last event) before issuing the next DB write:
```typescript
supabase.auth.onAuthStateChange((event) => {
  if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
    tokenRefreshSettledAt = Date.now() + 1500;
  }
});
```

## Environment Variables

### VITE_ prefix — public by design

Any variable prefixed with `VITE_` is compiled into the client-side JavaScript bundle and is **visible to anyone** who opens browser devtools or inspects the build output. This is intentional for the following vars:

| Variable | Why it's public |
|----------|----------------|
| `VITE_SUPABASE_URL` | Required by the Supabase JS client in the browser |
| `VITE_SUPABASE_ANON_KEY` / `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase anon key is designed to be public — security is enforced by RLS policies, not key secrecy |
| `VITE_SUPABASE_PROJECT_ID` | Derived from the URL; not a secret |
| `VITE_SPOTIFY_CLIENT_ID` | Required for PKCE OAuth flow initiated in the browser |

**Never add `VITE_` prefix to server-side-only secrets.** The following must never appear in the browser bundle:
- `SUPABASE_SERVICE_ROLE_KEY` — bypasses RLS; Edge Functions only
- `SPOTIFY_CLIENT_SECRET` — server-side token exchange only
- `DISCOGS_CONSUMER_SECRET` — server-side OAuth only
- `ANTHROPIC_API_KEY` — Edge Functions only

The pre-commit hook will block any staged file containing `VITE_` variable names that match secret patterns (`SERVICE_ROLE`, `CLIENT_SECRET`, `ANTHROPIC_API_KEY`). See `.env.example` for the full annotated variable list.

## Deployment

Hosted on **Vercel**. Merging to `main` deploys to production and also generates a unique preview URL for that commit.

`main` is protected: changes land through a pull request, which can't merge until the `test` check (`.github/workflows/test.yml`) and the `Vercel` check pass. The rule applies to admins too, so direct pushes to `main` are rejected.

**Edge Functions deploy themselves.** When a merge to `main` changes anything under `supabase/functions/`, `.github/workflows/deploy-edge-functions.yml` deploys them to Supabase project `bzzstdpfmyqttnzhgaoa`. Don't deploy them by hand after a merge. To check a deploy, look for that workflow's run on the merge commit (`gh run list --workflow deploy-edge-functions.yml`). To redeploy without a code change, run it from the Actions tab (`workflow_dispatch`). The workflow names each function, so a new function must be added to its list or it won't deploy. Database migrations are not deployed by this workflow.

Dependabot (`.github/dependabot.yml`) groups minor and patch bumps into one PR per ecosystem and opens each major bump as its own PR.

## Linear Workflow

| Stage | Linear Status |
|-------|--------------|
| Starting work | In Progress |
| Checking in preview / staging | In Review |
| Merged and confirmed | Done |

## Routes

- `/` - Main dashboard (protected)
- `/auth` - Login/signup
- `/genre-mapping` - Genre mapping management
- `/no-genre-tracks` - AI-assisted genre classification
- `/spotify-callback` - OAuth callback handler
- `/security` - Security settings

## Critical Patterns

See [AGENTS.md](AGENTS.md) for additional critical non-obvious patterns including:
- File System API browser limitations
- music-metadata result shapes (genre split, comment descriptors)
- Supabase 1000-row pagination limits
- SpotifyAuthManager singleton usage
- Session cache direct access requirements

## MediaMonkey Add-on (`mediamonkey/mako-clean/`)

**Mako Clean** runs Mako's cleanup rules inside MediaMonkey, and is Step 5 of the workflow: it writes the SuperGenre to Grouping on new downloads (the app's Downloads tab was removed in MAK-238). Select tracks, **Edit Tags > Mako: Clean selected tracks**, check the preview, then Apply. Apply also moves tracks that are inside the downloads folder: tracks whose first genre is SuperDJ to `C:\Supercrates\0_READY`, other mapped tracks to `C:\Supercollection\0_READY` (`src/core/destination.ts`; folders are add-on settings). It never overwrites a file, and tracks outside the downloads folder are never moved. It reads the genre map downloaded from Genre Tools (**Download for MediaMonkey**, the `genre-mapping` Edge Function's `?export=json`). Save it to `mediamonkey/genre-map/mako-genre-map.json`, which is gitignored, and point the add-on's genre map setting there. Save over that file when you download the map again. Chrome names a repeat download `mako-genre-map (1).json`, and the add-on would keep reading the old file.

- `src/core/` is pure TypeScript (rule runner, rules, map parsing), tested by vitest like `src/`. Each rule is a function: track fields in, proposed changes out.
- `src/actions_add.ts` is the only code that touches MediaMonkey objects. `npm run mm:package` bundles it into one IIFE `actions_add.js`, because MediaMonkey appends it to its own `actions.js` as a plain script.
- `dialogs/` and `config.js` are plain JavaScript in MediaMonkey's dialog format (global `init(params)`, `modalResult`).
- Grouping uses `matchGenre` from `src/utils/superGenreMapping.ts`, which the add-on bundles. It maps the first genre only, by exact match or spelling variant. A partial match is listed for the user, never written. `python/audit_downloads.py` follows the same rules. The shared cases in `src/services/__tests__/fixtures/genre-mapping-cases.json` run against the function and the add-on rule.
- Packaged files must be plain ASCII; the packaging script fails otherwise.
- Take MediaMonkey API names from [docs/reference/mediamonkey-5.md](docs/reference/mediamonkey-5.md) or MediaMonkey's own sources, never guess them.

## Python Utilities (`python/`)

Standalone Python scripts for batch MP3 metadata operations using the **Mutagen** library. All new metadata/tag scripts should be created here.

**Conventions:**
- Dry-run by default, `--apply` flag to make changes
- Support both single-file and `--batch <directory>` modes
- Windows console encoding fix (`sys.stdout.reconfigure(encoding='utf-8')`)
- Only handle MP3 files (use Mutagen, not Kid3 CLI or other libraries for other formats). Exception: `mm5_db_report.py` reads MediaMonkey's database, not tags, so it covers every format

The Mako Clean add-on doesn't replace any of these scripts. It writes Grouping and moves downloads, which no script does.

**Existing scripts:**
- `mp3_metadata_demo.py` - Read/inspect MP3 metadata (EasyID3, ID3, MP3)
- `diagnose_comments.py` - Diagnose COMM frame conflicts (MediaMonkey vs Serato)
- `fix_comments.py` - Remove problematic COMM frames, preserve Songs-DB_Custom1
- `fix_album_artist.py` - Strip "Mixed By" prefix from Album Artist (TPE2) tags. The Mako Clean add-on has the same rule (`albumArtistMixedBy`), but it's turned off (MAK-200 was canceled), so this script is the only way to do it
- `audit_downloads.py` - Read-only report on tag problems in a downloads folder (blank or unmapped genre with `--genre-map <csv>`, "Mixed by", URLs, iTunNORM, ID3v1, track-number prefixes, low bitrate, Grouping already set, leftover Serato frames). No `--apply`; it never writes
- `mm5_db_report.py` - Read-only report from a MediaMonkey backup zip or a copy of `MM5.DB`: blank Grouping in Supercrates, Grouping that doesn't match its Supercrates folder, "Mixed by". It refuses the live database. No `--apply`

## Documentation

All documentation lives in the `docs/` folder. See [docs/README.md](docs/README.md) for the full navigation hub and documentation template.

**File naming**: lowercase with dashes (e.g., `setup-guide.md`).

**Key documentation:**
- [docs/mako-sync-overview.md](docs/mako-sync-overview.md) - Product overview and 5-step workflow
- [docs/architecture-mako-sync.md](docs/architecture-mako-sync.md) - System architecture
- [docs/reference/production-deployment.md](docs/reference/production-deployment.md) - Deployment and configuration

**Documentation locations:**

| Location | Purpose |
|----------|---------|
| Root (`README.md`, `CLAUDE.md`, `AGENTS.md`) | Short, high-signal entry points |
| `docs/` (root level) | Product vision and architecture |
| `docs/reference/` | Implementation guides, debugging, deployment |
| `docs/plans/` | Active feature implementation plans |
| `docs/agents/` | Validation framework documentation |
| `docs/archive/` | Historical docs (read-only, not maintained) |
| `agents/README.md` | Framework quick start (points to docs/agents/) |
