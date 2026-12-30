/**
 * Component: Request Shelf Routing (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * The shelf a requested book is filed into, for every path that creates a request with its book
 * (plain requests, Interactive Search picks, manual and bulk imports, BookDate swipes, replaced
 * reported books: resolveShelfForSavedBook). Stored on the audiobook as a pair (folder + library id);
 * the library id decides, and the folder is read from the current shelf settings when it is used, so
 * a corrected media path applies to books that are already saved (importShelfOf).
 */

import { getConfigService, type Shelf } from '@/lib/services/config.service';
import { guessAudience, isAudienceDowngrade, selectShelf } from '@/lib/utils/shelf-router';
import { sameFolder } from '@/lib/utils/shelf-config';
import { SHELF_REMOVED_PREFIX } from '@/lib/constants/shelf-removed';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('RequestShelf');

export interface RequestShelfInput {
  asin: string;
  title: string;
  /** From the looked-up book details; without a language no shelf is chosen automatically */
  language?: string | null;
  primaryGenres?: string[] | null;
  /** Explicit shelf (library id) from the request dialog; wins over automatic routing */
  shelfOverride?: string;
  /** Allow an override into a shelf for a younger audience; callers must verify the user is an admin */
  force?: boolean;
}

export type RequestShelfResult =
  /**
   * Both null: nothing to route (one library or none), the book goes to the global media_dir; with
   * `needsChoice` there are several shelves and none matches, so a person has to pick one first
   */
  | { ok: true; shelfMediaPath: string | null; shelfLibraryId: string | null; needsChoice?: true }
  | { ok: false; reason: 'unsafe_audience_override'; message: string };

const UNROUTED = { ok: true, shelfMediaPath: null, shelfLibraryId: null } as const;

/** Shown where a book can't be filed until someone picks its library */
export const SHELF_CHOICE_REQUIRED = 'No library matches this book\'s language and audience. Choose the library it goes to.';

/** Why a chosen shelf is refused: too young for the book, or the book's audience is not known */
function unsafeOverrideMessage(title: string, primaryGenres: string[] | null | undefined, bookAudience: string, shelfAudience: string): string {
  const reason = primaryGenres && primaryGenres.length > 0
    ? `"${title}" looks like ${bookAudience === 'adult' ? 'an' : 'a'} ${bookAudience} title`
    : `The audience of "${title}" is unknown (Audible could not be reached or lists no categories)`;
  return `${reason}; filing it into a ${shelfAudience} library is blocked. An admin can force this.`;
}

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
    const bookAudience = guessAudience(book.primaryGenres);
    if (isAudienceDowngrade(bookAudience, overridden.audience) && !book.force) {
      return {
        ok: false,
        reason: 'unsafe_audience_override',
        message: unsafeOverrideMessage(book.title, book.primaryGenres, bookAudience, overridden.audience),
      };
    }
    logger.info(`Shelf override for "${book.title}" -> library ${overridden.libraryId}${book.force ? ' (forced)' : ''}`);
    return { ok: true, ...pairOf(overridden) };
  }
  if (book.shelfOverride) {
    logger.warn(`Shelf override "${book.shelfOverride}" matched no configured shelf; falling back to auto-routing`);
  }

  const route = selectShelf({ language: book.language, primaryGenres: book.primaryGenres }, shelves);
  if (!route.shelf) {
    // One shelf behaves like a single library: every book is accepted
    if (shelves.length === 1) return UNROUTED;
    logger.info(`No shelf matches "${book.title}" (${route.reason}); it needs a manual choice`);
    return { ...UNROUTED, needsChoice: true };
  }
  return { ok: true, ...pairOf(route.shelf) };
}

/** The shelf stored on an audiobook row */
export interface SavedShelf {
  shelfMediaPath?: string | null;
  shelfLibraryId?: string | null;
}

/** The configured shelf a saved pair names: by library id, or by folder when no id was saved */
export function configuredShelfOf(saved: SavedShelf | null | undefined, shelves: Shelf[]): Shelf | undefined {
  if (saved?.shelfLibraryId) return shelves.find((s) => s.libraryId === saved.shelfLibraryId);
  if (saved?.shelfMediaPath) return shelves.find((s) => s.mediaPath && sameFolder(s.mediaPath, saved.shelfMediaPath!));
  return undefined;
}

const trimSlashes = (dir: string) => dir.replace(/\/+$/, '');

const pairOf = (shelf: Shelf) => ({ shelfMediaPath: shelf.mediaPath || null, shelfLibraryId: shelf.libraryId || null });

/** Audiobook columns for a resolved shelf: always both, so a folder never stays with another library's id. Empty when unrouted. */
export function shelfColumns(shelf: { shelfMediaPath: string | null; shelfLibraryId: string | null }) {
  if (!shelf.shelfMediaPath && !shelf.shelfLibraryId) return {};
  return { shelfMediaPath: shelf.shelfMediaPath, shelfLibraryId: shelf.shelfLibraryId };
}

