/**
 * Component: Audible Details Resolver (multi-region)
 * Documentation: documentation/integrations/audible.md
 *
 * Resolves per-ASIN details across Audible regions. ASINs are store-specific:
 * a search run in one region (per shelf language) yields ASINs that the
 * global-region service cannot resolve (Audnexus 404, catalog API stub). This
 * helper tries the preferred region first, then the global region, then every
 * distinct shelf region, and reports which region answered.
 */

import { getAudibleService, type AudibleAudiobook } from '@/lib/integrations/audible.service';
import { runDetailsLookup } from '@/lib/integrations/audible-details-lookup';
import { getConfigService } from '@/lib/services/config.service';
import { AUDIBLE_REGIONS, DEFAULT_AUDIBLE_REGION, type AudibleRegion } from '@/lib/types/audible';
import { allShelfRegions, asAudibleRegion, shelfRegions } from '@/lib/utils/shelf-regions';
import { searchStores } from '@/lib/services/search-stores';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('AudibleDetailsResolver');

export interface ResolvedAudiobookDetails {
  audiobook: AudibleAudiobook;
  /** Region that answered; undefined when the global (unpinned) service did. */
  region: AudibleRegion | undefined;
  /** HTML base URL of the answering region (for outbound links). */
  audibleBaseUrl: string;
}

/** Narrow an untrusted string to a known Audible region code. */
export function parseAudibleRegion(value: string | null | undefined): AudibleRegion | undefined {
  return asAudibleRegion(value);
}

/** Distinct, valid regions across all configured shelves (best-effort). */
async function getShelfRegions(): Promise<AudibleRegion[]> {
  try {
    return allShelfRegions(await getConfigService().getShelves());
  } catch {
    return [];
  }
}

/**
 * Fetch details for an ASIN, trying regions in order:
 * preferred (if given) → global service → each distinct shelf region (unless `askShelfStores: false`).
 * A store that does not know the book leads to the next one; one that does not answer ends the
 * lookup, which takes about 20 s at most (audible-details-lookup). Null: no store gave the book.
 */
export async function resolveAudiobookDetails(
  asin: string,
  preferredRegion?: AudibleRegion,
  options?: { fillSeries?: boolean },
  { askShelfStores = true }: { askShelfStores?: boolean } = {},
): Promise<ResolvedAudiobookDetails | null> {
  return runDetailsLookup((lookup) => askStores(lookup, askShelfStores, asin, preferredRegion, options));
}

async function askStores(
  lookup: { readonly storeDown: boolean },
  askShelfStores: boolean,
  asin: string,
  preferredRegion?: AudibleRegion,
  options?: { fillSeries?: boolean },
): Promise<ResolvedAudiobookDetails | null> {
  const tried = new Set<string>();

  const attempt = async (region: AudibleRegion | undefined): Promise<ResolvedAudiobookDetails | null> => {
    if (lookup.storeDown || (region && tried.has(region))) return null;
    const service = getAudibleService(region);
    const audiobook = options
      ? await service.getAudiobookDetails(asin, options)
      : await service.getAudiobookDetails(asin);
    // The global service only knows its region after its first call initialized it.
    // Region bookkeeping must never fail a successful fetch.
    let answered: AudibleRegion | undefined = region;
    if (!answered) {
      try {
        answered = service.getRegion();
      } catch {
        answered = undefined;
      }
    }
    if (answered) tried.add(answered);
    if (!audiobook) return null;
    const audibleBaseUrl = (answered && AUDIBLE_REGIONS[answered]?.baseUrl) || AUDIBLE_REGIONS[DEFAULT_AUDIBLE_REGION].baseUrl;
    return { audiobook, region, audibleBaseUrl };
  };

  if (preferredRegion) {
    const hit = await attempt(preferredRegion);
    if (hit) return hit;
  }

  const globalHit = await attempt(undefined);
  if (globalHit) return globalHit;

  for (const region of askShelfStores ? await getShelfRegions() : []) {
    const hit = await attempt(region);
    if (hit) {
      logger.info(`Resolved ${asin} via shelf region ${region} after global miss`);
      return hit;
    }
  }

  if (lookup.storeDown) logger.warn(`Details lookup for ${asin} ended: a store did not answer`);
  return null;
}

/** The stores of the chosen shelf, else of the primary one; [undefined] = the global store (no shelves) */
async function storesOfShelf(shelfId: string | undefined): Promise<Array<AudibleRegion | undefined>> {
  try {
    const shelves = await getConfigService().getShelves();
    const shelf = shelves.find((s) => s.libraryId === shelfId) ?? shelves.find((s) => s.isPrimary) ?? shelves[0];
    const regions = shelf ? shelfRegions(shelf) : [];
    return regions.length > 0 ? regions : [undefined];
  } catch {
    return [undefined];
  }
}

/**
 * Text search for files already on disk (bulk import), in any language, over one shelf's stores. Every
 * store's results alternate, the home store's first, so a short list holds books of all of them.
 */
export async function searchShelfStores(query: string, shelfId?: string): Promise<AudibleAudiobook[]> {
  const stores = await storesOfShelf(shelfId);
  const perStore = (await searchStores(stores, query, 1, { ignoreLanguageFilter: true })).map((r) => r.results);
  const merged = new Map<string, AudibleAudiobook>();
  for (let i = 0; i < Math.max(...perStore.map((results) => results.length)); i++) {
    for (const results of perStore) {
      if (results[i] && !merged.has(results[i].asin)) merged.set(results[i].asin, results[i]);
    }
  }
  return [...merged.values()];
}
