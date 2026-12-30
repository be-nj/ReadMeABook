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
import { holdingShelfId, type HeldBook } from '@/lib/services/holding-shelf';
import { AUDIENCE_READERS } from '@/lib/constants/audience';
import { SHELF_REMOVED_PREFIX, SHELF_UNDECIDED_PREFIX } from '@/lib/constants/shelf-removed';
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
   * Both null: no libraries (Plex, nothing set up), the book goes to the global media_dir; with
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
    ? `By its Audible categories, "${title}" is for ${AUDIENCE_READERS[bookAudience] ?? bookAudience}`
    : `The audience of "${title}" is unknown (Audible could not be reached or lists no categories)`;
  return `${reason}, and this library is for ${AUDIENCE_READERS[shelfAudience] ?? shelfAudience}. Choose another library, or have an admin confirm this one.`;
}

/**
 * Thrown when the shelf settings can't be read: guessing "no shelves" would file the book into the global
 * media_dir. A request reports the error; an import is retried (organize-files.processor.ts).
 */
export class ShelfSettingsError extends Error {
  constructor(cause: unknown) {
    super(`The library settings could not be read (${cause instanceof Error ? cause.message : String(cause)})`, { cause });
    this.name = 'ShelfSettingsError';
  }
}

async function readShelves(): Promise<Shelf[]> {
  try {
    return await getConfigService().getShelves();
  } catch (error) {
    throw new ShelfSettingsError(error);
  }
}

