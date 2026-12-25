/**
 * Component: Shelf Configuration Tests
 * Documentation: documentation/settings-pages.md
 */

import { describe, expect, it } from 'vitest';
import {
  legacyShelves, normalizeShelf, parseLegacyLibraryIds, parseStoredShelves, sameFolder, shelfConfigError, withOnePrimary,
} from '@/lib/utils/shelf-config';

const shelf = (over: Record<string, unknown> = {}) =>
  normalizeShelf({ libraryId: 'lib-a', regions: ['de'], audience: 'adult', mediaPath: '/media/a', ...over })!;

describe('normalizeShelf', () => {
  it('derives the language from the home store, whatever language was sent', () => {
    expect(shelf({ regions: ['uk', 'us'], language: 'de' })).toMatchObject({ language: 'en', region: 'uk', regions: ['uk', 'us'] });
  });

  it('keeps a sent language only without stores', () => {
    expect(shelf({ regions: [], language: 'fr' })).toMatchObject({ language: 'fr', region: '', regions: [] });
  });

  it('trims the media path, defaults the audience and refuses an entry without library id', () => {
    expect(shelf({ mediaPath: '  /media/a ', audience: 'toddler' })).toMatchObject({ mediaPath: '/media/a', audience: 'adult' });
    expect(normalizeShelf({ libraryId: '' })).toBeNull();
    expect(normalizeShelf(null)).toBeNull();
  });
});

describe('primary shelf', () => {
  it('is the first marked one, else the first', () => {
    const two = [shelf(), shelf({ libraryId: 'lib-b', isPrimary: true }), shelf({ libraryId: 'lib-c', isPrimary: true })];
    expect(withOnePrimary(two).map((s) => s.isPrimary)).toEqual([false, true, false]);
    expect(withOnePrimary([shelf(), shelf({ libraryId: 'lib-b' })]).map((s) => s.isPrimary)).toEqual([true, false]);
    expect(withOnePrimary([])).toEqual([]);
  });
});

describe('stored values', () => {
  it.each([null, '', 'not json', '{}', '[]', '[{"region":"de"}]'])('%j holds no shelves', (raw) => {
    expect(parseStoredShelves(raw)).toEqual([]);
  });

  it('reads the id list, else the single id', () => {
    expect(parseLegacyLibraryIds('["a","",3,"b"]', 'x')).toEqual(['a', 'b']);
    expect(parseLegacyLibraryIds('broken', 'x')).toEqual(['x']);
    expect(parseLegacyLibraryIds(null, null)).toEqual([]);
  });

  it('derives adult shelves from the ids with the configured store and folder', () => {
    expect(legacyShelves(['a', 'b'], 'de', '/media')).toEqual([
      { libraryId: 'a', language: 'de', audience: 'adult', region: 'de', regions: ['de'], mediaPath: '/media', isPrimary: true },
      { libraryId: 'b', language: 'de', audience: 'adult', region: 'de', regions: ['de'], mediaPath: '/media', isPrimary: false },
    ]);
    expect(legacyShelves(['a'], null, null)[0]).toMatchObject({ region: 'us', language: 'en', mediaPath: '' });
  });
});

describe('shelfConfigError', () => {
  it('accepts distinct libraries, also with a shared folder', () => {
    expect(shelfConfigError([shelf(), shelf({ libraryId: 'lib-b' })], '/downloads')).toBeNull();
  });

  it.each([
    ['listed twice', [shelf(), shelf()], /lib-a is listed more than once/],
    ['no path', [shelf({ mediaPath: ' ' })], /lib-a needs a media output path/],
    ['relative path', [shelf({ mediaPath: 'media/a' })], /must be absolute/],
    ['filesystem root', [shelf({ mediaPath: '//' })], /filesystem root/],
    ['download directory', [shelf({ mediaPath: '/downloads/' })], /download directory/],
  ])('names the library: %s', (_name, shelves, message) => {
    expect(shelfConfigError(shelves, '/downloads')).toMatch(message);
  });

  it('compares folders without trailing slashes', () => {
    expect(sameFolder('/media/a/', '/media/a')).toBe(true);
    expect(sameFolder('/media/a', '/media/ab')).toBe(false);
  });
});
