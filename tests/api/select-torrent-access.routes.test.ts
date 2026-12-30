/**
 * Component: select-torrent and interactive search refuse access requests (#624)
 * Documentation: documentation/admin-features/request-approval.md
 *
 * Every refusal case lives in access-request-guards.test.ts (one table for every such route); this
 * file keeps the normal request's path through the same guard.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

let authRequest: { user: { id: string; role: string }; json: ReturnType<typeof vi.fn> };

const prismaMock = createPrismaMock();
const configServiceMock = vi.hoisted(() => ({ get: vi.fn(), getAudibleRegion: vi.fn(), getShelves: vi.fn(async () => [] as unknown[]) }));
const jobQueueMock = vi.hoisted(() => ({ addDownloadJob: vi.fn(), addNotificationJob: vi.fn(() => Promise.resolve()) }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (_req: unknown, handler: (r: unknown) => unknown) => handler(authRequest),
  requireAdmin: (_req: unknown, handler: () => unknown) => handler(),
}));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => configServiceMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/integrations/prowlarr-connection', () => ({
  getProwlarrConnection: async () => ({
    baseUrl: 'http://prowlarr:9696',
    apiKey: 'test-prowlarr-key',
    base: { origin: 'http://prowlarr:9696', protocol: 'http:', hostname: 'prowlarr', host: 'prowlarr:9696', port: '9696', defaultPort: false, userinfo: '', basePath: '' },
  }),
}));
vi.mock('@/lib/services/request-book-details', () => ({ lookUpBookDetails: async () => null }));
vi.mock('@/lib/middleware/interactive-search-access', () => ({ denyWithoutInteractiveSearchAccess: async () => null }));

const TORRENT = { title: 'Torrent', size: 100, downloadUrl: 'http://prowlarr:9696/1/download' };
const ROW = { id: 'req-1', userId: 'user-1', audiobook: { id: 'ab-1', title: 'Title', author: 'Author', audibleAsin: 'B00ASIN123' } };

function as(role: 'user' | 'admin') {
  authRequest = { user: { id: role === 'admin' ? 'admin-1' : 'user-1', role }, json: vi.fn().mockResolvedValue({ torrent: TORRENT }) };
  prismaMock.user.findUnique.mockResolvedValue({ id: authRequest.user.id, role, autoApproveRequests: true, plexUsername: 'reader' });
}

async function call(route: 'select-torrent' | 'interactive-search') {
  const { POST } = route === 'select-torrent'
    ? await import('@/app/api/requests/[id]/select-torrent/route')
    : await import('@/app/api/requests/[id]/interactive-search/route');
  const response = await POST({} as never, { params: Promise.resolve({ id: 'req-1' }) });
  return { status: response.status, body: await response.json() };
}

describe('access requests never get a release (#624)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.configuration.findUnique.mockResolvedValue(null);
    configServiceMock.get.mockResolvedValue(null);
    prismaMock.request.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...ROW, ...data }));
  });

  it('a normal denied request still accepts an admin pick', async () => {
    as('admin');
    prismaMock.request.findFirst.mockResolvedValue({ ...ROW, status: 'denied' });
    prismaMock.request.count.mockResolvedValue(0);
    const res = await call('select-torrent');
    expect(res.status).toBe(200);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledTimes(1);
  });

  describe('shelf changed in the dialog (multi-library)', () => {
    const shelf = (libraryId: string, audience: string) =>
      ({ libraryId, language: 'en', audience, region: 'us', regions: ['us'], mediaPath: `/m/${libraryId}`, isPrimary: false });
    const pick = async (role: 'user' | 'admin', body: Record<string, unknown>) => {
      as(role);
      authRequest.json.mockResolvedValue({ torrent: TORRENT, ...body });
      return call('select-torrent');
    };
    beforeEach(() => {
      configServiceMock.getShelves.mockResolvedValue([shelf('adult-lib', 'adult'), shelf('kids-lib', 'kids')]);
      prismaMock.request.findFirst.mockResolvedValue({ ...ROW, status: 'awaiting_search' });
      prismaMock.request.count.mockResolvedValue(0);
    });

    it('is saved on the book', async () => {
      expect((await pick('user', { shelfLibraryId: 'adult-lib' })).status).toBe(200);
      expect(prismaMock.audiobook.update).toHaveBeenCalledWith({ where: { id: 'ab-1' }, data: { shelfLibraryId: 'adult-lib', shelfMediaPath: '/m/adult-lib' } });
    });

    it('for a younger audience is refused, unless an admin forces it', async () => {
      const forced = { shelfLibraryId: 'kids-lib', forceShelfOverride: true };
      const refused = await pick('user', forced);
      expect(refused).toMatchObject({ status: 409, body: { error: 'UnsafeAudienceOverride' } });
      expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
      expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
      expect((await pick('admin', forced)).status).toBe(200);
      expect(jobQueueMock.addDownloadJob).toHaveBeenCalledTimes(1);
    });
  });
});
