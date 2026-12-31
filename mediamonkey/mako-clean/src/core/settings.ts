import { cleanPath } from './genreMap';
import type { MoveFolders } from './types';

/** Saved by config.js under makoClean_settings. Older versions saved only mapPath. */
export interface SavedSettings {
  mapPath?: string;
  downloadsFolder?: string;
  supercratesReady?: string;
  supercollectionReady?: string;
}

/** Keep in step with DEFAULTS in config.js, which can't import this file. */
export const DEFAULT_FOLDERS: MoveFolders = {
  downloads: 'C:\\Supercollection\\99_TO_BE_CLEANED\\Soulseek Downloads\\complete',
  supercrates: 'C:\\Supercrates\\0_READY',
  supercollection: 'C:\\Supercollection\\0_READY',
};

/** A folder never saved gets the default; one saved blank stays blank, which turns its moves off. */
export function moveFolders(saved: SavedSettings): MoveFolders {
  return {
    downloads: cleanPath(saved.downloadsFolder ?? DEFAULT_FOLDERS.downloads),
    supercrates: cleanPath(saved.supercratesReady ?? DEFAULT_FOLDERS.supercrates),
    supercollection: cleanPath(saved.supercollectionReady ?? DEFAULT_FOLDERS.supercollection),
  };
}
