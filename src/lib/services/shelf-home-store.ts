/**
 * Component: Home Store of a Library's Shelf
 * Documentation: documentation/features/multi-library-prd.md
 */

import { getConfigService } from './config.service';
import { shelfRegions } from '../utils/shelf-regions';
import type { AudibleRegion } from '../types/audible';

/** The first Audible store of the shelf bound to this library; undefined when it has none (configured region) */
export async function shelfHomeStore(libraryId: string): Promise<AudibleRegion | undefined> {
  try {
    const shelf = (await getConfigService().getShelves()).find((s) => s.libraryId === libraryId);
    return shelf ? shelfRegions(shelf)[0] : undefined;
  } catch {
    return undefined;
  }
}
