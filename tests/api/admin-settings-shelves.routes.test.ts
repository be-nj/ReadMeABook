/**
 * Component: Admin Settings — Audiobookshelf shelves roundtrip
 * Documentation: documentation/testing.md
 *
 * Verifies that shelves saved via PUT /api/admin/settings/audiobookshelf are
 * read back identically by GET /api/admin/settings, and that a config without
 * stored shelves derives shelves from the legacy library_ids + media_dir.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const requireAuthMock = vi.hoisted(() => vi.fn());
const requireAdminMock = vi.hoisted(() => vi.fn());
const setManyMock = vi.hoisted(() => vi.fn());
const saved = vi.hoisted(() => ({ values: {} as Record<string, string> }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));

vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: requireAuthMock,
  requireAdmin: requireAdminMock,
}));

vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ setManyAtomic: setManyMock, get: async (key: string) => saved.values[key] ?? null }),
}));

// Build a request whose .json() resolves to the given body.
function jsonRequest(body: any) {
  return { json: async () => body } as any;
}

// Turn a captured save's updates array into the configMap GET will read.
function updatesToConfigRows(updates: Array<{ key: string; value: string }>) {
  return updates.map((u) => ({ key: u.key, value: u.value }));
}

describe('Admin settings — Audiobookshelf shelves roundtrip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAuthMock.mockImplementation((_req: any, handler: any) =>
      handler({ user: { id: 'admin-1', role: 'admin' } })
    );
    requireAdminMock.mockImplementation((_req: any, handler: any) => handler());
    setManyMock.mockResolvedValue(undefined);
    saved.values = {};
    prismaMock.user.count.mockResolvedValue(0);
  });

  it('round-trips configured shelves through PUT then GET', async () => {
    const shelves = [
      { libraryId: 'de-lib', language: 'de', audience: 'adult', region: 'de', mediaPath: '/data/media/audio/audiobooks', isPrimary: true },
      { libraryId: 'en-lib', language: 'en', audience: 'adult', region: 'us', mediaPath: '/data/media/audio/audiobooks-english', isPrimary: false },
      { libraryId: 'kids-lib', language: 'de', audience: 'kids', region: 'de', mediaPath: '/data/media/kids/audio/audiobooks', isPrimary: false },
    ];

    // --- PUT ---
    const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');
    const putRes = await PUT(jsonRequest({ serverUrl: 'http://abs', apiToken: 'token', shelves, triggerScanAfterImport: true }));
    expect(putRes.status).toBe(200);
    expect(setManyMock).toHaveBeenCalledTimes(1);

    const updates = setManyMock.mock.calls[0][0] as Array<{ key: string; value: string }>;
    const byKey = new Map(updates.map((u) => [u.key, u.value]));
    // Persisted shape: full shelves JSON (region set + home-store mirror) + legacy mirrors.
    const expectedStored = shelves.map((s) => ({ ...s, regions: [s.region] }));
    expect(JSON.parse(byKey.get('audiobookshelf.shelves') as string)).toEqual(expectedStored);
    expect(JSON.parse(byKey.get('audiobookshelf.library_ids') as string)).toEqual(['de-lib', 'en-lib', 'kids-lib']);
    expect(byKey.get('audiobookshelf.library_id')).toBe('de-lib'); // the primary

    // --- GET reads back exactly what PUT wrote ---
    prismaMock.configuration.findMany.mockResolvedValue(updatesToConfigRows(updates));
    const { GET } = await import('@/app/api/admin/settings/route');
    const getRes = await GET({} as any);
    expect(getRes.status).toBe(200);
    const settings = await getRes.json();

    expect(settings.audiobookshelf.shelves).toEqual(expectedStored);
    expect(settings.audiobookshelf.libraryIds).toEqual(['de-lib', 'en-lib', 'kids-lib']);
    expect(settings.audiobookshelf.libraryId).toBe('de-lib');
  });

  it('forces exactly one primary when none is marked', async () => {
    const shelves = [
      { libraryId: 'a', language: 'de', audience: 'adult', region: 'de', mediaPath: '/m/a', isPrimary: false },
      { libraryId: 'b', language: 'en', audience: 'adult', region: 'us', mediaPath: '/m/b', isPrimary: false },
    ];
    const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');
    await PUT(jsonRequest({ serverUrl: 'http://abs', apiToken: 'token', shelves }));

    const updates = setManyMock.mock.calls[0][0] as Array<{ key: string; value: string }>;
    const stored = JSON.parse(updates.find((u) => u.key === 'audiobookshelf.shelves')!.value);
    expect(stored.filter((s: any) => s.isPrimary)).toHaveLength(1);
    expect(stored[0].isPrimary).toBe(true);
  });

  it('PUT derives an empty shelf language from its Audible region', async () => {
    const shelves = [
      // language intentionally empty — region implies it.
      { libraryId: 'de-lib', language: '', audience: 'adult', region: 'de', mediaPath: '/m/de', isPrimary: true },
      { libraryId: 'en-lib', language: '', audience: 'adult', region: 'us', mediaPath: '/m/en', isPrimary: false },
    ];
    const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');
    await PUT(jsonRequest({ serverUrl: 'http://abs', apiToken: 'token', shelves }));

    const updates = setManyMock.mock.calls[0][0] as Array<{ key: string; value: string }>;
    const stored = JSON.parse(updates.find((u) => u.key === 'audiobookshelf.shelves')!.value);
    expect(stored.find((s: any) => s.libraryId === 'de-lib').language).toBe('de');
    expect(stored.find((s: any) => s.libraryId === 'en-lib').language).toBe('en');
  });

  it('GET derives an empty shelf language from its region', async () => {
    prismaMock.configuration.findMany.mockResolvedValue([
      {
        key: 'audiobookshelf.shelves',
        value: JSON.stringify([
          { libraryId: 'de-lib', language: '', audience: 'adult', region: 'de', mediaPath: '/m/de', isPrimary: true },
        ]),
      },
    ]);
    const { GET } = await import('@/app/api/admin/settings/route');
    const settings = await (await GET({} as any)).json();
    expect(settings.audiobookshelf.shelves[0].language).toBe('de');
  });

  it('GET derives shelves from legacy library_ids + media_dir when none are stored', async () => {
    prismaMock.configuration.findMany.mockResolvedValue([
      { key: 'audiobookshelf.library_ids', value: JSON.stringify(['l1', 'l2']) },
      { key: 'media_dir', value: '/data/media/audio/audiobooks' },
      { key: 'audible.region', value: 'us' },
    ]);

    const { GET } = await import('@/app/api/admin/settings/route');
    const settings = await (await GET({} as any)).json();

    expect(settings.audiobookshelf.shelves).toEqual([
      { libraryId: 'l1', region: 'us', regions: ['us'], language: 'en', audience: 'adult', mediaPath: '/data/media/audio/audiobooks', isPrimary: true },
      { libraryId: 'l2', region: 'us', regions: ['us'], language: 'en', audience: 'adult', mediaPath: '/data/media/audio/audiobooks', isPrimary: false },
    ]);
  });

  it('PUT keeps a shelf region set, mirrors the home store and derives the language from it', async () => {
    const shelves = [
      { libraryId: 'en-lib', language: '', audience: 'adult', regions: ['us', 'uk', 'nope'], mediaPath: '/m/en', isPrimary: true },
    ];
    const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');
    await PUT(jsonRequest({ serverUrl: 'http://abs', apiToken: 'token', shelves }));

    const updates = setManyMock.mock.calls[0][0] as Array<{ key: string; value: string }>;
    const stored = JSON.parse(updates.find((u) => u.key === 'audiobookshelf.shelves')!.value);
    expect(stored[0]).toMatchObject({ regions: ['us', 'uk'], region: 'us', language: 'en' });
  });

  const put = async (body: Record<string, unknown>) => {
    const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');
    const response = await PUT(jsonRequest({ serverUrl: 'http://abs', apiToken: 'token', ...body }));
    const updates = (setManyMock.mock.calls[0]?.[0] ?? []) as Array<{ key: string; value: string }>;
    const written = Object.fromEntries(updates.map((u) => [u.key.replace('audiobookshelf.', ''), u.value]));
    return { response, written, shelves: written.shelves ? JSON.parse(written.shelves) : undefined };
  };
  const shelf = (libraryId: string, over: Record<string, unknown> = {}) =>
    ({ libraryId, language: 'de', audience: 'kids', region: 'de', regions: ['de'], mediaPath: `/m/${libraryId}`, isPrimary: false, ...over });

  it.each([
    ['listed twice', [shelf('a'), shelf('a')], 'Library "a" is listed more than once'],
    ['without a folder', [shelf('a', { mediaPath: '  ' })], 'Library "a" needs a media output path'],
    ['with a relative folder', [shelf('a', { mediaPath: 'media' })], 'must be absolute'],
    ['on the filesystem root', [shelf('a', { mediaPath: '/' })], 'filesystem root'],
    ['in the download directory', [shelf('a', { mediaPath: '/downloads/' })], 'download directory'],
  ])('PUT refuses a library %s and saves nothing', async (_label, shelves, message) => {
    saved.values = { download_dir: '/downloads' };
    const { response } = await put({ shelves });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(setManyMock).not.toHaveBeenCalled();
  });

  it('PUT keeps only the first of several primaries and the language of the stores', async () => {
    const { shelves } = await put({ shelves: [shelf('a'), shelf('b', { isPrimary: true, language: 'en' }), shelf('c', { isPrimary: true })] });
    expect(shelves.map((s: { isPrimary: boolean }) => s.isPrimary)).toEqual([false, true, false]);
    expect(shelves[1].language).toBe('de');
  });

  describe('PUT from a client that knows no shelves', () => {
    beforeEach(() => {
      saved.values = { 'audiobookshelf.shelves': JSON.stringify([shelf('a', { isPrimary: true }), shelf('b')]), media_dir: '/media', 'audible.region': 'uk' };
    });

    it('keeps the shelves of the sent ids, adds new ones and moves the primary', async () => {
      const { shelves, written } = await put({ libraryIds: ['b', 'new'], libraryId: 'b' });
      expect(shelves).toEqual([
        shelf('b', { isPrimary: true }),
        { libraryId: 'new', language: 'en', audience: 'adult', region: 'uk', regions: ['uk'], mediaPath: '/media', isPrimary: false },
      ]);
      expect(written).toMatchObject({ library_ids: '["b","new"]', library_id: 'b' });
    });

    it('a known libraryId alone only moves the primary', async () => {
      expect((await put({ libraryId: 'b' })).shelves).toEqual([shelf('a'), shelf('b', { isPrimary: true })]);
    });

    it('without any id leaves the shelves alone', async () => {
      const { response, written } = await put({});
      expect(response.status).toBe(200);
      expect(Object.keys(written)).not.toEqual(expect.arrayContaining(['shelves']));
      expect(written.library_ids).toBeUndefined();
    });

    it('stores no shelves while none are configured: they are derived when read', async () => {
      saved.values = {};
      const { written } = await put({ libraryIds: ['a', 'b'], libraryId: 'b' });
      expect(written.shelves).toBeUndefined();
      expect(written).toMatchObject({ library_ids: '["b","a"]', library_id: 'b' });
    });
  });

  it('disconnecting clears the libraries and checks no shelf', async () => {
    const { response, written } = await put({ serverUrl: '', apiToken: '' });
    expect(response.status).toBe(200);
    expect(written).toMatchObject({ shelves: '[]', library_ids: '[]', library_id: '' });
  });
});
