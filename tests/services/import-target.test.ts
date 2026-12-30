/**
 * Component: Import Target Tests (the library an import is shown to go to)
 * Documentation: documentation/features/bulk-import.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const getShelves = vi.hoisted(() => vi.fn());
const absRequest = vi.hoisted(() => vi.fn());
const fsMock = vi.hoisted(() => ({ stat: vi.fn(async () => { throw new Error('ENOENT'); }), realpath: vi.fn(async (p: string) => p) }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ get: async () => null, getShelves, isAudiobookshelfMode: async () => true }) }));
vi.mock('@/lib/services/audiobookshelf/api', () => ({ absRequest }));
vi.mock('fs/promises', () => ({ default: fsMock, ...fsMock }));

const { loadImportTargets } = await import('@/lib/services/import-target');

const shelf = (libraryId: string, language: string, audience: string, isPrimary = false) =>
  ({ libraryId, language, audience, region: language, regions: [language], mediaPath: `/books/${libraryId}`, isPrimary });
const SHELVES = [shelf('de-lib', 'de', 'adult', true), shelf('kids-lib', 'de', 'kids')];
const NOVEL = { language: 'german', primaryGenres: ['Krimis & Thriller'] };
const CHILDREN = { language: 'german', primaryGenres: ['Kinder-Hörbücher'] };

const targets = async (...books: Array<{ asin: string; folderPath?: string; known?: object | null }>) =>
  (await loadImportTargets())(books.map((b) => ({ title: 'Harbour Lights', ...b })));

beforeEach(() => {
  vi.clearAllMocks();
  getShelves.mockResolvedValue(SHELVES);
  absRequest.mockResolvedValue({ libraries: [{ id: 'de-lib', name: 'German' }, { id: 'kids-lib', name: 'Children' }] });
  prismaMock.audiobook.findMany.mockResolvedValue([]);
  prismaMock.configuration.findUnique.mockResolvedValue(null);
});

describe('loadImportTargets', () => {
  it('names the library matching the details at hand', async () => {
    expect(await targets({ asin: 'B0TARGET01', known: NOVEL }, { asin: 'B0TARGET02', known: CHILDREN })).toEqual([
      { kind: 'library', libraryId: 'de-lib', label: 'German', audience: 'adult' },
      { kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids' },
    ]);
  });

  it('says so when only a lookup can tell, and when no library matches', async () => {
    expect(await targets(
      { asin: 'B0TARGET01' },
      { asin: 'B0TARGET02', known: { language: 'german' } },
      { asin: 'B0TARGET03', known: { ...NOVEL, language: 'french' } },
    )).toEqual([{ kind: 'at_import' }, { kind: 'at_import' }, { kind: 'none' }]);
  });

  it('files already in a library stay there; one for a younger audience is marked', async () => {
    expect(await targets(
      { asin: 'B0TARGET01', folderPath: '/books/kids-lib/Harbour Lights', known: NOVEL },
      { asin: 'B0TARGET02', folderPath: '/books/kids-lib/Other' },
      { asin: '', folderPath: '/downloads/No Match' },
    )).toEqual([
      { kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids', inPlace: true, younger: true },
      { kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids', inPlace: true },
      undefined,
    ]);
  });

  it('uses the library saved on the book without a lookup', async () => {
    prismaMock.audiobook.findMany.mockResolvedValue([{ audibleAsin: 'B0TARGET01', shelfLibraryId: 'kids-lib', shelfMediaPath: '/books/kids-lib' }]);
    expect(await targets({ asin: 'B0TARGET01' })).toEqual([{ kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids' }]);
  });

  it('shows nothing with one library or unreadable settings', async () => {
    getShelves.mockResolvedValue(SHELVES.slice(0, 1));
    expect(await targets({ asin: 'B0TARGET01', known: NOVEL })).toEqual([undefined]);
    getShelves.mockRejectedValue(new Error('database down'));
    expect(await targets({ asin: 'B0TARGET01', known: NOVEL })).toEqual([undefined]);
  });
});
