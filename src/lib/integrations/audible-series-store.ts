/**
 * Component: Audible Series Store
 * Documentation: documentation/integrations/audible.md
 *
 * Series ASINs are store-specific like book ASINs, so a series page is read from the store the series
 * came from. Without a known store: the global one, then each shelf store until one lists the series.
 */

import { scrapeSeriesPage } from './audible-series';
import { getConfigService } from '@/lib/services/config.service';
import type { AudibleRegion } from '@/lib/types/audible';
import { allShelfRegions } from '@/lib/utils/shelf-regions';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('Audible.SeriesStore');

type SeriesPage = NonNullable<Awaited<ReturnType<typeof scrapeSeriesPage>>>;

/** A store that does not know the series answers with an error or with an empty page */
function listsSeries(page: SeriesPage | null): boolean {
  return !!page && (page.bookCount > 0 || page.books.length > 0 || (page.rawCount ?? 0) > 0);
}

/**
 * One page of a series, `region` first when given. Later pages stay in the store that answered page 1:
 * pass the `region` of its result.
 */
export async function findSeriesPage(asin: string, page: number, region?: AudibleRegion): Promise<SeriesPage | null> {
  const first = await scrapeSeriesPage(asin, page, region);
  if (page > 1 || listsSeries(first)) return first;

  const tried = new Set<string | undefined>([region ?? first?.region]);
  let shelfStores: AudibleRegion[] = [];
  try {
    const config = getConfigService();
    shelfStores = [await config.getAudibleRegion(), ...allShelfRegions(await config.getShelves())];
  } catch {
    // No other store to try
  }
  if (!region) tried.add(shelfStores[0]); // the first try was the global store
  for (const store of shelfStores) {
    if (tried.has(store)) continue;
    tried.add(store);
    const result = await scrapeSeriesPage(asin, page, store);
    if (listsSeries(result)) {
      logger.info(`Series ${asin} found in the ${store} store`);
      return result;
    }
  }
  return first;
}
