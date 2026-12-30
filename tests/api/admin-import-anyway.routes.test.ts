/**
 * Component: Admin Import Anyway Route Tests
 * Documentation: documentation/phase3/file-organization.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const jobQueueMock = vi.hoisted(() => ({ addOrganizeJob: vi.fn(), hasQueuedImport: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'admin' }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (req: object, handler: (r: unknown) => unknown) => handler(Object.assign(req, { user: { id: 'u-1', role: auth.role } })),
  requireAdmin: (_req: unknown, handler: () => unknown) => (auth.role === 'admin' ? handler() : new Response(null, { status: 403 })),
}));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/services/access-request-guard', () => ({ refuseAccessRequest: async () => null }));

const MESSAGE = 'Held before import: the download runs 2 h 0 min';
const post = async () => {
  const { POST } = await import('@/app/api/admin/requests/[id]/import-anyway/route');
  return POST({} as never, { params: Promise.resolve({ id: 'req-1' }) });
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.role = 'admin';
  jobQueueMock.hasQueuedImport.mockResolvedValue(false);
  jobQueueMock.addOrganizeJob.mockResolvedValue('job-1');
  prismaMock.request.findFirst.mockResolvedValue({ id: 'req-1', audiobookId: 'ab-1', status: 'failed', errorMessage: MESSAGE });
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.downloadHistory.findFirst.mockResolvedValue({ id: 'dh-1', downloadPath: '/downloads/Book.m4b' });
});

describe('POST /api/admin/requests/[id]/import-anyway', () => {
  it('imports the held download without checking it again', async () => {
    expect((await post()).status).toBe(200);
    expect(jobQueueMock.addOrganizeJob).toHaveBeenCalledWith('req-1', 'ab-1', '/downloads/Book.m4b', undefined, undefined, undefined, 'dh-1', { acceptEdition: true });
    expect(prismaMock.downloadHistory.update.mock.calls).toEqual([[{ where: { id: 'dh-1' }, data: { editionAccepted: true } }]]);
  });

  it('files a download held for its folder separately, and stores no decision about the recording', async () => {
    prismaMock.request.findFirst.mockResolvedValue({
      id: 'req-1', audiobookId: 'ab-1', status: 'failed', errorMessage: 'Held before import: the library folder "Author/Book" already holds audio',
    });
    expect((await post()).status).toBe(200);
    expect(jobQueueMock.addOrganizeJob).toHaveBeenCalledWith('req-1', 'ab-1', '/downloads/Book.m4b', undefined, undefined, undefined, 'dh-1', { separateFolder: true });
    expect(prismaMock.downloadHistory.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a request that failed for another reason', () => prismaMock.request.findFirst.mockResolvedValue({ id: 'req-1', status: 'failed', errorMessage: 'No space' }), 400],
    ['a missing request', () => prismaMock.request.findFirst.mockResolvedValue(null), 404],
    ['a download without a stored path', () => prismaMock.downloadHistory.findFirst.mockResolvedValue({ id: 'dh-1', downloadPath: null }), 400],
    ['an import already queued', () => jobQueueMock.hasQueuedImport.mockResolvedValue(true), 409],
    ['a request that changed meanwhile', () => prismaMock.request.updateMany.mockResolvedValue({ count: 0 }), 409],
    ['a user who is not an admin', () => { auth.role = 'user'; }, 403],
  ])('refuses %s', async (_label, arrange, status) => {
    arrange();
    expect((await post()).status).toBe(status);
    expect(jobQueueMock.addOrganizeJob).not.toHaveBeenCalled();
  });

  it('holds the request again when the import could not be queued', async () => {
    jobQueueMock.addOrganizeJob.mockRejectedValue(new Error('redis down'));
    expect((await post()).status).toBe(500);
    expect(prismaMock.downloadHistory.update).toHaveBeenLastCalledWith({ where: { id: 'dh-1' }, data: { editionAccepted: false } });
    expect(prismaMock.request.updateMany).toHaveBeenLastCalledWith({ where: { id: 'req-1', status: 'processing' }, data: { status: 'failed', errorMessage: MESSAGE } });
  });
});
