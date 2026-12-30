/**
 * Component: Shelf Route Preview API Tests
 * Documentation: documentation/features/multi-library-prd.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const auth = vi.hoisted(() => ({ loggedIn: true }));
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (_req: unknown, handler: (r: unknown) => unknown) =>
    auth.loggedIn ? handler({ user: { id: 'user-1', role: 'user' } }) : new Response(null, { status: 401 }),
}));

const getShelvesMock = vi.hoisted(() => vi.fn());
const getConfigMock = vi.hoisted(() => vi.fn());
const getDetailsMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ getShelves: getShelvesMock, get: getConfigMock }),
}));
vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: () => ({ getAudiobookDetails: getDetailsMock, getRegion: () => 'us', getBaseUrl: () => 'https://www.audible.com' }),
}));

const SHELVES = [
  { libraryId: 'en-lib', language: 'en', audience: 'adult', region: 'us', mediaPath: '/m/en', isPrimary: true },
  { libraryId: 'de-lib', language: 'de', audience: 'adult', region: 'de', mediaPath: '/m/de', isPrimary: false },
];

async function callRoute(asin: string) {
  const { GET } = await import('@/app/api/audiobooks/[asin]/shelf-route/route');
  return GET({} as any, { params: Promise.resolve({ asin }) });
}

describe('GET /api/audiobooks/[asin]/shelf-route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.loggedIn = true;
    prismaMock.audiobook.findFirst.mockResolvedValue(null);
    getShelvesMock.mockResolvedValue(SHELVES);
    getDetailsMock.mockResolvedValue({ language: 'German', primaryGenres: ['Literatur & Belletristik'] });
    // ABS library-name fetch: no server configured -> labels fall back to ids.
    getConfigMock.mockResolvedValue(null);
  });

  it('resolves a German book to the German shelf and lists all shelves', async () => {
    const res = await callRoute('B00TEST001');
    const data = await res.json();

    expect(data.resolved.libraryId).toBe('de-lib');
    expect(data.language).toBe('de');
    expect(data.shelves).toHaveLength(2);
    expect(data.shelves.map((s: any) => s.libraryId)).toEqual(['en-lib', 'de-lib']);
    // No ABS server configured -> label falls back to libraryId.
    expect(data.shelves[0].label).toBe('en-lib');
  });

  it('returns labels from Audiobookshelf when reachable', async () => {
    getConfigMock.mockImplementation(async (key: string) => {
      if (key === 'audiobookshelf.server_url') return 'http://abs';
      if (key === 'audiobookshelf.api_token') return 'token';
      return null;
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ libraries: [{ id: 'en-lib', name: 'Audiobooks' }, { id: 'de-lib', name: 'Hörbücher' }] }),
    }));

    const data = await (await callRoute('B00TEST001')).json();
    expect(data.shelves.find((s: any) => s.libraryId === 'de-lib').label).toBe('Hörbücher');
    vi.unstubAllGlobals();
  });

  it('reports a reason and null resolved when no shelf matches the language', async () => {
    getDetailsMock.mockResolvedValue({ language: 'French', primaryGenres: [] });
    const data = await (await callRoute('B00TEST001')).json();
    expect(data.resolved).toBeNull();
    expect(data.reason).toBe('no-language-match');
  });

  it('returns empty shelves when none are configured', async () => {
    getShelvesMock.mockResolvedValue([]);
    const data = await (await callRoute('B00TEST001')).json();
    expect(data.shelves).toEqual([]);
    expect(data.resolved).toBeNull();
  });

  it('still resolves when Audnexus lookup fails (no language -> no match)', async () => {
    getDetailsMock.mockRejectedValue(new Error('audnexus down'));
    const data = await (await callRoute('B00TEST001')).json();
    // No language derived -> no language match, but the call succeeds.
    expect(data.resolved).toBeNull();
    expect(data.shelves).toHaveLength(2);
  });

  it('needs a login', async () => {
    auth.loggedIn = false;
    expect((await callRoute('B00TEST001')).status).toBe(401);
    expect(getShelvesMock).not.toHaveBeenCalled();
  });

  it('shows the shelf saved on the book, and ignores one that is no longer configured', async () => {
    prismaMock.audiobook.findFirst.mockResolvedValue({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en' });
    expect((await (await callRoute('B00TEST001')).json()).resolved).toEqual({ libraryId: 'en-lib' });
    prismaMock.audiobook.findFirst.mockResolvedValue({ shelfLibraryId: 'gone', shelfMediaPath: '/m/gone' });
    expect((await (await callRoute('B00TEST001')).json()).resolved).toEqual({ libraryId: 'de-lib' });
  });

  it('does not preselect a saved kids library for an adult book, unless its request is still open', async () => {
    getShelvesMock.mockResolvedValue([...SHELVES, { libraryId: 'kids-lib', language: 'de', audience: 'kids', region: 'de', mediaPath: '/m/kids', isPrimary: false }]);
    prismaMock.audiobook.findFirst.mockResolvedValue({ shelfLibraryId: 'kids-lib', shelfMediaPath: '/m/kids' });
    expect((await (await callRoute('B00TEST001')).json()).resolved).toEqual({ libraryId: 'de-lib' });
    prismaMock.request.findFirst.mockResolvedValue({ id: 'req-1' });
    expect((await (await callRoute('B00TEST001')).json()).resolved).toEqual({ libraryId: 'kids-lib' });
  });

  it('sends no server paths', async () => {
    expect(JSON.stringify(await (await callRoute('B00TEST001')).json())).not.toContain('/m/');
  });
});
