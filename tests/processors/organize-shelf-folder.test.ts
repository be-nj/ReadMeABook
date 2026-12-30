/**
 * Component: Import Into the Shelf's Media Folder (real filesystem)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * processOrganizeFiles with the REAL organizer and getFileOrganizer: every book lands in the media
 * folder of its own shelf, and only a book without a shelf in the global one.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const configMock = vi.hoisted(() => ({ getBackendMode: vi.fn(async () => 'audiobookshelf'), get: vi.fn(async () => null), getShelves: vi.fn() }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/library', () => ({ getLibraryService: () => ({ triggerLibraryScan: vi.fn() }) }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => configMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => ({ addNotificationJob: vi.fn(async () => undefined) }) }));
vi.mock('@/lib/integrations/audible.service', () => ({ getAudibleService: () => ({ getAudiobookDetails: vi.fn(async () => null) }) }));

let root: string;
const dir = (name: string) => path.join(root, name);

beforeAll(async () => {
  await import('@/lib/processors/organize-files.processor');
}, 60000);

beforeEach(() => {
  vi.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rmab-shelf-folder-')));
  fs.mkdirSync(dir('download'));
  fs.writeFileSync(path.join(dir('download'), 'Book.mp3'), 'audio');
  configMock.getShelves.mockResolvedValue([
    { libraryId: 'lib-a', language: 'en', audience: 'adult', regions: ['us'], mediaPath: dir('shelf-a'), isPrimary: true },
    { libraryId: 'lib-b', language: 'de', audience: 'adult', regions: ['de'], mediaPath: dir('shelf-b'), isPrimary: false },
  ]);
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.request.findUnique.mockResolvedValue({ id: 'req-1', userId: 'u1', type: 'audiobook', user: { plexUsername: 't' } });
  prismaMock.configuration.findUnique.mockImplementation(async ({ where }: { where?: { key?: string } }) =>
    where?.key === 'media_dir' ? { value: dir('global') } : null);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the media folder an import writes to', () => {
  it.each([
    ['the first shelf', 'lib-a', 'shelf-a'],
    ['the second shelf', 'lib-b', 'shelf-b'],
    ['no libraries set up: the global folder', null, 'global'],
  ])('%s', async (_label, libraryId, folder) => {
    if (!libraryId) configMock.getShelves.mockResolvedValue([]);
    prismaMock.audiobook.findUnique.mockResolvedValue({
      id: 'a1', title: 'Book', author: 'Author', narrator: 'Reader', series: 'S', year: 2020, coverArtUrl: null, audibleAsin: null,
      shelfLibraryId: libraryId, shelfMediaPath: libraryId ? dir(folder) : null,
    });
    const { processOrganizeFiles } = await import('@/lib/processors/organize-files.processor');
    const result = await processOrganizeFiles({ requestId: 'req-1', audiobookId: 'a1', jobId: 'job-1', downloadPath: dir('download'), cleanupSource: false } as never);

    expect(result).toMatchObject({ success: true, targetPath: path.join(dir(folder), 'Author', 'Book') });
    expect(fs.readFileSync(path.join(dir(folder), 'Author', 'Book', 'Book.mp3'), 'utf8')).toBe('audio');
    // Nothing anywhere else
    expect(fs.readdirSync(root).sort()).toEqual(['download', folder].sort());
  });
});
