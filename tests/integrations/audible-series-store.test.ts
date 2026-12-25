/**
 * Component: Audible Series Store Tests (which store a series page is read from)
 * Documentation: documentation/integrations/audible.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({ asked: [] as Array<string | undefined>, listing: new Set<string>(), global: 'us' }));
const getShelves = vi.hoisted(() => vi.fn());
vi.mock('@/lib/integrations/audible-series', () => ({
  scrapeSeriesPage: async (asin: string, page: number, store?: string) => {
    stores.asked.push(store);
    const region = store ?? stores.global;
    return stores.listing.has(region) ? { asin, page, region, bookCount: 3, books: [] } : null;
  },
}));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves, getAudibleRegion: async () => stores.global }) }));

const { findSeriesPage } = await import('@/lib/integrations/audible-series-store');

beforeEach(() => {
  stores.asked.length = 0;
  stores.listing = new Set(['de']);
  getShelves.mockResolvedValue([{ libraryId: 'en', regions: ['us', 'uk'] }, { libraryId: 'de', regions: ['de'] }]);
});

describe('findSeriesPage', () => {
  it('reads the store the book came from', async () => {
    expect(await findSeriesPage('B0SERIES01', 1, 'de')).toMatchObject({ region: 'de' });
    expect(stores.asked).toEqual(['de']);
  });

  it('without a store: the global one, then the shelf stores, each once', async () => {
    expect(await findSeriesPage('B0SERIES01', 1)).toMatchObject({ region: 'de' });
    expect(stores.asked).toEqual([undefined, 'uk', 'de']);
  });

  it('a later page stays in its store', async () => {
    expect(await findSeriesPage('B0SERIES01', 2, 'us')).toBeNull();
    expect(stores.asked).toEqual(['us']);
  });

  it('is null when no store lists the series, and without shelves asks the global store only', async () => {
    stores.listing.clear();
    expect(await findSeriesPage('B0SERIES01', 1, 'uk')).toBeNull();
    expect(stores.asked).toEqual(['uk', 'us', 'de']);
    stores.asked.length = 0;
    getShelves.mockResolvedValue([]);
    expect(await findSeriesPage('B0SERIES01', 1)).toBeNull();
    expect(stores.asked).toEqual([undefined]);
  });
});
