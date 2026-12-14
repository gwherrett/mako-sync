// Pure sync planning for discogs-pull-sync. No Deno or Supabase imports so
// vitest can test it (src/services/__tests__/discogsPullSyncPlan.test.ts).

/**
 * The fields of a Discogs collection item that planning needs. In the Discogs
 * collection API, `id` is the RELEASE id; `instance_id` identifies this copy
 * in the user's collection. Never use `id` as the instance id.
 */
export interface PlannableItem {
  id: number
  instance_id: number
  basic_information: { id: number }
}

/** A physical_media row that has no discogs_instance_id yet. */
export interface LegacyRow {
  id: string
  discogs_release_id: number | null
}

export interface LinkAction {
  rowId: string
  instanceId: number
}

export interface PullSyncPlan<T extends PlannableItem> {
  /** Existing rows to tag with the instance id they correspond to. */
  toLink: LinkAction[]
  /** Items with no existing row; these are enriched and inserted. */
  toInsert: T[]
}

/**
 * Decide what to do with each item in the user's Discogs collection:
 * - skip it if a row already carries its instance id
 * - otherwise link it to an unclaimed row of the same release that has no
 *   instance id (one row per copy, so two copies of a release link two rows)
 * - otherwise insert it
 */
export function planPullSync<T extends PlannableItem>(
  items: T[],
  existingInstanceIds: Set<number>,
  legacyRows: LegacyRow[],
): PullSyncPlan<T> {
  const unclaimedByRelease = new Map<number, string[]>()
  for (const row of legacyRows) {
    if (row.discogs_release_id == null) continue
    const ids = unclaimedByRelease.get(row.discogs_release_id) ?? []
    ids.push(row.id)
    unclaimedByRelease.set(row.discogs_release_id, ids)
  }

  const toLink: LinkAction[] = []
  const toInsert: T[] = []
  const seenInstanceIds = new Set<number>()

  for (const item of items) {
    if (existingInstanceIds.has(item.instance_id)) continue
    // Guard against the same instance appearing twice across pages
    if (seenInstanceIds.has(item.instance_id)) continue
    seenInstanceIds.add(item.instance_id)

    const releaseId = item.basic_information?.id ?? item.id
    const rowId = unclaimedByRelease.get(releaseId)?.shift()
    if (rowId) {
      toLink.push({ rowId, instanceId: item.instance_id })
    } else {
      toInsert.push(item)
    }
  }

  return { toLink, toInsert }
}

// ─── Tracklists ────────────────────────────────────────────────────────────

/** A tracklist entry as the Discogs release API returns it. */
export interface DiscogsTracklistEntry {
  position: string
  title: string
  duration?: string
  type_?: string
}

/**
 * A tracklist entry as physical_media.tracklist saves it. type_ is Discogs' 'track', 'heading'
 * (a side name) or 'index' (a medley title); the app skips entries that aren't tracks
 * (src/utils/vinylTracklist.ts). duration is Discogs' text, such as "6:32", or '' when Discogs
 * has none. An entry with no duration key was saved before MAK-243 and hasn't been fetched again.
 */
// A type alias, not an interface, so it is assignable to the app's Json type
export type SavedTracklistEntry = {
  position: string
  title: string
  duration: string
  type_: string | null
}

/**
 * A release's Discogs tracklist in the shape physical_media.tracklist saves. An empty one is
 * saved as null: with no first entry to hold a duration, it would always look unfetched.
 */
export function toSavedTracklist(tracklist: DiscogsTracklistEntry[] | undefined): SavedTracklistEntry[] | null {
  if (!tracklist?.length) return null
  return tracklist.map(t => ({
    position: t.position,
    title: t.title,
    duration: t.duration ?? '',
    type_: t.type_ ?? null,
  }))
}

/** A saved entry from before MAK-243, which may lack duration and type_. */
export interface StoredTracklistEntry {
  position?: string | null
  title?: string | null
  duration?: string | null
  type_?: string | null
  [key: string]: unknown
}

const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim() === (b ?? '').trim()

/**
 * The saved tracklist with each entry's length from the release's current Discogs tracklist.
 * Entries keep their order and count, because vinyl_track_matches keys a track on its index.
 * An entry takes the length of the Discogs entry at the same index when the position and title
 * agree, otherwise of the one Discogs entry with that position and title. When Discogs has
 * changed the tracklist and neither is found, the entry gets '' so it isn't fetched again.
 */
export function addDurations(
  saved: StoredTracklistEntry[],
  fetched: DiscogsTracklistEntry[],
): StoredTracklistEntry[] {
  const matches = (entry: StoredTracklistEntry, candidate: DiscogsTracklistEntry | undefined) =>
    candidate != null && sameText(entry.position, candidate.position) && sameText(entry.title, candidate.title)

  return saved.map((entry, index) => {
    const atIndex = fetched[index]
    const source = matches(entry, atIndex)
      ? atIndex
      : (() => {
          const found = fetched.filter(candidate => matches(entry, candidate))
          return found.length === 1 ? found[0] : undefined
        })()
    return { ...entry, duration: source?.duration ?? '' }
  })
}
