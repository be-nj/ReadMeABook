/**
 * Component: Import Store and Shelf Routing Tests (manual import, bulk import, BookDate)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * A book whose ASIN exists only in a shelf's store (not the configured one) is found, and an
 * import is filed into the chosen shelf, else the one matching the book.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const jobQueueMock = vi.hoisted(() => ({
  addOrganizeJob: vi.fn(async () => undefined), hasQueuedImport: vi.fn(async () => false),
  addSearchJob: vi.fn(async () => undefined), addNotificationJob: vi.fn(async () => undefined),
}));
const getShelvesMock = vi.hoisted(() => vi.fn());
const fsMock = vi.hoisted(() => ({ stat: vi.fn(), readdir: vi.fn(), realpath: vi.fn(async (p: string) => p) }));
/** store -> ASIN -> details; the global service is the `de` store */
const stores = vi.hoisted(() => ({ asked: [] as string[], books: {} as Record<string, Record<string, unknown>>, search: {} as Record<string, unknown[]> }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => {
  const asAdmin = (req: { user?: unknown }, handler: (r: unknown) => unknown) => {
    req.user = { id: 'admin-1', role: 'admin' };
    return handler(req);
  };
  return { requireAuth: asAdmin, requireAdmin: (_req: unknown, handler: () => unknown) => handler() };
});
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ get: async () => null, isAudiobookshelfMode: async () => true, getShelves: getShelvesMock, getAudibleRegion: async () => 'de' }),
}));
vi.mock('@/lib/utils/audiobook-matcher', () => ({ findPlexMatch: async () => null }));
vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: (region = 'de') => ({
    getRegion: () => region,
    getAudiobookDetails: async (asin: string) => { stores.asked.push(region); return stores.books[region]?.[asin] ?? null; },
    search: async () => ({ results: stores.search[region] ?? [] }),
  }),
}));
const discoverAudiobooks = vi.hoisted(() => vi.fn());
vi.mock('@/lib/utils/bulk-import-scanner', async (importOriginal) => ({ ...(await importOriginal<object>()), discoverAudiobooks }));
vi.mock('@/lib/services/audiobookshelf/api', () => ({ absRequest: async () => ({ libraries: [{ id: 'en-lib', name: 'English' }, { id: 'kids-lib', name: 'Children' }] }) }));
vi.mock('fs/promises', () => ({ default: fsMock, ...fsMock }));

const { BULK_IMPORT_REFUSAL } = await import('@/lib/constants/bulk-import');

const ASIN = 'B0STORE001';
const FOLDER = '/downloads/complete';
const SHELVES = [
  { libraryId: 'en-lib', language: 'en', audience: 'adult', region: 'us', regions: ['us', 'uk'], mediaPath: '/m/en', isPrimary: true },
  { libraryId: 'de-lib', language: 'de', audience: 'adult', region: 'de', regions: ['de'], mediaPath: '/m/de', isPrimary: false },
  { libraryId: 'kids-lib', language: 'de', audience: 'kids', region: 'de', regions: ['de'], mediaPath: '/m/kids', isPrimary: false },
];
const book = (language: string) => ({ asin: ASIN, title: 'Book', author: 'Author', language, primaryGenres: [], releaseDate: '2007-05-29', series: 'Series' });
const rows = new Map<string, Record<string, unknown>>();
const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const shelfUpdates = () => prismaMock.audiobook.update.mock.calls.map(([a]: [{ data: Record<string, unknown> }]) => a.data).filter((d: object) => 'shelfLibraryId' in d);

beforeEach(() => {
  vi.clearAllMocks();
  rows.clear();
  stores.asked = [];
  stores.books = { us: { [ASIN]: book('english') } };
  stores.search = {};
  getShelvesMock.mockResolvedValue(SHELVES);
  fsMock.stat.mockResolvedValue({ isDirectory: () => true, isFile: () => true, size: 1 });
  fsMock.readdir.mockResolvedValue([{ name: 'Book.m4b', isFile: () => true, isDirectory: () => false }]);
  prismaMock.configuration.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) => (
    where.key === 'download_dir' ? { value: '/downloads' } : where.key === 'audiobookshelf.shelves' ? { value: JSON.stringify(SHELVES) } : null));
  prismaMock.audiobook.findFirst.mockImplementation(async () => [...rows.values()][0] ?? null);
  prismaMock.audiobook.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null);
  prismaMock.audiobook.create.mockImplementation(async ({ data }: { data: object }) => {
    const row = { id: 'ab-1', shelfMediaPath: null, shelfLibraryId: null, ...data };
    rows.set('ab-1', row);
    return row;
  });
  prismaMock.audiobook.update.mockImplementation(async ({ data }: { data: object }) => ({ id: 'ab-1', ...data }));
  prismaMock.audibleCache.findUnique.mockResolvedValue(null);
  prismaMock.audiobook.findMany.mockResolvedValue([]);
  prismaMock.plexLibrary.findMany.mockResolvedValue([]);
  prismaMock.request.findMany.mockResolvedValue([]);
  prismaMock.request.findFirst.mockResolvedValue(null);
  prismaMock.request.create.mockResolvedValue({ id: 'req-1' });
});

