/**
 * Component: Import Target (which library an import will file a book into)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * What Manual and Bulk Import show before they start. The answer always comes from the import's own rule
 * (request-shelf.ts), so the screens never work it out themselves. Nothing to show with fewer than two
 * libraries.
 */

import { prisma } from '@/lib/db';
import { getConfigService, type Shelf, type ShelfAudience } from '@/lib/services/config.service';
import { fetchLibraryNames, summarizeShelves } from '@/lib/services/shelf-labels';
import { resolveShelfForSavedBook, savedShelfSuits, type SavedShelf } from '@/lib/services/request-shelf';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('ImportTarget');

export interface ImportTarget {
  /** `library`: filed into `label`. `none`: no library matches. `at_import`: only a lookup at the import can tell. */
  kind: 'library' | 'none' | 'at_import';
  libraryId?: string;
  label?: string;
  audience?: ShelfAudience;
  /** The files are in this library's folder already and stay there */
  inPlace?: true;
  /** The library is for a younger audience than the book's categories say */
  younger?: true;
}

type BookFacts = { language?: string | null; primaryGenres?: string[] | null };

export interface TargetBook {
  /** '' for a folder without a match: only its place can tell */
  asin: string;
  title: string;
  folderPath?: string;
  /** Language and categories already at hand; no lookup is made for missing ones */
  known?: BookFacts | null;
}

export function libraryTarget(shelves: Shelf[], names: Record<string, string>, libraryId: string | null, extra: Partial<ImportTarget>): ImportTarget {
  const shelf = summarizeShelves(shelves, names).find((s) => s.libraryId === libraryId);
  return shelf ? { kind: 'library', libraryId: shelf.libraryId, label: shelf.label, audience: shelf.audience, ...extra } : { kind: 'at_import' };
}

/** The library whose folder holds the files. Without a choice and a saved library, only that one needs no lookup. */
export async function holdingLibrary(book: Pick<TargetBook, 'asin' | 'title' | 'folderPath'>): Promise<string | null> {
  if (!book.folderPath) return null;
  let lookedUp = false;
  const result = await resolveShelfForSavedBook({ ...book, details: async () => { lookedUp = true; return null; } });
  return result.ok && !lookedUp ? result.shelfLibraryId : null;
}

async function targetOf(book: TargetBook, saved: SavedShelf | null, shelves: Shelf[], names: Record<string, string>): Promise<ImportTarget | undefined> {
  const suits = (libraryId: string | null) => {
    const shelf = shelves.find((s) => s.libraryId === libraryId);
    return !shelf || !book.known?.primaryGenres?.length || savedShelfSuits(shelf, book.known.primaryGenres);
  };
  const younger = (libraryId: string | null): Partial<ImportTarget> => (suits(libraryId) ? {} : { younger: true });

  const holder = await holdingLibrary(book);
  if (holder) return libraryTarget(shelves, names, holder, { inPlace: true, ...younger(holder) });
  if (!book.asin) return undefined;

  let missing = false;
  const result = await resolveShelfForSavedBook({
    asin: book.asin,
    title: book.title,
    saved,
    details: async () => {
      if (!book.known?.language || !book.known.primaryGenres?.length) missing = true;
      return book.known ?? null;
    },
  });
  if (!result.ok || missing) return { kind: 'at_import' };
  return result.needsChoice ? { kind: 'none' } : libraryTarget(shelves, names, result.shelfLibraryId, younger(result.shelfLibraryId));
}

/**
 * Reads the libraries once for a batch and returns the target of each book, in the order given: undefined
 * without a match, with fewer than two libraries, or when it can't be told. Never throws, never asks Audible.
 */
export async function loadImportTargets(): Promise<(books: TargetBook[]) => Promise<Array<ImportTarget | undefined>>> {
  const nothing = async (books: TargetBook[]) => books.map(() => undefined);
  try {
    const shelves = await getConfigService().getShelves();
    if (shelves.length < 2) return nothing;
    const names = await fetchLibraryNames();
    return async (books) => {
      try {
        const asins = books.map((b) => b.asin).filter(Boolean);
        const rows = asins.length === 0 ? [] : await prisma.audiobook.findMany({
          where: { audibleAsin: { in: asins } },
          select: { audibleAsin: true, shelfMediaPath: true, shelfLibraryId: true },
        });
        const saved = new Map(rows.map((row) => [row.audibleAsin, row]));
        return await Promise.all(books.map((book) => targetOf(book, saved.get(book.asin) ?? null, shelves, names)));
      } catch (error) {
        logger.warn(`Import target unknown: ${error instanceof Error ? error.message : String(error)}`);
        return nothing(books);
      }
    };
  } catch (error) {
    logger.warn(`Import targets unknown: ${error instanceof Error ? error.message : String(error)}`);
    return nothing;
  }
}