/** Throws ShelfSettingsError */
export async function resolveRequestShelf(book: RequestShelfInput): Promise<RequestShelfResult> {
  const shelves = await readShelves();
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
    // One shelf behaves like a single library: every book goes there
    if (shelves.length === 1) return { ok: true, ...pairOf(shelves[0]) };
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

/** Thrown by importShelfOf: nothing is imported until an admin decides on the library */
export class ShelfStopError extends Error {}

/** The saved library was removed from the settings */
export class ShelfRemovedError extends ShelfStopError {
  constructor(library: string) {
    super(`${SHELF_REMOVED_PREFIX} this book was to be filed into "${library}", which is no longer enabled. Nothing was imported. `
      + 'Use Manual Import and pick another library, or enable the library again in Settings and retry.');
    this.name = 'ShelfRemovedError';
  }
}

/** Several libraries, none saved on the book and none matching it */
export class ShelfUndecidedError extends ShelfStopError {
  constructor() {
    super(`${SHELF_UNDECIDED_PREFIX} no library matches this book's language and audience. Nothing was imported. `
      + 'Use Manual Import and pick the library it goes to.');
    this.name = 'ShelfUndecidedError';
  }
}

/** The library's Audiobookshelf name, or its id when the server doesn't answer */
async function libraryName(libraryId: string): Promise<string> {
  const { fetchLibraryNames } = await import('@/lib/services/shelf-labels');
  return (await fetchLibraryNames())[libraryId] ?? libraryId;
}

export interface ImportShelfOptions {
  /** An ebook stays beside its audiobook: in the saved folder, else in the library that holds the book. Never stops. */
  besideAudiobook?: boolean;
  /** Details lookup for a book without a saved shelf */
  details?: SavedBookShelfInput['details'];
}

/**
 * Folder and library an import of a saved book goes to now: the saved shelf with its current media path; without
 * one (requested before the shelves were set up) the one matching the book. Throws ShelfRemovedError for a
 * shelf that is no longer configured, ShelfUndecidedError when none matches and ShelfSettingsError when the
 * settings can't be read. Plex has no shelves: both null (global media_dir).
 */
export async function importShelfOf(
  saved: SavedShelf & HeldBook & { title?: string },
  { besideAudiobook = false, details = async () => null }: ImportShelfOptions = {}
): Promise<{ shelfMediaPath: string | null; shelfLibraryId: string | null }> {
  const stored = { shelfMediaPath: saved.shelfMediaPath ?? null, shelfLibraryId: saved.shelfLibraryId ?? null };
  const none = { shelfMediaPath: null, shelfLibraryId: null };
  const shelves = await readShelves();
  if (shelves.length === 0 && !stored.shelfMediaPath && !stored.shelfLibraryId) return none;
  if (shelves.length === 0) return (await getConfigService().getBackendMode()) === 'plex' ? none : stored;

  const shelf = configuredShelfOf(stored, shelves);
  if (shelf) return pairOf(shelf);
  if (stored.shelfLibraryId) {
    if (!besideAudiobook) throw new ShelfRemovedError(await libraryName(stored.shelfLibraryId));
    logger.warn(`Library ${stored.shelfLibraryId} is no longer enabled; using its saved folder`);
    return stored;
  }
  if (stored.shelfMediaPath) return stored;

  const holderId = besideAudiobook ? await holdingShelfId(saved, shelves) : null;
  const route = await resolveShelfForSavedBook({
    asin: saved.audibleAsin ?? '',
    title: saved.title ?? '',
    saved: { shelfLibraryId: holderId },
    details,
  });
  if (route.ok && !route.needsChoice) return { shelfMediaPath: route.shelfMediaPath, shelfLibraryId: route.shelfLibraryId };
  if (!besideAudiobook) throw new ShelfUndecidedError();
  logger.warn(`No library matches the ebook of "${saved.title}"; it goes to the global media folder`);
  return none;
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
  /**
   * A new request: a saved kids or teen shelf is kept only when it suits the book. It may stem from an
   * override of an earlier request, or from before the library got its audience.
   */
  recheckSaved?: boolean;
  /** The folder being imported (absolute, `/`-separated) */
  folderPath?: string;
  /** Looks up the book's language and top-level categories; called only when the routing needs them */
  details: () => Promise<{ language?: string | null; primaryGenres?: string[] | null } | null>;
}

/**
 * The shelf for a book, in this order: the shelf chosen in the dialog; the shelf whose folder already
 * holds the files (an import in place stays there); the shelf saved on the book, while it is still
 * configured (see recheckSaved); the one matching its language and audience. A failed details lookup
 * never fails the import; unreadable settings do (ShelfSettingsError).
 */
export async function resolveShelfForSavedBook(book: SavedBookShelfInput): Promise<RequestShelfResult> {
  const saved = { shelfMediaPath: book.saved?.shelfMediaPath ?? null, shelfLibraryId: book.saved?.shelfLibraryId ?? null };
  const shelves = await readShelves();
  if (shelves.length === 0) return { ok: true, ...saved };

  const lookUp = async () => {
    try {
      return await book.details();
    } catch (error) {
      logger.warn(`Details lookup for shelf routing failed for ASIN ${book.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return null;
    }
  };

  if (!shelves.some((s) => s.libraryId === book.shelfOverride)) {
    const holder = book.folderPath ? shelfOfFolder(book.folderPath, shelves) : undefined;
    if (holder && !(await isDownloadFolder(book.folderPath!))) return { ok: true, ...pairOf(holder) };
    const current = configuredShelfOf(saved, shelves);
    if (current) {
      if (!book.recheckSaved || current.audience === 'adult' || shelves.length === 1) return { ok: true, ...pairOf(current) };
      if (savedShelfSuits(current, (await lookUp())?.primaryGenres)) return { ok: true, ...pairOf(current) };
      logger.info(`Shelf ${current.libraryId} saved on "${book.title}" is for a younger audience; routing the book again`);
    } else if (saved.shelfLibraryId) logger.warn(`Shelf ${saved.shelfLibraryId} saved on "${book.title}" is no longer configured; routing the book again`);
    else if (saved.shelfMediaPath) return { ok: true, ...saved };
  }

  const details = await lookUp();
  return resolveRequestShelf({ ...book, language: details?.language, primaryGenres: details?.primaryGenres });
}

/** Whether a shelf saved on a book may be used for a new request of it: never one for a younger audience */
export function savedShelfSuits(shelf: Shelf, primaryGenres: string[] | null | undefined): boolean {
  return !isAudienceDowngrade(guessAudience(primaryGenres), shelf.audience);
}