describe('manual import', () => {
  const run = async (extra: object = {}) => {
    const { POST } = await import('@/app/api/admin/manual-import/route');
    return POST(post('/api/admin/manual-import', { asin: ASIN, folderPath: FOLDER, selectedFiles: ['Book.m4b'], ...extra }));
  };

  it('finds a book that only another shelf store has and files it there', async () => {
    expect((await run()).status).toBe(200);
    expect(stores.asked).toEqual(['de', 'us']);
    expect(prismaMock.audiobook.create).toHaveBeenCalledWith({ data: expect.objectContaining({ audibleAsin: ASIN, title: 'Book' }) });
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en' }]);
    expect(jobQueueMock.addOrganizeJob).toHaveBeenCalled();
  });

  it('asks the sent store first and uses the shelf chosen in the dialog', async () => {
    expect((await run({ region: 'us', shelfLibraryId: 'de-lib' })).status).toBe(200);
    expect(stores.asked).toEqual(['us']);
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'de-lib', shelfMediaPath: '/m/de' }]);
  });

  it('refuses a shelf for a younger audience before a request exists, unless forced', async () => {
    expect((await run({ shelfLibraryId: 'kids-lib' })).status).toBe(409);
    expect(prismaMock.request.create).not.toHaveBeenCalled();
    expect(jobQueueMock.addOrganizeJob).not.toHaveBeenCalled();
    expect(shelfUpdates()).toEqual([]);

    expect((await run({ shelfLibraryId: 'kids-lib', forceShelfOverride: true })).status).toBe(200);
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'kids-lib', shelfMediaPath: '/m/kids' }]);
  });

  it('files already in a kids library, or a kids library saved on the book, need the same confirmation', async () => {
    const inKidsFolder = { folderPath: '/m/kids/Book' };
    const refused = await run(inKidsFolder);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'UnsafeAudienceOverride' });
    expect(prismaMock.request.create).not.toHaveBeenCalled();

    expect((await run({ ...inKidsFolder, forceShelfOverride: true })).status).toBe(200);
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'kids-lib', shelfMediaPath: '/m/kids' }]);

    rows.set('ab-1', { ...rows.get('ab-1'), shelfLibraryId: 'kids-lib', shelfMediaPath: '/m/kids' });
    expect((await run()).status).toBe(409);
  });

  it('a children\'s book already in the kids library needs no confirmation', async () => {
    stores.books = { de: { [ASIN]: { ...book('german'), primaryGenres: ['Kinder-Hörbücher'] } } };
    expect((await run({ folderPath: '/m/kids/Book' })).status).toBe(200);
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'kids-lib', shelfMediaPath: '/m/kids' }]);
  });

  it('asks for a shelf when none matches the book, and takes the chosen one', async () => {
    stores.books = { us: { [ASIN]: book('french') } };
    const refused = await run();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'ShelfRequired' });
    expect(prismaMock.request.create).not.toHaveBeenCalled();
    expect((await run({ shelfLibraryId: 'en-lib' })).status).toBe(200);
  });

  it('still answers 404 when no store has the book', async () => {
    stores.books = {};
    expect((await run()).status).toBe(404);
    expect(stores.asked).toEqual(['de', 'us', 'uk']);
  });
});

