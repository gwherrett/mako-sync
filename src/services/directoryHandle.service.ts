/**
 * Directory Handle Service
 *
 * Manages persistent access to the slskd downloads folder using the
 * File System Access API. Stores the directory handle in IndexedDB
 * so permissions persist across sessions.
 *
 * Key features:
 * - Request read/write access to a directory
 * - Persist handle in IndexedDB for future sessions
 * - Verify permissions are still valid
 * - Recursively iterate files in the directory
 */

import { isSupportedAudioFile } from './fileScanner';
import { withTimeout } from '@/utils/promiseUtils';

const DB_NAME = 'mako-sync-fs';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const DOWNLOADS_KEY = 'slskd-downloads';

/**
 * Open the IndexedDB database
 */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
  });
}

/**
 * Check if File System Access API is supported
 */
export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/**
 * Store a directory handle in IndexedDB
 */
export async function storeDirectoryHandle(
  handle: FileSystemDirectoryHandle
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(handle, DOWNLOADS_KEY);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();

    tx.oncomplete = () => db.close();
  });
}

/**
 * Retrieve the stored directory handle from IndexedDB
 */
export async function getStoredDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(DOWNLOADS_KEY);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || null);

      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

/**
 * Clear the stored directory handle
 */
export async function clearStoredDirectoryHandle(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(DOWNLOADS_KEY);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();

    tx.oncomplete = () => db.close();
  });
}

/**
 * Verify we have read/write permission for a directory handle, asking if needed.
 * Returns true if permission is granted, false otherwise.
 *
 * Call this only from a click handler: `requestPermission` needs a user gesture,
 * and without one it can either throw or open a prompt that blocks until answered.
 */
export async function verifyPermission(
  handle: FileSystemDirectoryHandle,
  mode: 'read' | 'readwrite' = 'readwrite'
): Promise<boolean> {
  // Check current permission state
  const options: FileSystemHandlePermissionDescriptor = { mode };

  // @ts-expect-error - queryPermission is not in the standard types yet
  if ((await handle.queryPermission(options)) === 'granted') {
    return true;
  }

  // Request permission if not granted
  // @ts-expect-error - requestPermission is not in the standard types yet
  if ((await handle.requestPermission(options)) === 'granted') {
    return true;
  }

  return false;
}

/**
 * Request a directory from the user with read/write access
 * Stores the handle in IndexedDB for persistence
 */
export async function requestDirectoryAccess(): Promise<FileSystemDirectoryHandle | null> {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API is not supported in this browser');
  }

  try {
    const handle = await window.showDirectoryPicker!({
      id: 'slskd-downloads',
      mode: 'readwrite',
      startIn: 'downloads',
    });

    // Store for future sessions
    await storeDirectoryHandle(handle);

    return handle;
  } catch (error) {
    // User cancelled or error occurred
    if (error instanceof Error && error.name === 'AbortError') {
      return null; // User cancelled
    }
    throw error;
  }
}

/**
 * How long to wait for `queryPermission` on the saved folder. It normally answers
 * at once, but for a folder Chrome can't reach (deleted, moved, renamed, or on a
 * disconnected drive) it never settles, and neither does any other call on that handle.
 */
export const SAVED_FOLDER_CHECK_TIMEOUT_MS = 3000;

/**
 * A saved downloads folder and whether the browser still lets us use it.
 * - `granted`: ready to use.
 * - `prompt`: the browser has to ask again (it resets after a restart). Call
 *   `verifyPermission` from a click handler to show the prompt.
 * - `unreachable`: the browser didn't answer within `SAVED_FOLDER_CHECK_TIMEOUT_MS`.
 *   The folder has to be selected again.
 */
export interface SavedDownloadsDirectory {
  handle: FileSystemDirectoryHandle;
  permission: 'granted' | 'prompt' | 'unreachable';
}

/**
 * Load the saved downloads folder without asking for permission.
 *
 * Only `queryPermission` runs here, never `requestPermission`: on page load a
 * request can open a prompt that's easy to miss, and its promise stays pending
 * until someone answers it, which left the page stuck on "Checking for saved
 * folder access...". Returns null when no folder is saved or access was denied.
 */
export async function getSavedDownloadsDirectory(
  timeoutMs: number = SAVED_FOLDER_CHECK_TIMEOUT_MS
): Promise<SavedDownloadsDirectory | null> {
  const handle = await getStoredDirectoryHandle();
  if (!handle) return null;

  let state: PermissionState;
  try {
    state = await withTimeout<PermissionState>(
      // @ts-expect-error - queryPermission is not in the standard types yet
      handle.queryPermission({ mode: 'readwrite' }),
      timeoutMs,
      'Saved folder permission check timed out'
    );
  } catch (error) {
    console.warn(`Saved downloads folder "${handle.name}" is unreachable:`, error);
    return { handle, permission: 'unreachable' };
  }

  if (state === 'granted' || state === 'prompt') {
    return { handle, permission: state };
  }

  return null;
}

/**
 * File info with handle for writing
 */
export interface FileWithHandle {
  file: File;
  handle: FileSystemFileHandle;
  relativePath: string;
}

/**
 * Recursively get all supported audio files from a directory with their handles
 */
export async function getAllAudioFiles(
  dirHandle: FileSystemDirectoryHandle,
  basePath: string = ''
): Promise<FileWithHandle[]> {
  const files: FileWithHandle[] = [];

  for await (const entry of dirHandle.values()) {
    const entryPath = basePath ? `${basePath}/${entry.name}` : entry.name;

    if (entry.kind === 'directory') {
      // Recursively process subdirectories
      const subFiles = await getAllAudioFiles(
        entry as FileSystemDirectoryHandle,
        entryPath
      );
      files.push(...subFiles);
    } else if (entry.kind === 'file' && isSupportedAudioFile(entry.name)) {
      const fileHandle = entry as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      files.push({
        file,
        handle: fileHandle,
        relativePath: entryPath,
      });
    }
  }

  return files;
}

/** @deprecated Use getAllAudioFiles instead */
export const getAllMp3Files = getAllAudioFiles;

/**
 * Write data to a file using its handle
 */
export async function writeFileWithHandle(
  handle: FileSystemFileHandle,
  data: Blob
): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}
