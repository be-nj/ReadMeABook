/**
 * Component: Shelf Route Preview API
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Given an ASIN, previews which shelf a request would be routed into (so the
 * request dialog can show the destination and offer an override). Returns the
 * configured shelves with display labels, the auto-resolved shelf, and the
 * derived language/audience. Any authenticated user.
 */

import { NextRequest, NextResponse } from 'next/server';
import { COMPLETED_STATUSES } from '@/lib/constants/request-statuses';
import { parseAudibleRegion, resolveAudiobookDetails } from '@/lib/services/audible-details-resolver';
import { getConfigService } from '@/lib/services/config.service';
import { selectShelf } from '@/lib/utils/shelf-router';
import { configuredShelfOf, savedShelfSuits } from '@/lib/services/request-shelf';
import { fetchLibraryNames, summarizeShelves } from '@/lib/services/shelf-labels';
import { requireAuth } from '@/lib/middleware/auth';
import { prisma } from '@/lib/db';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('API.Audiobooks.ShelfRoute');

/**
 * GET /api/audiobooks/[asin]/shelf-route
 * `resolved` is the shelf saved on the book while it is configured and suits the book's audience, else the automatic match; server paths are not sent.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ asin: string }> }
) {
  return requireAuth(request, async () => {
    try {
      const { asin } = await params;
      if (!asin) {
        return NextResponse.json(
          { error: 'ValidationError', message: 'ASIN is required' },
          { status: 400 }
        );
      }

      const shelves = await getConfigService().getShelves();

      // No multi-library config: nothing to preview/override.
      if (shelves.length === 0) {
        return NextResponse.json({ shelves: [], resolved: null, reason: null, language: '', audience: 'adult' });
      }

      // Derive the book's language/categories from Audnexus (same source the request
      // creator uses), then run the pure router.
      const lookUp = async () => {
        try {
          const preferredRegion = parseAudibleRegion(request?.nextUrl?.searchParams?.get('region'));
          return (await resolveAudiobookDetails(asin, preferredRegion))?.audiobook ?? null;
        } catch (error) {
          logger.warn(`Failed to fetch details for ${asin}: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        }
      };
      const [details, names, book, open] = await Promise.all([
        lookUp(),
        fetchLibraryNames(),
        prisma.audiobook.findFirst({ where: { audibleAsin: asin }, select: { shelfMediaPath: true, shelfLibraryId: true } }),
        prisma.request.findFirst({
          where: { audiobook: { audibleAsin: asin }, type: 'audiobook', deletedAt: null, status: { notIn: [...COMPLETED_STATUSES, 'cancelled', 'denied'] } },
          select: { id: true },
        }),
      ]);

      const route = selectShelf({ language: details?.language, primaryGenres: details?.primaryGenres }, shelves);
      // As for a new request (request-shelf.ts: recheckSaved); an open request keeps its library
      const saved = configuredShelfOf(book, shelves);
      const keepSaved = saved && (open || shelves.length === 1 || savedShelfSuits(saved, details?.primaryGenres));
      const resolved = keepSaved ? saved : route.shelf;

      return NextResponse.json({
        shelves: summarizeShelves(shelves, names),
        resolved: resolved ? { libraryId: resolved.libraryId } : null,
        reason: resolved ? null : route.reason ?? null,
        language: route.language,
        audience: route.audience,
      });
    } catch (error) {
      logger.error('Failed to preview shelf route', { error: error instanceof Error ? error.message : String(error) });
      return NextResponse.json(
        { error: 'ShelfRouteError', message: 'Failed to preview shelf route' },
        { status: 500 }
      );
    }
  });
}
