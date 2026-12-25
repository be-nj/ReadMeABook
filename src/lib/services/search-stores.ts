/**
 * Component: Search Over Several Audible Stores
 * Documentation: documentation/integrations/audible.md
 */

import { getAudibleService, type AudibleSearchResult } from '@/lib/integrations/audible.service';
import type { AudibleRegion } from '@/lib/types/audible';

type SearchOptions = Omit<NonNullable<Parameters<ReturnType<typeof getAudibleService>['search']>[2]>, 'quick'>;

export type StoreSearchResult = AudibleSearchResult & { region: AudibleRegion };

/**
 * Search the stores in parallel (undefined = the global one). A store that does not answer holds the
 * others back for a few seconds only and comes back `failed`. When none answers there is nothing to
 * show yet, so all get the patient search a single store always gets.
 */
export async function searchStores(
  stores: ReadonlyArray<AudibleRegion | undefined>,
  query: string,
  page: number,
  options: SearchOptions,
): Promise<StoreSearchResult[]> {
  const searchAll = (quick: boolean) => Promise.all(
    stores.map(async (store) => {
      const service = getAudibleService(store);
      const result = await service.search(query, page, quick ? { ...options, quick } : options);
      return { ...result, region: store ?? service.getRegion() };
    }),
  );

  if (stores.length <= 1) return searchAll(false);
  const results = await searchAll(true);
  return results.every((r) => r.failed) ? searchAll(false) : results;
}
