/**
 * Component: Import Roots Tests
 * Documentation: documentation/features/manual-import.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const absMode = vi.hoisted(() => vi.fn());
const settings: Record<string, string> = {};
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ isAudiobookshelfMode: absMode, get: async (key: string) => settings[key] ?? null }),
}));

const { getImportRoots, isInImportRoots } = await import('@/lib/utils/import-roots');
const paths = async () => (await getImportRoots()).filter((r) => r.kind !== 'bookdrop').map((r) => [r.kind, r.path]);

beforeEach(() => {
  absMode.mockResolvedValue(true);
  Object.assign(settings, {
    download_dir: '/downloads',
    media_dir: '/media/a',
    'audiobookshelf.shelves': JSON.stringify([
      { libraryId: 'a', mediaPath: '/media/a/' }, { libraryId: 'b', mediaPath: '/media/b' }, { libraryId: 'c', mediaPath: '/' }, { libraryId: 'd', mediaPath: '' },
    ]),
  });
  prismaMock.configuration.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
    settings[where.key] ? { key: where.key, value: settings[where.key] } : null);
});

describe('import roots', () => {
  it('hold the shelf folders once, and never the filesystem root', async () => {
    expect(await paths()).toEqual([['download', '/downloads'], ['media', '/media/a'], ['shelf', '/media/b']]);
  });

  it('hold no shelf folders on Plex', async () => {
    absMode.mockResolvedValue(false);
    expect(await paths()).toEqual([['download', '/downloads'], ['media', '/media/a']]);
  });

  it('cover a root and what is inside it, not a folder with the same prefix', async () => {
    const roots = await getImportRoots();
    expect(isInImportRoots('/media/b/Author/Book', roots)).toBe(true);
    expect(isInImportRoots('/media/b', roots)).toBe(true);
    expect(isInImportRoots('/media/bc', roots)).toBe(false);
  });
});
