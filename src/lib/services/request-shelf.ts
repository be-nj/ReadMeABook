/**
 * Component: Request Shelf Routing (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * The shelf a requested book is filed into, for every path that creates a request with its book
 * (plain requests: request-creator.service.ts; Interactive Search picks: request-with-torrent;
 * manual and bulk imports and BookDate swipes: resolveShelfForSavedBook).
 * Stored on the audiobook, so the organize step imports into that shelf's folder and scans its library.
 */

import { getConfigService, type Shelf } from '@/lib/services/config.service';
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

/** The deepest shelf whose media folder holds the path */
function shelfOfFolder(folderPath: string, shelves: Shelf[]): Shelf | undefined {
  const root = (s: Shelf) => s.mediaPath.replace(/\/+$/, '');
  return shelves
    .filter((s) => s.mediaPath && (folderPath === root(s) || folderPath.startsWith(`${root(s)}/`)))
    .sort((a, b) => root(b).length - root(a).length)[0];
}

export interface SavedBookShelfInput extends Pick<RequestShelfInput, 'asin' | 'title' | 'shelfOverride' | 'force'> {
  /** The shelf already stored on the audiobook row, if any */
  saved?: { shelfMediaPath?: string | null; shelfLibraryId?: string | null } | null;
  /** The folder being imported (absolute, `/`-separated) */
  folderPath?: string;
  /** Looks up the book's language and genres; called only when the routing needs them */
  details: () => Promise<{ language?: string | null; genres?: string[] | null } | null>;
}

/**
 * The shelf for a book that is imported from disk or swiped, in this order: the shelf chosen in the
 * dialog; the shelf whose folder already holds the files (an import in place stays there); the shelf
 * saved on the book; the one matching its language and audience. A failed lookup never fails the import.
 */
export async function resolveShelfForSavedBook(book: SavedBookShelfInput): Promise<RequestShelfResult> {
  let shelves: Shelf[];
  try {
    shelves = await getConfigService().getShelves();
  } catch (error) {
    logger.warn(`Shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    shelves = [];
  }
  const saved = { shelfMediaPath: book.saved?.shelfMediaPath ?? null, shelfLibraryId: book.saved?.shelfLibraryId ?? null };
  if (shelves.length === 0) return { ok: true, ...saved };

  if (!shelves.some((s) => s.libraryId === book.shelfOverride)) {
    const holder = book.folderPath ? shelfOfFolder(book.folderPath, shelves) : undefined;
    if (holder) return { ok: true, shelfMediaPath: holder.mediaPath, shelfLibraryId: holder.libraryId || null };
    if (saved.shelfMediaPath || saved.shelfLibraryId) return { ok: true, ...saved };
  }

  let details: Awaited<ReturnType<SavedBookShelfInput['details']>> = null;
  try {
    details = await book.details();
  } catch (error) {
    logger.warn(`Details lookup for shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
  return resolveRequestShelf({ ...book, language: details?.language, genres: details?.genres });
}
