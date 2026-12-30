/**
 * Component: Open Requests of a Changed Shelf
 * Documentation: documentation/features/multi-library-prd.md
 *
 * A request keeps the library it was filed into. When a library turns into one for a younger audience,
 * its open requests were never checked against that audience: the settings save names them.
 */

import { prisma } from '@/lib/db';
import type { Shelf } from '@/lib/services/config.service';
import { COMPLETED_STATUSES } from '@/lib/constants/request-statuses';
import { isAudienceDowngrade } from '@/lib/utils/shelf-router';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('ShelfOpenRequests');

const SHOWN_TITLES = 5;

/** One warning per library that now has a younger audience and still has open requests. Never fails the save. */
export async function openRequestWarnings(before: Shelf[], after: Shelf[]): Promise<string[]> {
  const younger = after.filter((shelf) => {
    const old = before.find((s) => s.libraryId === shelf.libraryId);
    return old && isAudienceDowngrade(old.audience, shelf.audience);
  });
  if (younger.length === 0) return [];
  try {
    const open = await prisma.request.findMany({
      where: {
        type: 'audiobook',
        deletedAt: null,
        status: { notIn: [...COMPLETED_STATUSES, 'cancelled', 'denied'] },
        audiobook: { shelfLibraryId: { in: younger.map((s) => s.libraryId) } },
      },
      select: { audiobook: { select: { title: true, shelfLibraryId: true } } },
    });
    return younger.flatMap((shelf) => {
      const titles = [...new Set(open.filter((r) => r.audiobook.shelfLibraryId === shelf.libraryId).map((r) => r.audiobook.title))];
      if (titles.length === 0) return [];
      const shown = titles.slice(0, SHOWN_TITLES).map((t) => `"${t}"`).join(', ');
      const more = titles.length > SHOWN_TITLES ? ` and ${titles.length - SHOWN_TITLES} more` : '';
      return [`Open requests still go to "${shelf.name || shelf.libraryId}", which is now a ${shelf.audience} library: ${shown}${more}. Check whether they belong there.`];
    });
  } catch (error) {
    logger.warn(`Open requests of a changed library could not be read: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
