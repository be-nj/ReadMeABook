/**
 * Component: Library Records of a Book (plex_library rows)
 * Documentation: documentation/admin-features/request-deletion.md
 */

import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';

/**
 * The plex_library rows that go when a book's library content is deleted: those with its ASIN. With a
 * known Audiobookshelf item only in that item's library: a copy in another shelf's library still exists,
 * so the book stays owned there. Null when the book has neither.
 */
export async function ownLibraryRecords(book: {
  audibleAsin: string | null;
  absItemId?: string | null;
}): Promise<Prisma.PlexLibraryWhereInput | null> {
  const byAsin = book.audibleAsin
    ? { OR: [{ asin: book.audibleAsin }, { plexGuid: { contains: book.audibleAsin } }] }
    : null;
  if (!book.absItemId) return byAsin;
  const item = await prisma.plexLibrary.findUnique({ where: { plexGuid: book.absItemId }, select: { plexLibraryId: true } });
  if (!item) return byAsin;
  return {
    OR: [{ plexGuid: book.absItemId }, ...(byAsin ? [{ plexLibraryId: item.plexLibraryId, ...byAsin }] : [])],
  };
}
