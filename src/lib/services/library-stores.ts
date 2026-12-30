/**
 * Component: Audible Stores of Every Library
 * Documentation: documentation/integrations/audible.md
 *
 * For searches without a library to scope them: reading lists and Discord /request.
 */

import { getAudibleService, type AudibleAudiobook } from '@/lib/integrations/audible.service';
import { pickSearchMatch, SINGLE_PICK_TITLE_SHARE } from '@/lib/integrations/audible-language-filter';
import { matchShare } from '@/lib/integrations/audible-series-rank';
import { getLanguageForRegion } from '@/lib/constants/language-config';
import { getConfigService } from '@/lib/services/config.service';
import { searchStores, type StoreSearchResult } from '@/lib/services/search-stores';
import type { AudibleRegion } from '@/lib/types/audible';
import { RMABLogger } from '@/lib/utils/logger';
import { allShelfRegions } from '@/lib/utils/shelf-regions';

const logger = RMABLogger.create('LibraryStores');

/** The global store (undefined), then every library's stores; only the global one when the settings can't be read */
async function everyStore(): Promise<Array<AudibleRegion | undefined>> {
  try {
    const config = getConfigService();
    const shelfStores = allShelfRegions(await config.getShelves());
    if (shelfStores.length === 0) return [undefined];
    const global = await config.getAudibleRegion();
    return [undefined, ...shelfStores.filter((store) => store !== global)];
  } catch {
    return [undefined];
  }
}

/** Results of every store, alternating, the global store's first; each ASIN once */
export async function searchEveryStore(query: string): Promise<{ results: AudibleAudiobook[]; hiddenCount: number }> {
  const perStore: StoreSearchResult[] = await searchStores(await everyStore(), query, 1, {});
  const merged = new Map<string, AudibleAudiobook>();
  for (let i = 0; i < Math.max(...perStore.map((r) => r.results.length)); i++) {
    for (const { results } of perStore) {
      if (results[i] && !merged.has(results[i].asin)) merged.set(results[i].asin, results[i]);
    }
  }
  return { results: [...merged.values()], hiddenCount: perStore.reduce((sum, r) => sum + (r.languageFilter?.hiddenCount ?? 0), 0) };
}

/** The wanted title's words (without a trailing "(Series, #1)") are in the found one, as for a single pick */
function hasTitle(found: AudibleAudiobook, wanted: string, store: AudibleRegion): boolean {
  const title = wanted.replace(/\s*\([^()]*\)\s*$/, '').trim() || wanted;
  return matchShare(`${found.title} ${found.subtitle ?? ''}`, title, getLanguageForRegion(store)) >= SINGLE_PICK_TITLE_SHARE;
}

/**
 * The book of another library's store when the global store's pick is missing or carries another title (a
 * translation listed under its own name). Stores are asked one after another; the first whose pick has the
 * wanted title wins. Without one, the global pick stays.
 */
export async function preferTitleMatch(
  globalPick: AudibleAudiobook | undefined,
  book: { title: string; author: string },
): Promise<AudibleAudiobook | undefined> {
  const others = (await everyStore()).filter((store) => store !== undefined);
  if (others.length === 0) return globalPick;
  if (globalPick && hasTitle(globalPick, book.title, await getConfigService().getAudibleRegion())) return globalPick;
  for (const store of others) {
    try {
      const pick = pickSearchMatch(await getAudibleService(store).search(`${book.title} ${book.author}`), book.title);
      if (pick && hasTitle(pick, book.title, store)) return pick;
    } catch (error) {
      logger.warn(`Search in the ${store} store failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return globalPick;
}
