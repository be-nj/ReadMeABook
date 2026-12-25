/**
 * Component: BookDate Library Selection Tests ("Recommend from")
 * Documentation: documentation/features/bookdate.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const config = vi.hoisted(() => ({
  getBackendMode: vi.fn(), getAudiobookshelfLibraryIds: vi.fn(), getPlexConfig: vi.fn(), getShelves: vi.fn(), get: vi.fn(),
}));
const stores = vi.hoisted(() => ({ search: vi.fn(), details: vi.fn(), pinned: [] as string[] }));
const names = vi.hoisted(() => vi.fn());
const ai = vi.hoisted(() => ({ buildAIPrompt: vi.fn(), callAI: vi.fn(), matchToAudnexus: vi.fn() }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => config }));
vi.mock('@/lib/services/shelf-labels', () => ({ fetchLibraryNames: names }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (req: { body?: unknown }, handler: (r: unknown) => unknown) => handler({ ...req, user: { id: 'user-1', role: 'user' } }),
}));
vi.mock('@/lib/integrations/audible.service', () => {
  const service = (region: string) => ({
    search: (query: string) => { stores.pinned.push(region); return stores.search(region, query); },
    getAudiobookDetails: (asin: string) => stores.details(region, asin),
  });
  return {
    AudibleService: class { constructor() { return service('global'); } },
    getAudibleService: service,
  };
});

const { bookDateRegions, currentBookDateLibrary } = await import('@/lib/bookdate/library-selection');
const { buildAIPrompt, getUserLibraryBooks, matchToAudnexus } = await import('@/lib/bookdate/helpers');

const row = (title: string) => ({ title, author: 'Author', narrator: null, plexGuid: title, plexRatingKey: null, userRating: null });
const usedLibraries = () => prismaMock.plexLibrary.findMany.mock.calls.map(([args]) => args.where.plexLibraryId.in);

beforeEach(() => {
  vi.clearAllMocks();
  stores.pinned.length = 0;
  config.getBackendMode.mockResolvedValue('audiobookshelf');
  config.getAudiobookshelfLibraryIds.mockResolvedValue(['en-lib', 'kids-lib']);
  config.getShelves.mockResolvedValue([{ libraryId: 'en-lib', regions: ['us', 'uk'] }, { libraryId: 'kids-lib', regions: ['de'] }]);
  prismaMock.user.findUnique.mockResolvedValue({ plexId: 'local-1', bookDateFavoriteBookIds: '["fav-1"]' });
  prismaMock.plexLibrary.findMany.mockResolvedValue([row('Any')]);
  prismaMock.bookDateSwipe.findMany.mockResolvedValue([]);
  prismaMock.audibleCache.findFirst.mockResolvedValue(null);
});

describe('selected library', () => {
  it('counts only while it is configured', async () => {
    expect(await currentBookDateLibrary('kids-lib')).toBe('kids-lib');
    expect(await currentBookDateLibrary('gone-lib')).toBeNull();
    expect(await currentBookDateLibrary(null)).toBeNull();
    config.getAudiobookshelfLibraryIds.mockRejectedValue(new Error('db down'));
    expect(await currentBookDateLibrary('kids-lib')).toBeNull();
  });

  it('on Plex is the one configured library', async () => {
    config.getBackendMode.mockResolvedValue('plex');
    config.getPlexConfig.mockResolvedValue({ libraryId: '7' });
    expect(await currentBookDateLibrary('7')).toBe('7');
    expect(await currentBookDateLibrary('kids-lib')).toBeNull();
  });

  it('narrows the books to it; none or a removed one reads every library', async () => {
    await getUserLibraryBooks('user-1', 'full', 'kids-lib');
    await getUserLibraryBooks('user-1', 'full', 'gone-lib');
    await getUserLibraryBooks('user-1', 'full');
    expect(usedLibraries()).toEqual([['kids-lib'], ['en-lib', 'kids-lib'], ['en-lib', 'kids-lib']]);
  });
});

describe('favorites', () => {
  it('in the selected library lead the prompt', async () => {
    const prompt = await buildAIPrompt('user-1', { libraryScope: 'favorites', libraryId: 'en-lib' });
    expect(prompt).toContain('handpicked these 1 books');
  });

  it('outside the selected library fall back to all its books, without the favorites instruction', async () => {
    prismaMock.plexLibrary.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row('Kids Book')]);
    const prompt = await buildAIPrompt('user-1', { libraryScope: 'favorites', libraryId: 'kids-lib' });
    expect(prompt).toContain('Kids Book');
    expect(prompt).not.toContain('handpicked');
    expect(usedLibraries()).toEqual([['kids-lib'], ['kids-lib']]);
  });
});

describe('matching recommendations', () => {
  const hit = (asin: string) => ({ results: [{ asin, title: 'Buch', author: 'Autorin' }] });

  it("searches the selected shelf's stores in order until one has the book", async () => {
    expect(await bookDateRegions('kids-lib')).toEqual(['de']);
    stores.search.mockImplementation(async (region: string) => (region === 'uk' ? hit('B0UK000001') : { results: [] }));
    stores.details.mockImplementation(async (region: string, asin: string) => ({ asin, title: `from ${region}`, author: 'Autorin' }));
    const match = await matchToAudnexus('Buch', 'Autorin', await bookDateRegions('en-lib'));
    expect(match).toMatchObject({ asin: 'B0UK000001', title: 'from uk' });
    expect(stores.pinned).toEqual(['us', 'uk']);
  });

  it('uses the global store without a selected shelf', async () => {
    expect(await bookDateRegions(null)).toBeUndefined();
    expect(await bookDateRegions('gone-lib')).toBeUndefined();
    stores.search.mockResolvedValue({ results: [] });
    expect(await matchToAudnexus('Buch', 'Autorin')).toBeNull();
    expect(stores.pinned).toEqual(['global']);
  });
});

describe('routes', () => {
  const user = { bookDateLibraryScope: 'full', bookDateLibraryId: 'gone-lib', bookDateFavoriteBookIds: null, bookDateCustomPrompt: null, bookDateOnboardingComplete: true };
  const put = async (body: unknown) => {
    const { PUT } = await import('@/app/api/bookdate/preferences/route');
    return PUT({ json: async () => body } as never);
  };

  it('GET preferences drops a removed library', async () => {
    prismaMock.user.findUnique.mockResolvedValue(user);
    const { GET } = await import('@/app/api/bookdate/preferences/route');
    expect((await (await GET({} as never)).json()).libraryId).toBeNull();
  });

  it('PUT preferences refuses an unknown library, saves a configured one and clears with null', async () => {
    prismaMock.user.update.mockResolvedValue(user);
    expect((await put({ libraryId: 'gone-lib' })).status).toBe(400);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect((await put({ libraryId: 'kids-lib' })).status).toBe(200);
    expect((await put({ libraryId: null })).status).toBe(200);
    expect(prismaMock.user.update.mock.calls.map(([args]) => args.data.bookDateLibraryId)).toEqual(['kids-lib', null]);
  });

  it('GET libraries lists the shelves with their names', async () => {
    names.mockResolvedValue({ 'kids-lib': 'Kids' });
    const { GET } = await import('@/app/api/bookdate/libraries/route');
    expect((await (await GET({} as never)).json()).libraries).toEqual([
      { libraryId: 'en-lib', name: 'en-lib' }, { libraryId: 'kids-lib', name: 'Kids' },
    ]);
  });
});

describe('both generating routes', () => {
  it.each([
    ['generate', async () => (await import('@/app/api/bookdate/generate/route')).POST({} as never)],
    ['recommendations', async () => (await import('@/app/api/bookdate/recommendations/route')).GET({} as never)],
  ])('%s passes the selected library and its stores', async (_name, call) => {
    vi.resetModules();
    vi.doMock('@/lib/bookdate/helpers', () => ({
      ...ai, isInLibrary: async () => false, isAlreadyRequested: async () => false, isAlreadySwiped: async () => false,
    }));
    prismaMock.bookDateRecommendation.findMany.mockResolvedValue([]);
    prismaMock.bookDateConfig.findFirst.mockResolvedValue({ isVerified: true, isEnabled: true, provider: 'openai', model: 'm', apiKey: 'k' });
    prismaMock.user.findUnique.mockResolvedValue({ bookDateLibraryScope: 'full', bookDateCustomPrompt: null, bookDateLibraryId: 'kids-lib' });
    ai.callAI.mockResolvedValue({ recommendations: [{ title: 'Buch', author: 'Autorin' }] });
    ai.matchToAudnexus.mockResolvedValue(null);
    await call();
    expect(ai.buildAIPrompt).toHaveBeenCalledWith('user-1', expect.objectContaining({ libraryId: 'kids-lib' }));
    expect(ai.matchToAudnexus).toHaveBeenCalledWith('Buch', 'Autorin', ['de']);
    vi.doUnmock('@/lib/bookdate/helpers');
  });
});

describe('changing "Recommend from"', () => {
  const put = async (before: string | null, body: object) => {
    const { PUT } = await import('@/app/api/bookdate/preferences/route');
    prismaMock.user.findUnique.mockResolvedValue({ bookDateLibraryId: before });
    prismaMock.user.update.mockImplementation(async ({ data }: { data: object }) => ({ bookDateLibraryId: before, ...data }));
    prismaMock.bookDateRecommendation.deleteMany.mockResolvedValue({ count: 2 });
    return PUT({ json: async () => body, text: async () => JSON.stringify(body) } as never);
  };

  it('discards the unswiped recommendations of the user, never swiped ones', async () => {
    expect((await put('en-lib', { libraryId: 'kids-lib' })).status).toBe(200);
    expect(prismaMock.bookDateRecommendation.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'user-1', swipes: { none: {} } } });
  });

  it.each([
    ['the same library', 'en-lib', { libraryId: 'en-lib' }],
    ['all libraries, as before', null, { libraryId: '' }],
    ['another setting', 'en-lib', { customPrompt: 'More poems' }],
  ])('keeps them for %s', async (_label, before, body) => {
    expect((await put(before, body)).status).toBe(200);
    expect(prismaMock.bookDateRecommendation.deleteMany).not.toHaveBeenCalled();
  });
});
