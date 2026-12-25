/**
 * Component: Library Scan across Shelves Tests
 * Documentation: documentation/backend/services/jobs.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const libraryServiceMock = vi.hoisted(() => ({ getLibraryItems: vi.fn(), getCoverCachingParams: vi.fn() }));
const configMock = vi.hoisted(() => ({
  getBackendMode: vi.fn(async () => 'audiobookshelf'), getAudiobookshelfLibraryIds: vi.fn(async () => ['lib-en', 'lib-de']),
  get: vi.fn(async () => null), getMany: vi.fn(async () => ({})), getAudibleRegion: vi.fn(async () => 'us'),
  getShelves: vi.fn(async () => [{ libraryId: 'lib-en', regions: ['us'] }, { libraryId: 'lib-de', regions: ['de'] }]),
}));
const resetMock = vi.hoisted(() => vi.fn(async () => 1));
const matchMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ matched: 0, attempted: 0, asins: new Map() })));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/library', () => ({ getLibraryService: () => libraryServiceMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => configMock }));
vi.mock('@/lib/services/thumbnail-cache.service', () => ({ getThumbnailCacheService: () => ({ cacheLibraryThumbnail: vi.fn(async () => null) }) }));
vi.mock('@/lib/processors/library-removal', () => ({ resetRequestsAfterLibraryRemoval: resetMock }));
vi.mock('@/lib/services/audiobookshelf/match-missing-asins', () => ({ matchItemsWithoutAsin: matchMock }));
vi.mock('@/lib/services/library/match-requests', () => ({ matchRequestsToLibrary: vi.fn(async () => ({ matched: 0, total: 0 })) }));

const item = (guid: string) => ({ id: guid, externalId: guid, title: guid, author: 'A', asin: 'B0OTHER001', addedAt: new Date() });
/** Library -> items it lists, or the error of reading it */
let libraries: Record<string, ReturnType<typeof item>[] | Error>;
/** Rows no longer listed, by library */
let stale: Record<string, Array<{ id: string; plexGuid: string; title: string }>>;
const book = { id: 'ab-1', title: 'Moved Book', audibleAsin: 'B0MOVED001', libraryAsin: null, absItemId: 'old-item', plexGuid: null, filePath: null, requests: [] };

const scan = async () => (await import('@/lib/processors/scan-plex.processor')).processScanPlex({ jobId: 'job-1' });
const audiobookUpdates = () => prismaMock.audiobook.update.mock.calls.map(([args]) => args.data);

beforeEach(() => {
  vi.clearAllMocks();
  libraries = { 'lib-en': [item('en-1')], 'lib-de': [item('de-1')] };
  stale = {};
  libraryServiceMock.getCoverCachingParams.mockResolvedValue({ backendBaseUrl: 'http://abs', authToken: 't', backendMode: 'audiobookshelf' });
  libraryServiceMock.getLibraryItems.mockImplementation(async (id: string) => {
    const listed = libraries[id];
    if (listed instanceof Error) throw listed;
    return listed;
  });
  prismaMock.plexLibrary.findFirst.mockResolvedValue(null);
  prismaMock.plexLibrary.create.mockResolvedValue({ id: 'row' });
  prismaMock.plexLibrary.findMany.mockImplementation(async (args: { where?: { plexLibraryId?: string; plexGuid?: { notIn?: string[] } } }) =>
    args?.where?.plexGuid?.notIn ? stale[args.where.plexLibraryId!] ?? [] : []);
  prismaMock.audiobook.findMany.mockImplementation(async (args: { where: { OR: Array<{ absItemId?: unknown }> } }) =>
    args.where.OR.some((c) => c.absItemId === 'old-item') ? [book] : []);
  prismaMock.request.findMany.mockResolvedValue([]);
});

describe('library scan with several shelves', () => {
  it('skips a library that cannot be read: the others are scanned, its rows stay', async () => {
    libraries['lib-en'] = new Error('404');
    stale = { 'lib-en': [{ id: 'row-en', plexGuid: 'en-1', title: 'English' }] };
    const result = await scan();
    expect(result).toMatchObject({ success: true, failedLibraryIds: ['lib-en'], totalScanned: 1 });
    expect(result.message).toContain('lib-en');
    expect(prismaMock.plexLibrary.delete).not.toHaveBeenCalled();
  });

  it('fails when no library could be read', async () => {
    libraries = { 'lib-en': new Error('server down'), 'lib-de': new Error('server down') };
    await expect(scan()).rejects.toThrow('server down');
  });

  it('asks for stale rows per library, with the items of that library', async () => {
    await scan();
    const asked = prismaMock.plexLibrary.findMany.mock.calls.map(([args]) => args?.where).filter((w) => w?.plexGuid?.notIn);
    expect(asked).toEqual([
      { plexLibraryId: 'lib-en', plexGuid: { notIn: ['en-1'] } },
      { plexLibraryId: 'lib-de', plexGuid: { notIn: ['de-1'] } },
    ]);
  });

  it('links a book moved to another shelf to its item there and leaves its requests alone', async () => {
    stale = { 'lib-en': [{ id: 'row-old', plexGuid: 'old-item', title: 'Moved Book' }] };
    prismaMock.plexLibrary.findFirst.mockImplementation(async (args: { where: { plexLibraryId?: unknown } }) =>
      typeof args.where.plexLibraryId === 'object' ? { plexGuid: 'new-item', plexLibraryId: 'lib-de' } : null);
    await scan();
    expect(audiobookUpdates()).toEqual([expect.objectContaining({ absItemId: 'new-item', plexGuid: null })]);
    expect(resetMock).not.toHaveBeenCalled();
    expect(prismaMock.plexLibrary.delete).toHaveBeenCalledWith({ where: { id: 'row-old' } });
  });

  it('resets a book that is in no other library', async () => {
    stale = { 'lib-en': [{ id: 'row-old', plexGuid: 'old-item', title: 'Moved Book' }] };
    const result = await scan();
    expect(audiobookUpdates()).toEqual([expect.objectContaining({ status: 'requested', absItemId: null })]);
    expect(resetMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ staleRemovedCount: 1, audiobooksReset: 1, requestsReset: 1 });
  });

  it("matches missing ASINs in the home store of each library's shelf", async () => {
    await scan();
    expect(matchMock.mock.calls.map((call) => call[3])).toEqual(['us', 'de']);
  });
});
