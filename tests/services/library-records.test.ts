/**
 * Component: Library Records of a Book Tests
 * Documentation: documentation/admin-features/request-deletion.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));

const { ownLibraryRecords } = await import('@/lib/services/library-records');
const BY_ASIN = { OR: [{ asin: 'B0RECORD01' }, { plexGuid: { contains: 'B0RECORD01' } }] };

describe('ownLibraryRecords', () => {
  beforeEach(() => vi.clearAllMocks());

  it('with a known item stays in its library, so a copy on another shelf stays owned', async () => {
    prismaMock.plexLibrary.findUnique.mockResolvedValue({ plexLibraryId: 'de-lib' });
    expect(await ownLibraryRecords({ audibleAsin: 'B0RECORD01', absItemId: 'item-1' })).toEqual({
      OR: [{ plexGuid: 'item-1' }, { plexLibraryId: 'de-lib', ...BY_ASIN }],
    });
    expect(await ownLibraryRecords({ audibleAsin: null, absItemId: 'item-1' })).toEqual({ OR: [{ plexGuid: 'item-1' }] });
  });

  it('without one goes by the ASIN alone, and has nothing without both', async () => {
    expect(await ownLibraryRecords({ audibleAsin: 'B0RECORD01' })).toEqual(BY_ASIN);
    prismaMock.plexLibrary.findUnique.mockResolvedValue(null);
    expect(await ownLibraryRecords({ audibleAsin: 'B0RECORD01', absItemId: 'item-gone' })).toEqual(BY_ASIN);
    expect(await ownLibraryRecords({ audibleAsin: null })).toBeNull();
  });
});

describe('deleteLibraryRecords by title and author', () => {
  const rows = [
    { id: 'row-de', title: 'Same Title', author: 'Author', plexLibraryId: 'de-lib' },
    { id: 'row-en', title: 'Same Title', author: 'Author', plexLibraryId: 'en-lib' },
  ];
  const book = { title: 'Same Title', author: 'Author', audibleAsin: null };
  const deleted = () => prismaMock.plexLibrary.delete.mock.calls.map(([{ where }]: [{ where: { id: string } }]) => where.id);

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.plexLibrary.findMany.mockImplementation(async ({ where }: { where: { plexLibraryId?: string } }) =>
      rows.filter((row) => !where.plexLibraryId || row.plexLibraryId === where.plexLibraryId));
  });

  it('keeps the record of an equally named book in another library', async () => {
    const { deleteLibraryRecords } = await import('@/lib/services/request-delete-files');
    await deleteLibraryRecords({ ...book, shelfLibraryId: 'de-lib' });
    expect(deleted()).toEqual(['row-de']);
  });

  it('without a saved library goes by title and author alone', async () => {
    const { deleteLibraryRecords } = await import('@/lib/services/request-delete-files');
    await deleteLibraryRecords(book);
    expect(deleted()).toEqual(['row-de', 'row-en']);
  });
});
