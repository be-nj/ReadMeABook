/**
 * Component: Approval Library Choice Route Tests (a request no library matches)
 * Documentation: documentation/admin-features/request-approval.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const jobQueueMock = vi.hoisted(() => ({ addSearchJob: vi.fn(), addNotificationJob: vi.fn() }));
const getShelves = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (req: object, handler: (r: unknown) => unknown) => handler({ ...req, user: { id: 'admin-1', role: 'admin' } }),
  requireAdmin: (_req: unknown, handler: () => unknown) => handler(),
}));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves, get: async () => null }) }));
vi.mock('@/lib/services/request-book-details', () => ({ lookUpBookDetails: async () => ({ language: 'french', primaryGenres: [] }) }));
vi.mock('@/lib/services/release-gate', () => ({ shouldWaitForRelease: async () => false }));
vi.mock('@/lib/services/discord/discord-runtime', () => ({ syncDiscordApprovalDecision: vi.fn() }));

const { POST } = await import('@/app/api/admin/requests/[id]/approve/route');
const { GET } = await import('@/app/api/admin/requests/pending-approval/route');

const row = (id: string, shelfLibraryId: string | null) => ({
  id, type: 'audiobook', status: 'awaiting_approval', userId: 'user-1', selectedTorrent: null, createdAt: new Date(),
  audiobook: { id: 'ab-1', title: 'Livre', author: 'Author', audibleAsin: 'B0APPROVE1', shelfLibraryId, shelfMediaPath: null },
  user: { id: 'user-1', plexUsername: 'reader' },
});
async function decide(body: object) {
  const response = await POST({ json: async () => body } as never, { params: Promise.resolve({ id: 'req-1' }) });
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  getShelves.mockResolvedValue([
    { libraryId: 'en-lib', language: 'en', audience: 'adult', mediaPath: '/m/en', regions: ['us'], isPrimary: true },
    { libraryId: 'kids-lib', language: 'de', audience: 'kids', mediaPath: '/m/kids', regions: ['de'], isPrimary: false },
  ]);
  prismaMock.request.findFirst.mockResolvedValue(row('req-1', null));
  prismaMock.request.findUnique.mockResolvedValue({ ...row('req-1', null), status: 'pending' });
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  jobQueueMock.addNotificationJob.mockResolvedValue(undefined);
});

describe('approving a request no library matches', () => {
  it.each([
    [{ action: 'approve' }, 'ShelfRequired'],
    [{ action: 'approve', shelfLibraryId: 'kids-lib' }, 'UnsafeAudienceOverride'],
  ])('%j is refused with %s and changes nothing', async (body, error) => {
    expect(await decide(body)).toMatchObject({ status: 409, body: { error } });
    expect(prismaMock.request.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
    expect(jobQueueMock.addSearchJob).not.toHaveBeenCalled();
  });

  it('with a library: saved on the book, then the search starts', async () => {
    expect((await decide({ action: 'approve', shelfLibraryId: 'en-lib' })).status).toBe(200);
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith({ where: { id: 'ab-1' }, data: { shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en' } });
    expect(jobQueueMock.addSearchJob).toHaveBeenCalledTimes(1);
  });

  it('denying needs no library', async () => {
    expect((await decide({ action: 'deny' })).status).toBe(200);
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
  });
});

it('the pending list marks the requests that need a library and names the target of the others', async () => {
  prismaMock.request.findMany.mockResolvedValue([row('req-1', null), row('req-2', 'en-lib')]);
  const { requests } = await (await GET({} as never)).json();
  expect(requests.map((r: { needsShelf?: boolean }) => r.needsShelf)).toEqual([true, undefined]);
  expect(requests.map((r: { targetShelfId?: string }) => r.targetShelfId)).toEqual([undefined, 'en-lib']);
});
