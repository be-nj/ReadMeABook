/**
 * Component: Owned Libraries (which plex_library rows count as owned)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * A book is owned while it is in any configured shelf's library. Turning a library off keeps its cached
 * rows, so delivered requests stay linked and turning it on again restores everything, but its books no
 * longer count as owned.
 */

import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { getConfigService } from '@/lib/services/config.service';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('OwnedLibraries');

/** The configured library ids; null when every row counts (Plex, nothing configured, settings unreadable) */
async function ownedLibraryIds(): Promise<string[] | null> {
  try {
    const ids = (await getConfigService().getShelves()).map((s) => s.libraryId);
    return ids.length > 0 ? ids : null;
  } catch (error) {
    logger.debug(`Libraries not read; every cached row counts as owned: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** Condition for an ownership query on plex_library: only rows of the configured libraries */
export async function ownedRows(): Promise<Prisma.PlexLibraryWhereInput> {
  const ids = await ownedLibraryIds();
  return ids ? { plexLibraryId: { in: ids } } : {};
}

/** True when the delivered book is linked to library items, and all of them are in libraries that are off */
export async function deliveredToDisabledLibrary(asin: string): Promise<boolean> {
  const ids = await ownedLibraryIds();
  if (!ids || !asin) return false;
  const books = await prisma.audiobook.findMany({ where: { audibleAsin: asin, absItemId: { not: null } }, select: { absItemId: true } });
  if (books.length === 0) return false;
  const rows = await prisma.plexLibrary.findMany({ where: { plexGuid: { in: books.map((b) => b.absItemId!) } }, select: { plexLibraryId: true } });
  return rows.length > 0 && rows.every((row) => !ids.includes(row.plexLibraryId));
}
