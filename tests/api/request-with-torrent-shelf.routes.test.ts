/**
 * Component: Request With Torrent Shelf Routing Tests (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * An Interactive Search pick for a new book is filed into a shelf like a plain request: the shelf
 * chosen in the dialog, else the one matching the book's language and audience.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const state = vi.hoisted(() => ({ body: {} as unknown, role: 'user' }));
const jobQueueMock = vi.hoisted(() => ({ addDownloadJob: vi.fn(), addNotificationJob: vi.fn(() => Promise.resolve()) }));
const getAudibleServiceMock = vi.hoisted(() => vi.fn());
const getShelvesMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (_req: unknown, handler: (r: unknown) => unknown) => handler({ user: { id: 'user-1', role: state.role }, json: async () => state.body }),
}));
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ get: async () => null, getShelves: getShelvesMock }) }));
vi.mock('@/lib/utils/audiobook-matcher', () => ({ findPlexMatch: async () => null }));
vi.mock('@/lib/integrations/audible.service', () => ({ getAudibleService: getAudibleServiceMock }));
vi.mock('@/lib/integrations/prowlarr-connection', () => ({
  getProwlarrConnection: async () => ({
    baseUrl: 'http://prowlarr:9696',
    apiKey: 'test-prowlarr-key',
    base: { origin: 'http://prowlarr:9696', protocol: 'http:', hostname: 'prowlarr', host: 'prowlarr:9696', port: '9696', defaultPort: false, userinfo: '', basePath: '' },
  }),
}));
vi.mock('@/lib/middleware/interactive-search-access', () => ({ denyWithoutInteractiveSearchAccess: async () => null }));

const ASIN = 'B0SHELF001';
const TORRENT = { guid: 'guid', title: 'Torrent', size: 100, indexer: 'Indexer', downloadUrl: 'http://prowlarr:9696/1/download', publishDate: '2024-01-01' };
const SHELVES = [
  { libraryId: 'en-lib', language: 'en', audience: 'adult', region: 'us', regions: ['us'], mediaPath: '/m/en', isPrimary: true },
  { libraryId: 'de-lib', language: 'de', audience: 'adult', region: 'de', regions: ['de'], mediaPath: '/m/de', isPrimary: false },
  { libraryId: 'kids-lib', language: 'de', audience: 'kids', region: 'de', regions: ['de'], mediaPath: '/m/kids', isPrimary: false },
];

async function post(extra: Record<string, unknown> = {}, audiobook: Record<string, unknown> = {}) {
  state.body = { audiobook: { asin: ASIN, title: 'Buch', author: 'Autor', ...audiobook }, torrent: TORRENT, ...extra };
  const { POST } = await import('@/app/api/audiobooks/request-with-torrent/route');
  return POST({} as never);
}
const details = (over: Record<string, unknown> = {}) => ({ asin: ASIN, title: 'Buch', author: 'Autor', language: 'german', ...over });
let lookup: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  state.role = 'user';
  lookup = vi.fn().mockResolvedValue(details());
  getAudibleServiceMock.mockImplementation((region?: string) => ({ getAudiobookDetails: lookup, getRegion: () => region ?? 'us' }));
  getShelvesMock.mockResolvedValue(SHELVES);
  prismaMock.request.findFirst.mockResolvedValue(null);
  prismaMock.audiobook.findFirst.mockResolvedValue(null);
  prismaMock.user.findUnique.mockResolvedValue({ id: 'user-1', role: 'user', autoApproveRequests: true, plexUsername: 'user' });
  prismaMock.audiobook.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'ab-1', ...data }));
  prismaMock.audiobook.update.mockImplementation(async ({ data }: { data: object }) => ({ id: 'ab-1', title: 'Buch', author: 'Autor', ...data }));
  prismaMock.request.create.mockResolvedValue({ id: 'req-1', audiobook: { id: 'ab-1' }, user: { id: 'user-1', plexUsername: 'user' } });
});

describe('request-with-torrent: shelf routing', () => {
  it('files a German book into the German shelf, not the primary one', async () => {
    expect((await post()).status).toBe(201);
    expect(prismaMock.audiobook.create).toHaveBeenCalledWith({ data: expect.objectContaining({ shelfLibraryId: 'de-lib', shelfMediaPath: '/m/de' }) });
  });

  it('asks the store the book came from first', async () => {
    await post({}, { region: 'de' });
    expect(getAudibleServiceMock.mock.calls[0]).toEqual(['de']);
  });

  it('the shelf chosen in the dialog wins, also on a book saved without a shelf', async () => {
    prismaMock.audiobook.findFirst.mockResolvedValue({ id: 'ab-1', audibleAsin: ASIN, title: 'Buch', author: 'Autor' });
    expect((await post({ shelfLibraryId: 'en-lib' })).status).toBe(201);
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith({
      where: { id: 'ab-1' },
      data: expect.objectContaining({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en' }),
    });
  });

  it('refuses an adult book in a kids shelf; only an admin can force it', async () => {
    const forced = { shelfLibraryId: 'kids-lib', forceShelfOverride: true };
    const refused = await post(forced);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'UnsafeAudienceOverride' });
    expect(prismaMock.request.create).not.toHaveBeenCalled();
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();

    state.role = 'admin';
    expect((await post(forced)).status).toBe(201);
    expect(prismaMock.audiobook.create).toHaveBeenCalledWith({ data: expect.objectContaining({ shelfLibraryId: 'kids-lib' }) });
  });

  it('a pick no shelf matches waits for an admin, even for a user whose requests are approved automatically', async () => {
    lookup.mockResolvedValue(details({ language: 'french' }));
    expect((await post()).status).toBe(201);
    expect(prismaMock.request.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'awaiting_approval', selectedTorrent: expect.objectContaining({ title: 'Torrent' }) }),
    }));
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
    expect(jobQueueMock.addNotificationJob).toHaveBeenCalledWith('request_pending_approval', 'req-1', 'Buch', 'Autor', 'user');
  });

  it('no matching shelf: the request still goes through, unrouted; unreadable shelves: an error, no request', async () => {
    lookup.mockResolvedValue(details({ language: 'french' }));
    expect((await post()).status).toBe(201);
    getShelvesMock.mockRejectedValue(new Error('db down'));
    expect((await post()).status).toBe(500);
    expect(prismaMock.audiobook.create).toHaveBeenCalledTimes(1);
    for (const [{ data }] of prismaMock.audiobook.create.mock.calls) expect(data).not.toHaveProperty('shelfLibraryId');
  });
});
