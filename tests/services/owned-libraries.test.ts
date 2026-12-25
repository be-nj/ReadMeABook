/**
 * Component: Owned Libraries Tests (a library that was turned off no longer owns its books)
 * Documentation: documentation/features/multi-library-prd.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const getShelves = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves }) }));
vi.mock('@/lib/services/reported-issue.service', () => ({ getOpenIssuesByAsins: async () => new Map() }));
vi.mock('@/lib/services/works.service', () => ({ getSiblingAsins: async () => new Map() }));

const { deliveredToDisabledLibrary, ownedRows } = await import('@/lib/services/owned-libraries');
const { enrichAudiobooksWithMatches, findPlexMatch } = await import('@/lib/utils/audiobook-matcher');
const { getImportBlock } = await import('@/lib/utils/bulk-import-checks');
const { libraryHolding } = await import('@/lib/services/library-access.service');

const ASIN = 'B0OWNEDLIB';
const book = { asin: ASIN, title: 'Book', author: 'Author' };
const rows = [{ plexGuid: 'item-off', asin: ASIN, title: 'Book', author: 'Author', plexLibraryId: 'off-lib' }];
/** Applies the library condition the way the database would */
const rowsIn = (where: { plexLibraryId?: { in: string[] } }) => rows.filter((r) => !where.plexLibraryId || where.plexLibraryId.in.includes(r.plexLibraryId));

beforeEach(() => {
  vi.clearAllMocks();
  getShelves.mockResolvedValue([{ libraryId: 'on-lib' }]);
  prismaMock.plexLibrary.findMany.mockImplementation(async ({ where }: { where: { plexLibraryId?: { in: string[] } } }) => rowsIn(where));
  prismaMock.audiobook.findMany.mockResolvedValue([]);
  prismaMock.request.findMany.mockResolvedValue([]);
  prismaMock.request.count.mockResolvedValue(0);
});

describe('ownedRows', () => {
  it('limits to the configured libraries, and to nothing when there are none or they cannot be read', async () => {
    expect(await ownedRows()).toEqual({ plexLibraryId: { in: ['on-lib'] } });
    getShelves.mockResolvedValue([]);
    expect(await ownedRows()).toEqual({});
    getShelves.mockRejectedValue(new Error('db down'));
    expect(await ownedRows()).toEqual({});
  });
});

describe('a book only in a library that is off', () => {
  it('is not owned anywhere, and is again once the library is back', async () => {
    expect(await findPlexMatch(book)).toBeNull();
    expect((await enrichAudiobooksWithMatches([book]))[0].isAvailable).toBe(false);
    expect((await getImportBlock(ASIN)).inLibrary).toBe(false);

    getShelves.mockResolvedValue([{ libraryId: 'on-lib' }, { libraryId: 'off-lib' }]);
    expect(await findPlexMatch(book)).toMatchObject({ plexGuid: 'item-off' });
    expect((await getImportBlock(ASIN)).inLibrary).toBe(true);
  });

  it('is not held by the request that delivered it there', async () => {
    prismaMock.audiobook.findMany.mockResolvedValue([{ absItemId: 'item-off' }]);
    expect(await deliveredToDisabledLibrary(ASIN)).toBe(true);
    expect(await libraryHolding(book, true)).toBeNull();

    getShelves.mockResolvedValue([{ libraryId: 'off-lib' }]);
    expect(await libraryHolding(book, true)).toEqual({ via: 'request' });
  });

  it('a delivered book without a known library item stays held', async () => {
    expect(await libraryHolding(book, true)).toEqual({ via: 'request' });
    prismaMock.audiobook.findMany.mockResolvedValue([{ absItemId: 'item-unknown' }]);
    rows.length = 0;
    expect(await deliveredToDisabledLibrary(ASIN)).toBe(false);
    rows.push({ plexGuid: 'item-off', asin: ASIN, title: 'Book', author: 'Author', plexLibraryId: 'off-lib' });
  });
});
