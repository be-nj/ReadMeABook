/**
 * Component: Audible Stores of Every Library Tests
 * Documentation: documentation/integrations/audible.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({ getShelves: vi.fn(), getAudibleRegion: vi.fn(), get: vi.fn() }));
const search = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => config }));
vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: (region?: string) => ({ getRegion: () => region ?? 'us', search: (query: string) => search(region ?? 'global', query) }),
}));

const { preferTitleMatch, searchEveryStore } = await import('@/lib/services/library-stores');

const book = (asin: string, title: string) => ({ asin, title, author: 'Eva Beispiel' });
const answers = (byStore: Record<string, Array<ReturnType<typeof book>>>) =>
  search.mockImplementation(async (store: string) => ({ results: byStore[store] ?? [], totalResults: 0, page: 1, hasMore: false }));
const stores = () => search.mock.calls.map(([store]) => store);
const WANTED = { title: 'Der letzte Leuchtturm (Küste, #1)', author: 'Eva Beispiel' };
const ENGLISH = book('B0ENGLISH1', 'The Last Lighthouse');
const GERMAN = book('B0GERMAN01', 'Der letzte Leuchtturm');

beforeEach(() => {
  vi.clearAllMocks();
  config.getAudibleRegion.mockResolvedValue('us');
  config.getShelves.mockResolvedValue([{ regions: ['us', 'uk'] }, { regions: ['de'] }]);
});

describe('preferTitleMatch', () => {
  it('takes the edition with the wanted title from another store over a translation from the global one', async () => {
    answers({ de: [GERMAN] });
    expect(await preferTitleMatch(ENGLISH, WANTED)).toEqual(GERMAN);
    expect(stores()).toEqual(['uk', 'de']);
  });

  it('asks no other store when the global pick has the title, or without libraries', async () => {
    expect(await preferTitleMatch(GERMAN, WANTED)).toEqual(GERMAN);
    config.getShelves.mockResolvedValue([]);
    expect(await preferTitleMatch(ENGLISH, WANTED)).toEqual(ENGLISH);
    expect(search).not.toHaveBeenCalled();
  });

  it('keeps the global pick when no store has the title or one fails', async () => {
    answers({ de: [ENGLISH] });
    expect(await preferTitleMatch(ENGLISH, WANTED)).toEqual(ENGLISH);
    search.mockRejectedValue(new Error('timeout'));
    expect(await preferTitleMatch(undefined, WANTED)).toBeUndefined();
  });
});

describe('searchEveryStore', () => {
  it('alternates the stores, global first, and lists an ASIN once', async () => {
    answers({ global: [ENGLISH, book('B0SECOND01', 'Second')], uk: [ENGLISH], de: [GERMAN] });
    expect((await searchEveryStore('leuchtturm')).results.map((b) => b.asin)).toEqual(['B0ENGLISH1', 'B0GERMAN01', 'B0SECOND01']);
  });

  it('asks only the global store when the libraries cannot be read', async () => {
    config.getShelves.mockRejectedValue(new Error('db down'));
    answers({ global: [ENGLISH] });
    expect((await searchEveryStore('x')).results).toEqual([ENGLISH]);
    expect(stores()).toEqual(['global']);
  });
});
