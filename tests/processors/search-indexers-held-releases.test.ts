/**
 * Component: Search Indexers Processor Tests - releases held before import
 * Documentation: documentation/phase3/file-organization.md
 *
 * An automatic search must not download the release again that the edition check held.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';
import { createJobQueueMock } from '../helpers/job-queue';

const prismaMock = createPrismaMock();
const configMock = vi.hoisted(() => ({ get: vi.fn(), getAudibleRegion: vi.fn() }));
const jobQueueMock = createJobQueueMock();
const prowlarrMock = vi.hoisted(() => ({ searchWithVariations: vi.fn() }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => configMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/integrations/prowlarr.service', () => ({ getProwlarrService: () => prowlarrMock }));
vi.mock('@/lib/integrations/audible.service', () => ({ getAudibleService: () => ({ getRuntime: vi.fn().mockResolvedValue(null) }) }));

// Same name, so only the link tells the two recordings apart
const release = (link: string) => ({
  indexer: 'Indexer', indexerId: 1, title: 'Book - Author', size: 50 * 1024 * 1024, seeders: 10,
  publishDate: new Date(), downloadUrl: link, guid: `guid-${link}`, format: 'M4B',
});
const HELD = release('http://indexer.test/held');
const OTHER = { ...release('http://indexer.test/other'), seeders: 1 };

async function search() {
  const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
  return processSearchIndexers({ requestId: 'req-1', audiobook: { id: 'a1', title: 'Book', author: 'Author' }, jobId: 'job-1' });
}

beforeEach(() => {
  vi.clearAllMocks();
  configMock.getAudibleRegion.mockResolvedValue('us');
  configMock.get.mockImplementation(async (key: string) => (key === 'prowlarr_indexers'
    ? JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }])
    : key === 'indexer_flag_config' ? '[]' : null));
  prismaMock.blockedRelease.findMany.mockResolvedValue([]);
  prismaMock.request.findUnique.mockResolvedValue({ status: 'pending', deletedAt: null, customSearchTerms: null, audiobook: null });
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.downloadHistory.findMany.mockResolvedValue([{ torrentHash: null, magnetLink: HELD.downloadUrl, torrentUrl: null, torrentName: HELD.title }]);
});

describe('processSearchIndexers with a release held before import', () => {
  it('downloads the other release, not the held one', async () => {
    prowlarrMock.searchWithVariations.mockResolvedValue([HELD, OTHER]);
    await search();
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledTimes(1);
    expect(jobQueueMock.addDownloadJob.mock.calls[0][2]).toMatchObject({ downloadUrl: OTHER.downloadUrl });
  });

  it('downloads nothing and says why when only the held one is found', async () => {
    prowlarrMock.searchWithVariations.mockResolvedValue([HELD]);
    await search();
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
    expect(prismaMock.request.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'awaiting_search', errorMessage: expect.stringContaining('the one held before import was skipped') }),
    }));
  });
});
