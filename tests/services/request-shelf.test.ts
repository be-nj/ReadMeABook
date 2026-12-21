/**
 * Component: Shelf for imported and swiped books Tests (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Order: chosen shelf, the shelf whose folder holds the files, the saved shelf, automatic routing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const getShelvesMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves: getShelvesMock }) }));

import { resolveShelfForSavedBook } from '@/lib/services/request-shelf';

const shelf = (libraryId: string, language: string, audience: string, region: string, mediaPath: string) =>
  ({ libraryId, language, audience, region, regions: [region], mediaPath, isPrimary: libraryId === 'en-lib' });
const SHELVES = [
  shelf('en-lib', 'en', 'adult', 'us', '/m/books-english'),
  shelf('de-lib', 'de', 'adult', 'de', '/m/books'),
  shelf('kids-lib', 'de', 'kids', 'de', '/m/kids'),
];
const german = vi.fn(async () => ({ language: 'german', genres: [] as string[] }));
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

  it('no shelves, unreadable shelves or a failed lookup never fail the import', async () => {
    const unrouted = { ok: true, shelfMediaPath: null, shelfLibraryId: null };
    const details = async () => { throw new Error('offline'); };
    expect(await resolveShelfForSavedBook({ ...book, details })).toEqual(unrouted);
    getShelvesMock.mockResolvedValue([]);
    expect(await resolveShelfForSavedBook(book)).toEqual(unrouted);
    getShelvesMock.mockRejectedValue(new Error('db down'));
    expect(await resolveShelfForSavedBook(book)).toEqual(unrouted);
    expect(german).not.toHaveBeenCalled();
  });
});
