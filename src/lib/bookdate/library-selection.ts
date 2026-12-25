/**
 * Component: BookDate Library Selection ("Recommend from")
 * Documentation: documentation/features/bookdate.md
 *
 * A user's stored library id counts only while that library is configured; otherwise all are used.
 */

import { getConfigService } from '@/lib/services/config.service';
import type { AudibleRegion } from '@/lib/types/audible';
import { shelfRegions } from '@/lib/utils/shelf-regions';

/** Libraries BookDate can draw from: every shelf's (Audiobookshelf), or the one Plex library */
export async function getBookDateLibraryIds(): Promise<string[]> {
  const config = getConfigService();
  if ((await config.getBackendMode()) === 'audiobookshelf') return config.getAudiobookshelfLibraryIds();
  const { libraryId } = await config.getPlexConfig();
  return libraryId ? [libraryId] : [];
}

/** The stored selection while it is still configured, else null (all libraries); also null when it can't be checked */
export async function currentBookDateLibrary(selectedLibraryId: string | null | undefined): Promise<string | null> {
  if (!selectedLibraryId) return null;
  try {
    return (await getBookDateLibraryIds()).includes(selectedLibraryId) ? selectedLibraryId : null;
  } catch {
    return null;
  }
}

/** The selected shelf's Audible stores, home store first; undefined (global store) without a selected shelf */
export async function bookDateRegions(selectedLibraryId: string | null | undefined): Promise<AudibleRegion[] | undefined> {
  if (!selectedLibraryId) return undefined;
  try {
    const shelf = (await getConfigService().getShelves()).find((s) => s.libraryId === selectedLibraryId);
    const regions = shelf ? shelfRegions(shelf) : [];
    return regions.length > 0 ? regions : undefined;
  } catch {
    return undefined;
  }
}
