/**
 * Component: Request Shelf Routing (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * The shelf a requested book is filed into, for every path that creates a request with its book
 * (plain requests: request-creator.service.ts; Interactive Search picks: request-with-torrent).
 * Stored on the audiobook, so the organize step imports into that shelf's folder and scans its library.
 */

import { getConfigService } from '@/lib/services/config.service';
import { guessAudience, isAudienceDowngrade, selectShelf } from '@/lib/utils/shelf-router';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('RequestShelf');

export interface RequestShelfInput {
  asin: string;
  title: string;
  /** From the looked-up book details; without a language no shelf is chosen automatically */
  language?: string | null;
  genres?: string[] | null;
  /** Explicit shelf (library id) from the request dialog; wins over automatic routing */
  shelfOverride?: string;
  /** Allow an override into a shelf for a younger audience; callers must verify the user is an admin */
  force?: boolean;
}

export type RequestShelfResult =
  /** Both null: no shelf matched (or none configured), the book goes to the global media_dir */
  | { ok: true; shelfMediaPath: string | null; shelfLibraryId: string | null }
  | { ok: false; reason: 'unsafe_audience_override'; message: string };

const UNROUTED: RequestShelfResult = { ok: true, shelfMediaPath: null, shelfLibraryId: null };

export async function resolveRequestShelf(book: RequestShelfInput): Promise<RequestShelfResult> {
  // Best-effort: routing is optional and never fails a request
  let shelves: Awaited<ReturnType<ReturnType<typeof getConfigService>['getShelves']>>;
  try {
    shelves = await getConfigService().getShelves();
  } catch (error) {
    logger.warn(`Shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    return UNROUTED;
  }
  if (shelves.length === 0) return UNROUTED;

  const overridden = book.shelfOverride ? shelves.find((s) => s.libraryId === book.shelfOverride) : undefined;
  if (overridden) {
    // Never let a manual override file a book into a shelf for a younger audience than the book
    // itself (e.g. an adult title into a kids library) unless an admin explicitly forces it.
    const bookAudience = guessAudience(book.genres);
    if (isAudienceDowngrade(bookAudience, overridden.audience) && !book.force) {
      return {
        ok: false,
        reason: 'unsafe_audience_override',
        message: `"${book.title}" looks like a ${bookAudience} title; filing it into a ${overridden.audience} library is blocked. An admin can force this.`,
      };
    }
    logger.info(`Shelf override for "${book.title}" -> library ${overridden.libraryId}${book.force ? ' (forced)' : ''}`);
    return { ok: true, shelfMediaPath: overridden.mediaPath || null, shelfLibraryId: overridden.libraryId || null };
  }
  if (book.shelfOverride) {
    logger.warn(`Shelf override "${book.shelfOverride}" matched no configured shelf; falling back to auto-routing`);
  }

  const route = selectShelf({ language: book.language, genres: book.genres }, shelves);
  if (!route.shelf) {
    logger.info(`No shelf auto-matched for "${book.title}" (${route.reason}); will use default media path`);
    return UNROUTED;
  }
  return { ok: true, shelfMediaPath: route.shelf.mediaPath || null, shelfLibraryId: route.shelf.libraryId || null };
}
