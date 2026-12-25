/**
 * Component: Book Search Context Tests (runtime and language of the book's own store)
 * Documentation: documentation/integrations/audible.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLanguageForRegion } from '@/lib/constants/language-config';

const config = vi.hoisted(() => ({ getAudibleRegion: vi.fn(), getShelves: vi.fn() }));
/** Store -> runtime it lists for the ASIN */
const runtimes = vi.hoisted(() => ({ value: {} as Record<string, number | Error> }));
const asked = vi.hoisted(() => [] as string[]);

vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => config }));
vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: (region: string) => ({
    getRuntime: async () => {
      asked.push(region);
      const value = runtimes.value[region];
      if (value instanceof Error) throw value;
      return value ?? null;
    },
  }),
}));

const { getBookLanguageConfig, getBookSearchContext } = await import('@/lib/services/book-search-context');

const EN = { libraryId: 'en-lib', regions: ['us', 'uk'] };
const DE = { libraryId: 'de-lib', regions: ['de'] };
const ASIN = 'B0CONTEXT1';

beforeEach(() => {
  vi.clearAllMocks();
  asked.length = 0;
  runtimes.value = {};
  config.getAudibleRegion.mockResolvedValue('us');
  config.getShelves.mockResolvedValue([EN, DE]);
});

describe('getBookSearchContext', () => {
  it("asks the shelf's store first and uses its language", async () => {
    runtimes.value = { de: 600 };
    const context = await getBookSearchContext({ asin: ASIN, shelfLibraryId: 'de-lib' });
    expect(context).toEqual({ durationMinutes: 600, langConfig: getLanguageForRegion('de') });
    expect(asked).toEqual(['de']);
  });

  it('starts with the store the book was found in; an unknown one is ignored', async () => {
    runtimes.value = { uk: 500 };
    expect((await getBookSearchContext({ asin: ASIN, region: 'uk' })).durationMinutes).toBe(500);
    expect(asked).toEqual(['uk']);
    asked.length = 0;
    await getBookSearchContext({ asin: ASIN, region: 'constructor' });
    expect(asked).toEqual(['us', 'uk']);
  });

  it('without shelf and store takes the language of the store that lists the book', async () => {
    runtimes.value = { us: new Error('offline'), de: 600 };
    const context = await getBookSearchContext({ asin: ASIN });
    expect(context).toEqual({ durationMinutes: 600, langConfig: getLanguageForRegion('de') });
    expect(asked).toEqual(['us', 'uk', 'de']);
  });

  it('falls back to the global store: nothing listed, no ASIN, unreadable shelves', async () => {
    expect(await getBookSearchContext({ asin: ASIN })).toEqual({ durationMinutes: undefined, langConfig: getLanguageForRegion('us') });
    asked.length = 0;
    config.getShelves.mockRejectedValue(new Error('db down'));
    expect((await getBookSearchContext({})).langConfig).toEqual(getLanguageForRegion('us'));
    expect(asked).toEqual([]);
  });
});

describe('getBookLanguageConfig', () => {
  it('needs no lookup for a known shelf or store, or when all shelves share a language', async () => {
    expect(await getBookLanguageConfig({ asin: ASIN, shelfLibraryId: 'de-lib' })).toEqual(getLanguageForRegion('de'));
    expect(await getBookLanguageConfig({ asin: ASIN, region: 'de' })).toEqual(getLanguageForRegion('de'));
    config.getShelves.mockResolvedValue([EN]);
    expect(await getBookLanguageConfig({ asin: ASIN })).toEqual(getLanguageForRegion('us'));
    expect(asked).toEqual([]);
  });

  it('asks the stores when the shelves differ in language', async () => {
    runtimes.value = { de: 600 };
    expect(await getBookLanguageConfig({ asin: ASIN })).toEqual(getLanguageForRegion('de'));
  });
});
