/**
 * Component: Shelf for imported and swiped books Tests (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Order: chosen shelf, the shelf whose folder holds the files, the saved shelf, automatic routing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const getShelvesMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves: getShelvesMock }) }));

import { resolveShelfForSavedBook, ShelfSettingsError } from '@/lib/services/request-shelf';

const shelf = (libraryId: string, language: string, audience: string, region: string, mediaPath: string) =>
  ({ libraryId, language, audience, region, regions: [region], mediaPath, isPrimary: libraryId === 'en-lib' });
const SHELVES = [
  shelf('en-lib', 'en', 'adult', 'us', '/m/books-english'),
  shelf('de-lib', 'de', 'adult', 'de', '/m/books'),
  shelf('kids-lib', 'de', 'kids', 'de', '/m/kids'),
];
const german = vi.fn(async () => ({ language: 'german', primaryGenres: [] as string[] }));
const book = { asin: 'B0SHELF001', title: 'Buch', details: german };
const EN = { ok: true, shelfMediaPath: '/m/books-english', shelfLibraryId: 'en-lib' };
const DE = { ok: true, shelfMediaPath: '/m/books', shelfLibraryId: 'de-lib' };

beforeEach(() => {
  vi.clearAllMocks();
  getShelvesMock.mockResolvedValue(SHELVES);
});

describe('resolveShelfForSavedBook', () => {
  it('routes by language when nothing else decides', async () => {
    expect(await resolveShelfForSavedBook({ ...book, folderPath: '/downloads/Buch' })).toEqual(DE);
  });

  it('the chosen shelf wins over the folder and the saved shelf', async () => {
    const saved = { shelfMediaPath: '/m/books', shelfLibraryId: 'de-lib' };
    expect(await resolveShelfForSavedBook({ ...book, saved, folderPath: '/m/books/Buch', shelfOverride: 'en-lib' })).toEqual(EN);
  });

  it('files already in a shelf folder stay in that shelf, without a lookup', async () => {
    expect(await resolveShelfForSavedBook({ ...book, folderPath: '/m/books-english/Autor/Buch' })).toEqual(EN);
    expect(await resolveShelfForSavedBook({ ...book, folderPath: '/m/books' })).toEqual(DE);
    expect(german).not.toHaveBeenCalled();
  });

  it('keeps the shelf saved on the book, without a lookup', async () => {
    const saved = { shelfMediaPath: '/m/books-english', shelfLibraryId: 'en-lib' };
    expect(await resolveShelfForSavedBook({ ...book, saved })).toEqual(EN);
    expect(german).not.toHaveBeenCalled();
  });

  it('refuses a chosen shelf for a younger audience unless forced', async () => {
    expect(await resolveShelfForSavedBook({ ...book, shelfOverride: 'kids-lib' })).toMatchObject({ ok: false, reason: 'unsafe_audience_override' });
    expect(await resolveShelfForSavedBook({ ...book, shelfOverride: 'kids-lib', force: true })).toMatchObject({ ok: true, shelfLibraryId: 'kids-lib' });
  });

  it('several shelves and none matching: the library has to be chosen', async () => {
    const choose = { ok: true, shelfMediaPath: null, shelfLibraryId: null, needsChoice: true };
    expect(await resolveShelfForSavedBook({ ...book, details: async () => { throw new Error('offline'); } })).toEqual(choose);
    expect(await resolveShelfForSavedBook({ ...book, details: async () => ({ language: 'french', primaryGenres: [] }) })).toEqual(choose);
    getShelvesMock.mockResolvedValue([SHELVES[0], SHELVES[2]]); // German: only a younger shelf
    expect(await resolveShelfForSavedBook(book)).toEqual(choose);
  });

  it('a single shelf takes every book, whatever its language', async () => {
    getShelvesMock.mockResolvedValue([SHELVES[0]]);
    expect(await resolveShelfForSavedBook(book)).toEqual(EN);
  });

  describe('a kids shelf saved on the book', () => {
    const saved = { shelfMediaPath: '/m/kids', shelfLibraryId: 'kids-lib' };
    const adult = { ...book, saved, details: async () => ({ language: 'german', primaryGenres: ['Krimis & Thriller'] }) };
    const KIDS = { ok: true, shelfMediaPath: '/m/kids', shelfLibraryId: 'kids-lib' };

    it('is not reused for a new request of an adult book', async () => {
      expect(await resolveShelfForSavedBook({ ...adult, recheckSaved: true })).toEqual(DE);
    });

    it('is not reused either while the audience is unknown', async () => {
      expect(await resolveShelfForSavedBook({ ...adult, details: async () => null, recheckSaved: true })).toMatchObject({ needsChoice: true });
    });

    it('is reused for a kids book', async () => {
      const details = async () => ({ language: 'german', primaryGenres: ['Kinder-Hörbücher'] });
      expect(await resolveShelfForSavedBook({ ...adult, details, recheckSaved: true })).toEqual(KIDS);
    });

    it('stays for the open request it was chosen for', async () => {
      expect(await resolveShelfForSavedBook(adult)).toEqual(KIDS);
    });
  });

  it('a refusal names who book and library are for, and what to do', async () => {
    const adultBook = { ...book, details: async () => ({ language: 'german', primaryGenres: ['Krimis & Thriller'] }), shelfOverride: 'kids-lib' };
    expect(await resolveShelfForSavedBook(adultBook)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/is for adults, and this library is for children\. Choose another library, or have an admin confirm this one\.$/),
    });
  });

  it('an unknown audience needs a force for a kids shelf, and the message says it is unknown', async () => {
    const unknown = { ...book, details: async () => null, shelfOverride: 'kids-lib' };
    expect(await resolveShelfForSavedBook(unknown)).toMatchObject({ ok: false, reason: 'unsafe_audience_override', message: expect.stringContaining('unknown') });
    expect(await resolveShelfForSavedBook({ ...unknown, force: true })).toMatchObject({ ok: true, shelfLibraryId: 'kids-lib' });
  });

  it('without shelves the book goes to the global folder; unreadable settings are an error, not "no shelves"', async () => {
    getShelvesMock.mockResolvedValue([]);
    expect(await resolveShelfForSavedBook(book)).toEqual({ ok: true, shelfMediaPath: null, shelfLibraryId: null });
    getShelvesMock.mockRejectedValue(new Error('db down'));
    await expect(resolveShelfForSavedBook(book)).rejects.toBeInstanceOf(ShelfSettingsError);
    expect(german).not.toHaveBeenCalled();
  });
});
