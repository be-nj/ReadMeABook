/**
 * Component: Holding Library (which configured library has the book now)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * For a book without a saved shelf: delivered before shelves existed, or added outside RMAB.
 */

import { prisma } from '@/lib/db';
import type { Shelf } from '@/lib/services/config.service';

export interface HeldBook {
  audibleAsin?: string | null;
  plexGuid?: string | null;
  absItemId?: string | null;
}

/** The library id of the shelf whose synced library holds the book, or null */
export async function holdingShelfId(book: HeldBook, shelves: Shelf[]): Promise<string | null> {
  const itemIds = [book.absItemId, book.plexGuid].filter((id): id is string => !!id);
  const matches = [
    ...(itemIds.length > 0 ? [{ plexGuid: { in: itemIds } }] : []),
    ...(book.audibleAsin ? [{ asin: { equals: book.audibleAsin, mode: 'insensitive' as const } }] : []),
  ];
  if (matches.length === 0) return null;
  const owner = await prisma.plexLibrary.findFirst({
    where: { plexLibraryId: { in: shelves.map((s) => s.libraryId) }, OR: matches },
    select: { plexLibraryId: true },
  });
  return owner?.plexLibraryId ?? null;
}
