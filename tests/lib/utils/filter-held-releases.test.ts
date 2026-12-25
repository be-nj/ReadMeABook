/**
 * Component: Held Releases Filter Tests
 * Documentation: documentation/phase3/file-organization.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../../helpers/prisma';

const prismaMock = createPrismaMock();
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));

const { filterHeldReleases } = await import('@/lib/utils/filter-held-releases');

const HASH = 'aabbccddeeff00112233445566778899aabbccdd';
const held = (over: object) => ({ torrentHash: null, magnetLink: null, torrentUrl: null, torrentName: 'Book by Author', ...over });
const result = (over: object = {}) => ({ title: 'Book by Author', ...over });

beforeEach(() => vi.clearAllMocks());

describe('filterHeldReleases', () => {
  it('asks for the held downloads of any request for the book, without the ones imported anyway', async () => {
    await filterHeldReleases('ab-1', [result()]);
    expect(prismaMock.downloadHistory.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { editionHeld: true, editionAccepted: false, request: { audiobookId: 'ab-1' } },
    }));
  });

  it.each([
    ['the torrent hash', held({ torrentHash: HASH }), result({ infoHash: HASH.toUpperCase() })],
    ['the download link', held({ magnetLink: 'https://indexer.example/dl/1' }), result({ downloadUrl: 'https://indexer.example/dl/1' })],
    ['the indexer page and the name', held({ torrentUrl: 'https://indexer.example/t/1' }), result({ infoUrl: 'https://indexer.example/t/1' })],
  ])('skips the held release by %s', async (_label, download, same) => {
    prismaMock.downloadHistory.findMany.mockResolvedValue([download]);
    const other = result({ infoHash: '00'.repeat(20), downloadUrl: 'https://indexer.example/dl/2', infoUrl: 'https://indexer.example/t/2' });
    expect(await filterHeldReleases('ab-1', [same, other])).toEqual({ kept: [other], heldCount: 1 });
  });

  it('never by name alone, nor by a page shared with another release', async () => {
    prismaMock.downloadHistory.findMany.mockResolvedValue([held({ torrentHash: HASH, torrentUrl: 'https://indexer.example/browse' })]);
    const others = [result(), result({ title: 'Book by Author (unabridged)', infoUrl: 'https://indexer.example/browse' })];
    expect(await filterHeldReleases('ab-1', others)).toEqual({ kept: others, heldCount: 0 });
  });

  it('reads nothing for an empty search', async () => {
    expect(await filterHeldReleases('ab-1', [])).toEqual({ kept: [], heldCount: 0 });
    expect(prismaMock.downloadHistory.findMany).not.toHaveBeenCalled();
  });
});
