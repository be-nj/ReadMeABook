/**
 * Component: Book Search Context (multi-region)
 * Documentation: documentation/integrations/audible.md
 *
 * Runtime and language settings (ranking stop words, Anna's Archive language) for a release search.
 * ASINs are store-specific, so they come from the book's own store: its shelf's or the one it was
 * found in, not from the global `audible.region`.
 */

import { getAudibleService } from '@/lib/integrations/audible.service';
import { getLanguageForRegion, type LanguageConfig } from '@/lib/constants/language-config';
import { getConfigService, type Shelf } from '@/lib/services/config.service';
import { AUDIBLE_REGIONS, type AudibleRegion } from '@/lib/types/audible';
import { allShelfRegions, asAudibleRegion, shelfRegions } from '@/lib/utils/shelf-regions';

export interface SearchedBook {
  asin?: string | null;
  /** Store the ASIN was found in, when known (untrusted) */
  region?: string | null;
  /** The book's saved shelf */
  shelfLibraryId?: string | null;
}

async function storesFor(book: SearchedBook) {
  const config = getConfigService();
  const globalRegion = (await config.getAudibleRegion()) as AudibleRegion;
  let shelves: Shelf[] = [];
  try {
    shelves = (await config.getShelves()) ?? [];
  } catch {
    // Shelves are optional here: the global store is used
  }
  const shelf = book.shelfLibraryId ? shelves.find((s) => s.libraryId === book.shelfLibraryId) : undefined;
  const ownStores = shelf ? shelfRegions(shelf) : [];
  const foundIn = asAudibleRegion(book.region);
  return {
    globalRegion,
    /** Sets the language: the shelf's home store, else the store the book was found in */
    languageRegion: ownStores[0] ?? foundIn,
    lookupOrder: [...new Set([...(foundIn ? [foundIn] : []), ...ownStores, globalRegion, ...allShelfRegions(shelves)])],
  };
}

/** The first store that knows the book's runtime; best effort (getRuntime answers null on errors) */
async function findRuntime(asin: string | null | undefined, regions: AudibleRegion[]) {
  if (!asin) return null;
  for (const region of regions) {
    try {
      const minutes = await getAudibleService(region).getRuntime(asin);
      if (minutes) return { minutes, region };
    } catch {
      // Try the next store
    }
  }
  return null;
}

/** Runtime (when any store lists it) and language settings for an audiobook search */
export async function getBookSearchContext(book: SearchedBook): Promise<{ durationMinutes?: number; langConfig: LanguageConfig }> {
  const { globalRegion, languageRegion, lookupOrder } = await storesFor(book);
  const runtime = await findRuntime(book.asin, lookupOrder);
  return {
    durationMinutes: runtime?.minutes,
    langConfig: getLanguageForRegion(languageRegion ?? runtime?.region ?? globalRegion),
  };
}

/** Language settings alone (ebook searches). Stores are asked only when neither shelf nor store is known and the shelves differ in language. */
export async function getBookLanguageConfig(book: SearchedBook): Promise<LanguageConfig> {
  const { globalRegion, languageRegion, lookupOrder } = await storesFor(book);
  if (languageRegion) return getLanguageForRegion(languageRegion);
  const languages = new Set(lookupOrder.map((region) => AUDIBLE_REGIONS[region]?.language));
  const answered = languages.size > 1 ? await findRuntime(book.asin, lookupOrder) : null;
  return getLanguageForRegion(answered?.region ?? globalRegion);
}