/** Thrown by importShelfOf: nothing is imported until an admin picks another library or adds this one again */
export class ShelfRemovedError extends Error {
  constructor(library: string) {
    super(`${SHELF_REMOVED_PREFIX} this book was to be filed into "${library}", which is no longer enabled. Nothing was imported. `
      + 'Use Manual Import and pick another library, or enable the library again in Settings and retry.');
    this.name = 'ShelfRemovedError';
  }
}

/** The library's Audiobookshelf name, or its id when the server doesn't answer */
async function libraryName(libraryId: string): Promise<string> {
  const { fetchLibraryNames } = await import('@/lib/services/shelf-labels');
  return (await fetchLibraryNames())[libraryId] ?? libraryId;
}

/**
 * Folder and library an import of a saved book goes to now: the saved shelf with its current media
 * path. Throws ShelfRemovedError for a shelf that is no longer configured, unless `keepRemoved` (an ebook
 * stays beside its audiobook). Settings that can't be read keep the saved pair. Plex has no shelves: both
 * null (global media_dir).
 */
export async function importShelfOf(
  saved: SavedShelf,
  { keepRemoved = false }: { keepRemoved?: boolean } = {}
): Promise<{ shelfMediaPath: string | null; shelfLibraryId: string | null }> {
  const stored = { shelfMediaPath: saved.shelfMediaPath ?? null, shelfLibraryId: saved.shelfLibraryId ?? null };
  if (!stored.shelfMediaPath && !stored.shelfLibraryId) return stored;
  try {
    const config = getConfigService();
    if ((await config.getBackendMode()) === 'plex') return { shelfMediaPath: null, shelfLibraryId: null };
    const shelves = await config.getShelves();
    const shelf = configuredShelfOf(stored, shelves);
    if (shelf) return pairOf(shelf);
    if (stored.shelfLibraryId && shelves.length > 0) {
      if (!keepRemoved) throw new ShelfRemovedError(await libraryName(stored.shelfLibraryId));
      logger.warn(`Library ${stored.shelfLibraryId} is no longer enabled; using its saved folder`);
    }
  } catch (error) {
    if (error instanceof ShelfRemovedError) throw error;
    logger.warn(`Shelf settings could not be read; importing into the saved folder: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
  return stored;
}

/** The deepest shelf whose media folder holds the path */
function shelfOfFolder(folderPath: string, shelves: Shelf[]): Shelf | undefined {
  return shelves
    .filter((s) => s.mediaPath && (folderPath === trimSlashes(s.mediaPath) || folderPath.startsWith(`${trimSlashes(s.mediaPath)}/`)))
    .sort((a, b) => trimSlashes(b.mediaPath).length - trimSlashes(a.mediaPath).length)[0];
}

/** A download folder nested in a media folder holds downloads, not delivered books (rootKind) */
async function isDownloadFolder(folderPath: string): Promise<boolean> {
  try {
    const { loadImportRoots, realPath, rootKind } = await import('@/lib/utils/bulk-import-checks');
    return rootKind(await realPath(folderPath), await loadImportRoots()) === 'other';
  } catch {
    return false;
  }
}

export interface SavedBookShelfInput extends Pick<RequestShelfInput, 'asin' | 'title' | 'shelfOverride' | 'force'> {
  /** The shelf already stored on the audiobook row, if any */
  saved?: SavedShelf | null;
  /** The folder being imported (absolute, `/`-separated) */
  folderPath?: string;
  /** Looks up the book's language and top-level categories; called only when the routing needs them */
  details: () => Promise<{ language?: string | null; primaryGenres?: string[] | null } | null>;
}

/**
 * The shelf for a book, in this order: the shelf chosen in the dialog; the shelf whose folder already
 * holds the files (an import in place stays there); the shelf saved on the book, while it is still
 * configured; the one matching its language and audience. A failed lookup never fails the import.
 */
export async function resolveShelfForSavedBook(book: SavedBookShelfInput): Promise<RequestShelfResult> {
  const saved = { shelfMediaPath: book.saved?.shelfMediaPath ?? null, shelfLibraryId: book.saved?.shelfLibraryId ?? null };
  let shelves: Shelf[];
  try {
    shelves = await getConfigService().getShelves();
  } catch (error) {
    logger.warn(`Shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    shelves = [];
  }
  if (shelves.length === 0) return { ok: true, ...saved };

  if (!shelves.some((s) => s.libraryId === book.shelfOverride)) {
    const holder = book.folderPath ? shelfOfFolder(book.folderPath, shelves) : undefined;
    if (holder && !(await isDownloadFolder(book.folderPath!))) return { ok: true, ...pairOf(holder) };
    const current = configuredShelfOf(saved, shelves);
    if (current) return { ok: true, ...pairOf(current) };
    if (saved.shelfLibraryId) logger.warn(`Shelf ${saved.shelfLibraryId} saved on "${book.title}" is no longer configured; routing the book again`);
    else if (saved.shelfMediaPath) return { ok: true, ...saved };
  }

  let details: Awaited<ReturnType<SavedBookShelfInput['details']>> = null;
  try {
    details = await book.details();
  } catch (error) {
    logger.warn(`Details lookup for shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
  return resolveRequestShelf({ ...book, language: details?.language, primaryGenres: details?.primaryGenres });
}
