/**
 * slskd Integration Types
 *
 * Types for interacting with slskd REST API and managing configuration.
 * Configuration is stored in browser localStorage (not Supabase).
 */

/**
 * User's slskd configuration stored in localStorage
 */
export interface SlskdConfig {
  apiEndpoint: string;           // e.g., "http://localhost:5030"
  apiKey: string;                // slskd API key
  searchFormat: 'primary' | 'full';  // Search query format preference
  lastConnectionTest?: string;   // ISO timestamp
  connectionStatus: boolean;     // Last known connection status
}

/**
 * Request body for POST /api/v0/searches, which starts a search
 */
export interface SlskdSearchRequest {
  searchText: string;
}

/**
 * One flag of a search's state: the SearchStates [Flags] enum from Soulseek.NET.
 * See docs/reference/slskd.md, answer 3.
 */
export type SlskdSearchStateFlag =
  | 'None'
  | 'Requested'
  | 'Queued'
  | 'InProgress'
  | 'Completed'
  | 'Cancelled'
  | 'TimedOut'
  | 'ResponseLimitReached'
  | 'FileLimitReached'
  | 'Errored';

/**
 * A search as slskd returns it from GET and POST /api/v0/searches
 */
export interface SlskdSearchResponse {
  id: string;
  searchText: string;
  /**
   * Comma-separated SlskdSearchStateFlag names. One flag while the search waits or runs
   * ("Queued", "InProgress"), and Completed plus the reason once it ends
   * ("Completed, TimedOut", "Completed, Errored"). Read it with
   * SlskdClientService.searchStateFlags(), not ===.
   */
  state: string;
  isComplete?: boolean;
  responseCount?: number;
  fileCount?: number;
}

/**
 * Progress of a push, reported once per track
 */
export interface SlskdPushProgress {
  current: number;
  total: number;
  currentTrack: string;
}

/**
 * The part of GET /api/v0/application that Mako reads: the Soulseek server state.
 * Any API key role can call this endpoint (unlike /api/v0/server, which needs Administrator).
 */
export interface SlskdApplicationResponse {
  server?: {
    state?: string;          // Flags, e.g. "Connected, LoggedIn" or "Disconnected"
    isConnected?: boolean;
    isLoggedIn?: boolean;
  };
}

/**
 * Result of SlskdClientService.testConnection()
 *
 * - connected: slskd answered and is logged in to Soulseek, so pushes will work
 * - not-logged-in: slskd answered but isn't logged in to Soulseek, so searches return nothing
 * - unauthorized: slskd rejected the API key (401)
 * - unreachable: the request failed (slskd not running, Chrome blocked it) or took over 10s
 * - unexpected-response: something answered, but not the way slskd does
 */
export type SlskdConnectionResult =
  | { status: 'connected' }
  | { status: 'not-logged-in'; serverState: string | null }
  | { status: 'unauthorized' }
  | { status: 'unreachable'; reason: 'network' | 'timeout' }
  | { status: 'unexpected-response'; detail: string };

/**
 * Result of pushing tracks to slskd as searches
 */
export interface SlskdSyncResult {
  totalTracks: number;
  addedCount: number;
  skippedCount: number;
  failedCount: number;
  errors: SlskdSyncError[];
}

/**
 * Individual sync error
 */
export interface SlskdSyncError {
  track: string;
  error: string;
}

/**
 * Track to be synced to slskd
 */
export interface SlskdTrackToSync {
  id: string;
  title: string;
  artist: string;
  primary_artist?: string;
  album?: string | null;
}