describe('manual import preview', () => {
  const preview = async (extra: object = {}) => {
    const { POST } = await import('@/app/api/admin/manual-import/target/route');
    const response = await POST(post('/api/admin/manual-import/target', { asin: ASIN, folderPath: FOLDER, ...extra }));
    return { status: response.status, body: await response.json() };
  };

  it('names the library the import would use, and writes nothing', async () => {
    expect((await preview()).body).toEqual({ target: { kind: 'library', libraryId: 'en-lib', label: 'English', audience: 'adult' } });
    expect(stores.asked).toEqual(['de', 'us']); // one lookup
    expect(prismaMock.audiobook.create).not.toHaveBeenCalled();
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
  });

  it('names the library the files stay in and why it needs a confirmation', async () => {
    const { body } = await preview({ folderPath: '/m/kids/Book' });
    expect(body.target).toEqual({ kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids', inPlace: true });
    expect(body.refusal).toContain('unknown');
    const chosen = await preview({ folderPath: '/m/kids/Book', shelfLibraryId: 'en-lib' });
    expect(chosen.body).toEqual({ target: { kind: 'library', libraryId: 'en-lib', label: 'English', audience: 'adult' } });
  });

  it('says when no library matches, and nothing with a single library', async () => {
    stores.books = { us: { [ASIN]: book('french') } };
    expect((await preview()).body).toEqual({ target: { kind: 'none' } });
    getShelvesMock.mockResolvedValue(SHELVES.slice(0, 1));
    expect((await preview()).body).toEqual({ target: null });
  });

  it('refuses a folder outside the import roots and a missing book', async () => {
    expect((await preview({ folderPath: '/etc' })).status).toBe(403);
    expect((await preview({ asin: '' })).status).toBe(400);
  });
});

describe('bulk import', () => {
  it('finds the book in another shelf store and files it by language', async () => {
    const { POST } = await import('@/app/api/admin/bulk-import/execute/route');
    const response = await POST(post('/api/admin/bulk-import/execute', { imports: [{ folderPath: '/downloads/Book', asin: ASIN, audioFiles: ['Book.m4b'] }] }));
    expect((await response.json()).results[0]).toMatchObject({ success: true });
    expect(shelfUpdates()).toEqual([{ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en' }]);
  });

  it('refuses a row no shelf matches and goes on with the others', async () => {
    stores.books = { us: { [ASIN]: book('french') } };
    const { POST } = await import('@/app/api/admin/bulk-import/execute/route');
    const response = await POST(post('/api/admin/bulk-import/execute', { imports: [{ folderPath: '/downloads/Book', asin: ASIN, audioFiles: ['Book.m4b'] }] }));
    expect((await response.json()).results[0]).toMatchObject({ success: false, error: BULK_IMPORT_REFUSAL.noLibrary });
    expect(prismaMock.request.create).not.toHaveBeenCalled();
    expect(jobQueueMock.addOrganizeJob).not.toHaveBeenCalled();
  });

  it('the text search asks only the stores of one shelf, their results alternating', async () => {
    const { searchShelfStores } = await import('@/lib/services/audible-details-resolver');
    const hit = (asin: string) => ({ asin });
    stores.search = { us: [hit('US1'), hit('BOTH')], uk: [hit('UK1'), hit('BOTH'), hit('UK3')], de: [hit('DE1')] };
    const asins = async (shelfId?: string) => (await searchShelfStores('Book', shelfId)).map((b) => b.asin);
    expect(await asins()).toEqual(['US1', 'UK1', 'BOTH', 'UK3']); // the primary shelf
    expect(await asins('de-lib')).toEqual(['DE1']);
    expect(await asins('gone')).toEqual(['US1', 'UK1', 'BOTH', 'UK3']);
    getShelvesMock.mockResolvedValue([]);
    expect(await asins()).toEqual(['DE1']); // the global store
  });
});

describe('bulk import review: the library of a row', () => {
  const hit = { ...book('english'), primaryGenres: ['Mystery, Thriller & Suspense'] };

  it('comes with the scan, without a lookup of its own', async () => {
    stores.search = { us: [hit] };
    discoverAudiobooks.mockResolvedValue([{ folderPath: '/downloads/Book', folderName: 'Book', relativePath: 'Book', searchTerm: 'Book', metadataSource: 'tags', audioFiles: ['Book.m4b'] }]);
    const { POST } = await import('@/app/api/admin/bulk-import/scan/route');
    const text = await (await POST(post('/api/admin/bulk-import/scan', { rootPath: '/downloads' }))).text();
    const row = JSON.parse(text.split('\n\n').find((e) => e.startsWith('event: book_matched'))!.split('\ndata: ')[1]);
    expect(row.target).toEqual({ kind: 'library', libraryId: 'en-lib', label: 'English', audience: 'adult' });
    expect(stores.asked).toEqual([]);
  });

  it('comes with every result of Change match, without a lookup of its own', async () => {
    stores.search = { us: [hit, { ...hit, asin: 'B0STORE002', language: undefined }] };
    const { GET } = await import('@/app/api/admin/bulk-import/match/route');
    const { results } = await (await GET(new NextRequest('http://localhost/api/admin/bulk-import/match?q=Book'))).json();
    expect(results.map((r: { target: unknown }) => r.target)).toEqual([
      { kind: 'library', libraryId: 'en-lib', label: 'English', audience: 'adult' },
      { kind: 'at_import' },
    ]);
    expect(stores.asked).toEqual([]);
  });
});

describe('BookDate swipe', () => {
  it('files a swiped book into the shelf of its language', async () => {
    stores.books = { de: { [ASIN]: book('german') } };
    prismaMock.bookDateRecommendation.findUnique.mockResolvedValue({ id: 'rec-1', userId: 'admin-1', title: 'Book', author: 'Author', audnexusAsin: ASIN });
    prismaMock.user.findUnique.mockResolvedValue({ role: 'admin', autoApproveRequests: null, plexUsername: 'admin' });
    const { POST } = await import('@/app/api/bookdate/swipe/route');
    const response = await POST(post('/api/bookdate/swipe', { recommendationId: 'rec-1', action: 'right' }));
    expect(response.status).toBe(200);
    expect(prismaMock.audiobook.create).toHaveBeenCalledWith({ data: expect.objectContaining({ shelfLibraryId: 'de-lib', shelfMediaPath: '/m/de' }) });
    expect(prismaMock.request.create).toHaveBeenCalled();
  });
});
