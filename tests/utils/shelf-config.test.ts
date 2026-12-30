/**
 * Component: Shelf Configuration Tests
 * Documentation: documentation/settings-pages.md
 */

import { describe, expect, it } from 'vitest';
import {
  legacyShelves, normalizeShelf, parseLegacyLibraryIds, parseStoredShelves, sameFolder, shelfConfigError, shelfConfigWarnings, withOnePrimary,
} from '@/lib/utils/shelf-config';

const shelf = (over: Record<string, unknown> = {}) =>
  normalizeShelf({ libraryId: 'lib-a', regions: ['de'], audience: 'adult', mediaPath: '/media/a', ...over })!;
import { parseShelfMediaDirs } from '@/lib/utils/media-dir';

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
    ['listed twice', [shelf(), shelf()], /"lib-a" is listed more than once/],
    ['no path', [shelf({ mediaPath: ' ' })], /"lib-a" needs a media output path/],
    ['relative path', [shelf({ mediaPath: 'media/a' })], /must be absolute/],
    ['filesystem root', [shelf({ mediaPath: '//' })], /filesystem root/],
    ['download directory', [shelf({ mediaPath: '/downloads/' })], /download directory/],
  ])('names the library: %s', (_name, shelves, message) => {
    expect(shelfConfigError(shelves, '/downloads')).toMatch(message);
  });

  it('refuses one folder for different audiences, and shows the library name when it is known', () => {
    const shelves = [shelf({ name: 'Hörbücher' }), shelf({ libraryId: 'lib-b', audience: 'kids', mediaPath: '/media/a/' })];
    expect(shelfConfigError(shelves, null)).toBe('Libraries "Hörbücher" and "lib-b" are for different audiences and need different media output paths');
  });

  it('compares folders without trailing slashes', () => {
    expect(sameFolder('/media/a/', '/media/a')).toBe(true);
    expect(sameFolder('/media/a', '/media/ab')).toBe(false);
  });
});

describe('shelfConfigWarnings', () => {
  const kids = (over: Record<string, unknown> = {}) => shelf({ libraryId: 'lib-k', audience: 'kids', mediaPath: '/media/kids', ...over });

  it('is silent for separate folders and different audiences or languages', () => {
    expect(shelfConfigWarnings([shelf(), kids(), shelf({ libraryId: 'lib-en', regions: ['us'], mediaPath: '/media/ab' })])).toEqual([]);
  });

  it('names nested folders and shared folders', () => {
    expect(shelfConfigWarnings([shelf(), kids({ mediaPath: '/media/a/kids' })])).toEqual([expect.stringMatching(/folder of "lib-k" is inside the folder of "lib-a"/)]);
    expect(shelfConfigWarnings([shelf(), shelf({ libraryId: 'lib-en', regions: ['us'] })])).toEqual([expect.stringMatching(/same media output path/)]);
  });

  it('two libraries for the same books: names the one that gets them', () => {
    const second = shelf({ libraryId: 'lib-b', mediaPath: '/media/b' });
    expect(shelfConfigWarnings([shelf(), second])).toEqual([expect.stringMatching(/New books go to "lib-a"/)]);
    expect(shelfConfigWarnings([shelf(), { ...second, isPrimary: true }])).toEqual([expect.stringMatching(/New books go to "lib-b"/)]);
  });
});

describe('parseShelfMediaDirs', () => {
  it('reads a media folder the way getShelves() does, and refuses a value that is no list', () => {
    const raw = JSON.stringify([{ libraryId: 'lib-a', mediaPath: ' /books/a ' }, { libraryId: 'lib-b', mediaPath: '/books/a' }, null]);
    expect(parseShelfMediaDirs(raw)).toEqual(parseStoredShelves(raw).slice(0, 1).map((s) => s.mediaPath));
    expect(() => parseShelfMediaDirs('{}')).toThrow('not a list');
  });
});
