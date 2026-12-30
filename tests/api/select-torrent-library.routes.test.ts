/**
 * Component: Select Torrent Library Tests (a request without a saved library)
 * Documentation: documentation/features/multi-library-prd.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const config = vi.hoisted(() => ({ get: vi.fn(), getShelves: vi.fn() }));
const jobQueue = vi.hoisted(() => ({ addDownloadJob: vi.fn(), addNotificationJob: vi.fn() }));
const lookUp = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (req: object, handler: (r: unknown) => unknown) => handler({ ...req, user: { id: 'user-1', role: 'user' } }),
}));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => config }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueue }));
vi.mock('@/lib/services/request-book-details', () => ({ lookUpBookDetails: lookUp }));
vi.mock('@/lib/middleware/interactive-search-access', () => ({ denyWithoutInteractiveSearchAccess: async () => null }));
vi.mock('@/lib/services/access-request-guard', () => ({ refuseAccessRequest: async () => null }));
vi.mock('@/lib/services/download-selection-guard', () => ({
  guardTorrentSelection: async (torrent: unknown) => ({ ok: true, value: torrent }),
  rejectedSelectionResponse: () => new Response(null, { status: 400 }),
}));

const { POST } = await import('@/app/api/requests/[id]/select-torrent/route');

const shelf = (libraryId: string, language: string) =>
  ({ libraryId, language, audience: 'adult', region: language, regions: [language], mediaPath: `/m/${libraryId}`, isPrimary: false });
const ROW = {
  id: 'req-1', userId: 'user-1', type: 'audiobook', status: 'cancelled',
  audiobook: { id: 'ab-1', title: 'Buch', author: 'Autor', audibleAsin: 'B0NOSHELF1', shelfLibraryId: null, shelfMediaPath: null },
};
const pick = () => POST(
  { json: async () => ({ torrent: { title: 'Torrent', size: 100, downloadUrl: 'http://indexer/1' } }) } as never,
  { params: Promise.resolve({ id: 'req-1' }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  config.get.mockResolvedValue(null);
  config.getShelves.mockResolvedValue([shelf('en-lib', 'en'), shelf('de-lib', 'de')]);
  prismaMock.request.findFirst.mockResolvedValue(ROW);
  prismaMock.request.update.mockImplementation(async ({ data }: { data: object }) => ({ ...ROW, ...data }));
  prismaMock.user.findUnique.mockResolvedValue({ role: 'user', autoApproveRequests: true, plexUsername: 'reader' });
  jobQueue.addNotificationJob.mockResolvedValue(undefined);
});

describe('picking a release for a request without a library', () => {
  it('files it into the matching library before the download starts', async () => {
    lookUp.mockResolvedValue({ language: 'German', primaryGenres: [] });
    expect((await pick()).status).toBe(200);
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith({ where: { id: 'ab-1' }, data: { shelfLibraryId: 'de-lib', shelfMediaPath: '/m/de-lib' } });
    expect(jobQueue.addDownloadJob).toHaveBeenCalledTimes(1);
  });

  it('waits for an admin when none matches, also for an auto-approved user', async () => {
    lookUp.mockResolvedValue({ language: 'French', primaryGenres: [] });
    expect((await pick()).status).toBe(200);
    expect(jobQueue.addDownloadJob).not.toHaveBeenCalled();
    expect(prismaMock.request.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'awaiting_approval' }) }));
  });
});
