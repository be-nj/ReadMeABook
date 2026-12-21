/**
 * Component: Audiobook Search API Route — region resolution
 * Documentation: documentation/integrations/audible.md
 *
 * Verifies that GET /api/audiobooks/search resolves the Audible region in the
 * order: explicit `region` param > primary shelf's region > global default,
 * and forwards the resolved region to getAudibleService(region).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const audibleServiceMock = vi.hoisted(() => ({
  search: vi.fn(),
  getRegion: vi.fn(() => 'de'),
}));
// Captures the region argument the route passes in.
const getAudibleServiceMock = vi.hoisted(() => vi.fn((_region?: string) => audibleServiceMock));
const getShelvesMock = vi.hoisted(() => vi.fn());
const currentUserMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: (region?: string) => getAudibleServiceMock(region),
}));

vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ getShelves: getShelvesMock }),
}));

// Pass-through dedup/works so the route reaches the response.
vi.mock('@/lib/utils/deduplicate-audiobooks', () => ({
  deduplicateAndCollectGroups: (books: any[]) => ({ books, groups: [] }),
}));
vi.mock('@/lib/services/works.service', () => ({
  persistDedupGroups: vi.fn().mockResolvedValue(undefined),
  collapseByExistingWorks: vi.fn(async (books: any[]) => books),
}));
vi.mock('@/lib/utils/audiobook-matcher', () => ({
  enrichAudiobooksWithMatches: vi.fn(async (books: any[]) => books),
}));
vi.mock('@/lib/utils/ignored-audiobooks', () => ({
  annotateWithIgnoreStatus: vi.fn(async (books: any[]) => books),
}));
vi.mock('@/lib/middleware/auth', () => ({
  getOptionalAuthUser: currentUserMock,
}));

async function callSearch(url: string) {
  const { GET } = await import('@/app/api/audiobooks/search/route');
  return GET({ nextUrl: new URL(url) } as any);
}

describe('Audiobooks search route — region resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentUserMock.mockResolvedValue(null);
    getShelvesMock.mockResolvedValue([]);
    audibleServiceMock.search.mockResolvedValue({
      query: 'q',
      results: [],
      totalResults: 0,
      page: 1,
      hasMore: false,
    });
  });

  it('uses an explicit, valid region param', async () => {
    await callSearch('http://app/api/audiobooks/search?q=test&region=de');
    expect(getAudibleServiceMock).toHaveBeenCalledWith('de');
  });

  it('falls back to the primary shelf region when no param is given', async () => {
    getShelvesMock.mockResolvedValue([
      { libraryId: 'l1', region: 'us', isPrimary: false },
      { libraryId: 'l2', region: 'uk', isPrimary: true },
    ]);
    await callSearch('http://app/api/audiobooks/search?q=test');
    expect(getAudibleServiceMock).toHaveBeenCalledWith('uk');
  });

  it('falls back to the first shelf when none is primary', async () => {
    getShelvesMock.mockResolvedValue([
      { libraryId: 'l1', region: 'de', isPrimary: false },
    ]);
    await callSearch('http://app/api/audiobooks/search?q=test');
    expect(getAudibleServiceMock).toHaveBeenCalledWith('de');
  });

  it('ignores an invalid region param and falls back to the shelf region', async () => {
    getShelvesMock.mockResolvedValue([
      { libraryId: 'l1', region: 'us', isPrimary: true },
    ]);
    await callSearch('http://app/api/audiobooks/search?q=test&region=not-a-region');
    expect(getAudibleServiceMock).toHaveBeenCalledWith('us');
  });

  it('uses the global default (undefined) when there are no shelves and no param', async () => {
    getShelvesMock.mockResolvedValue([]);
    await callSearch('http://app/api/audiobooks/search?q=test');
    expect(getAudibleServiceMock).toHaveBeenCalledWith(undefined);
  });

  it('uses the global default (undefined) when getShelves throws', async () => {
    getShelvesMock.mockRejectedValue(new Error('no config'));
    await callSearch('http://app/api/audiobooks/search?q=test');
    expect(getAudibleServiceMock).toHaveBeenCalledWith(undefined);
  });

  it('tags every result with the region it was searched in', async () => {
    audibleServiceMock.search.mockResolvedValue({
      query: 'q', results: [{ asin: 'A1', title: 'A' }, { asin: 'A2', title: 'B' }], totalResults: 2, page: 1, hasMore: false,
    });
    const response = await callSearch('http://app/api/audiobooks/search?q=test&region=uk');
    const payload = await response.json();
    expect(payload.results.map((r: any) => r.region)).toEqual(['uk', 'uk']);
  });

  it('tags results with the global region when nothing else resolves', async () => {
    audibleServiceMock.search.mockResolvedValue({
      query: 'q', results: [{ asin: 'A1', title: 'A' }], totalResults: 1, page: 1, hasMore: false,
    });
    const response = await callSearch('http://app/api/audiobooks/search?q=test');
    const payload = await response.json();
    expect(payload.results[0].region).toBe('de');
  });

  it('fans a shelf-scoped search out over the shelf region set and tags each result', async () => {
    getShelvesMock.mockResolvedValue([
      { libraryId: 'en-lib', regions: ['us', 'uk'], isPrimary: false },
      { libraryId: 'de-lib', regions: ['de'], isPrimary: true },
    ]);
    const perRegion: Record<string, any> = {
      us: { query: 'q', results: [{ asin: 'US1', title: 'A' }], totalResults: 1, page: 1, hasMore: false },
      uk: { query: 'q', results: [{ asin: 'UK1', title: 'B' }], totalResults: 1, page: 1, hasMore: true },
    };
    getAudibleServiceMock.mockImplementation((region?: string) => ({
      search: vi.fn().mockResolvedValue(perRegion[region as string]),
      getRegion: () => region,
    }) as any);

    const response = await callSearch('http://app/api/audiobooks/search?q=test&shelf=en-lib');
    const payload = await response.json();

    expect(getAudibleServiceMock).toHaveBeenCalledWith('us');
    expect(getAudibleServiceMock).toHaveBeenCalledWith('uk');
    expect(getAudibleServiceMock).not.toHaveBeenCalledWith('de');
    expect(payload.results.map((r: any) => [r.asin, r.region])).toEqual([['US1', 'us'], ['UK1', 'uk']]);
    expect(payload.hasMore).toBe(true);
    expect(payload.regions).toEqual(['us', 'uk']);
    expect(payload.shelf).toBe('en-lib');
  });

  it('passes the title/author/narrator filters to every store and adds up the hidden books', async () => {
    getShelvesMock.mockResolvedValue([{ libraryId: 'en-lib', regions: ['us', 'uk'], isPrimary: true }]);
    const search = vi.fn().mockResolvedValue({
      query: '', results: [], totalResults: 0, page: 1, hasMore: true, languageFilter: { language: 'en', hiddenCount: 4 },
    });
    getAudibleServiceMock.mockImplementation((region?: string) => ({ search, getRegion: () => region }) as any);

    const payload = await (await callSearch('http://app/api/audiobooks/search?author=Herbert')).json();

    expect(search.mock.calls).toEqual([['', 1, { filters: { author: 'Herbert' } }], ['', 1, { filters: { author: 'Herbert' } }]]);
    expect(payload).toMatchObject({ hiddenCount: 8, filterLanguage: 'English' });
  });

  it('ignores an unknown shelf param and uses the primary shelf', async () => {
    getShelvesMock.mockResolvedValue([
      { libraryId: 'en-lib', regions: ['us', 'uk'], isPrimary: false },
      { libraryId: 'de-lib', regions: ['de'], isPrimary: true },
    ]);
    await callSearch('http://app/api/audiobooks/search?q=test&shelf=nope');
    expect(getAudibleServiceMock).toHaveBeenCalledTimes(1);
    expect(getAudibleServiceMock).toHaveBeenCalledWith('de');
  });
});
