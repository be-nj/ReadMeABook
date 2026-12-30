/**
 * Component: Saved Shelf Tests (current settings decide where an import goes)
 * Documentation: documentation/features/multi-library-prd.md
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const config = vi.hoisted(() => ({ getShelves: vi.fn(), getBackendMode: vi.fn(), isAudiobookshelfMode: vi.fn(async () => true), get: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => config }));

const { importShelfOf, ShelfRemovedError, ShelfSettingsError, ShelfUndecidedError, resolveShelfForSavedBook, shelfColumns } = await import('@/lib/services/request-shelf');

let root: string;
const shelf = (libraryId: string, language: string, mediaPath: string) =>
  ({ libraryId, language, audience: 'adult', region: language, regions: [], mediaPath, isPrimary: false });

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rmab-saved-shelf-')));
  fs.mkdirSync(path.join(root, 'media', 'downloads', 'Buch'), { recursive: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  config.getBackendMode.mockResolvedValue('audiobookshelf');
  config.isAudiobookshelfMode.mockResolvedValue(true);
  config.getShelves.mockResolvedValue([shelf('en-lib', 'en', '/m/english'), shelf('de-lib', 'de', path.join(root, 'media'))]);
});

describe('importShelfOf', () => {
  it('takes the current folder of the saved library', async () => {
    expect(await importShelfOf({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/old' })).toEqual({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/english' });
  });

  it('finds the library of a folder saved without one, ignoring trailing slashes', async () => {
    expect(await importShelfOf({ shelfMediaPath: '/m/english/' })).toEqual({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/english' });
  });

  it('refuses a library that is not set up any more, except for an ebook beside its audiobook', async () => {
    const saved = { shelfLibraryId: 'gone', shelfMediaPath: '/m/gone' };
    const refused = importShelfOf(saved);
    await expect(refused).rejects.toBeInstanceOf(ShelfRemovedError);
    await expect(refused).rejects.toThrow(/^Library not set up any more: .*"gone"/);
    expect(await importShelfOf(saved, { besideAudiobook: true })).toEqual(saved);
  });

  it('keeps the saved pair when there are no shelves, and fails when the settings cannot be read', async () => {
    const saved = { shelfLibraryId: 'gone', shelfMediaPath: '/m/gone' };
    config.getShelves.mockResolvedValue([]);
    expect(await importShelfOf(saved)).toEqual(saved);
    config.getShelves.mockRejectedValue(new Error('db down'));
    await expect(importShelfOf(saved)).rejects.toBeInstanceOf(ShelfSettingsError);
    await expect(importShelfOf({})).rejects.toBeInstanceOf(ShelfSettingsError);
  });

  describe('a book without a saved library (requested before the libraries were set up)', () => {
    const book = { audibleAsin: 'B0OPENREQ1', title: 'Buch' };
    const DE = { shelfLibraryId: 'de-lib', shelfMediaPath: path.join('placeholder') };
    beforeEach(() => { DE.shelfMediaPath = path.join(root, 'media'); });

    it('goes to the library that matches it', async () => {
      const details = async () => ({ language: 'German', primaryGenres: ['Krimis & Thriller'] });
      expect(await importShelfOf(book, { details })).toEqual(DE);
    });

    it('stops when none matches or the lookup finds nothing, instead of using the global folder', async () => {
      await expect(importShelfOf(book, { details: async () => ({ language: 'French' }) })).rejects.toBeInstanceOf(ShelfUndecidedError);
      await expect(importShelfOf(book)).rejects.toThrow(/^No library chosen: /);
    });

    it('goes to the only library', async () => {
      config.getShelves.mockResolvedValue([shelf('en-lib', 'en', '/m/english')]);
      expect(await importShelfOf(book)).toEqual({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/english' });
    });

    it('an ebook goes to the library that holds the audiobook, whatever the language says', async () => {
      prismaMock.plexLibrary.findFirst.mockResolvedValue({ plexLibraryId: 'de-lib' });
      expect(await importShelfOf(book, { besideAudiobook: true, details: async () => ({ language: 'English' }) })).toEqual(DE);
      expect(prismaMock.plexLibrary.findFirst.mock.calls[0][0].where.plexLibraryId).toEqual({ in: ['en-lib', 'de-lib'] });
    });

    it('an ebook of a book in no library and with no match is still delivered', async () => {
      prismaMock.plexLibrary.findFirst.mockResolvedValue(null);
      expect(await importShelfOf(book, { besideAudiobook: true })).toEqual({ shelfLibraryId: null, shelfMediaPath: null });
    });
  });

  it('is none on Plex and without libraries', async () => {
    const none = { shelfLibraryId: null, shelfMediaPath: null };
    config.getShelves.mockResolvedValue([]);
    expect(await importShelfOf({})).toEqual(none);
    config.getBackendMode.mockResolvedValue('plex');
    expect(await importShelfOf({ shelfLibraryId: 'en-lib', shelfMediaPath: '/m/english' })).toEqual(none);
  });
});

describe('resolveShelfForSavedBook', () => {
  const details = async () => ({ language: 'english', primaryGenres: [] });

  it('routes a book again whose saved shelf is no longer configured', async () => {
    const saved = { shelfLibraryId: 'gone', shelfMediaPath: '/m/gone' };
    expect(await resolveShelfForSavedBook({ asin: 'B0SAVED001', title: 'Book', saved, details })).toMatchObject({ shelfLibraryId: 'en-lib' });
  });

  it('a download folder inside a shelf folder is not a delivered book of that shelf', async () => {
    prismaMock.configuration.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) => {
      const value = { download_dir: path.join(root, 'media', 'downloads'), media_dir: path.join(root, 'media') }[where.key];
      return value ? { key: where.key, value } : null;
    });
    const inDownloads = { asin: 'B0SAVED002', title: 'Book', details, folderPath: path.join(root, 'media', 'downloads', 'Buch') };
    expect(await resolveShelfForSavedBook(inDownloads)).toMatchObject({ shelfLibraryId: 'en-lib' });
    expect(await resolveShelfForSavedBook({ ...inDownloads, folderPath: path.join(root, 'media', 'Buch') })).toMatchObject({ shelfLibraryId: 'de-lib' });
  });
});

describe('shelfColumns', () => {
  it('writes both columns or none', () => {
    expect(shelfColumns({ shelfMediaPath: null, shelfLibraryId: 'a' })).toEqual({ shelfMediaPath: null, shelfLibraryId: 'a' });
    expect(shelfColumns({ shelfMediaPath: null, shelfLibraryId: null })).toEqual({});
  });
});
