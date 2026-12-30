/**
 * Component: Manual Import Library
 * Documentation: documentation/features/manual-import.md
 *
 * The library a manual import goes to, with the audience check for one nobody chose in the dialog, and
 * the preview of it for the dialog's last step.
 */

import { getConfigService } from '@/lib/services/config.service';
import { holdingLibrary, libraryTarget, type ImportTarget } from '@/lib/services/import-target';
import { resolveRequestShelf, resolveShelfForSavedBook, type RequestShelfResult, type SavedBookShelfInput } from '@/lib/services/request-shelf';
import { fetchLibraryNames } from '@/lib/services/shelf-labels';

/**
 * The library of a manual import. A library nobody chose in the dialog (the folder is in it, or it is saved
 * on the book) must suit the book's audience like a chosen one, unless `force` confirms it.
 */
export async function resolveManualImportShelf(book: SavedBookShelfInput): Promise<RequestShelfResult> {
  const result = await resolveShelfForSavedBook(book);
  if (!result.ok || result.needsChoice || book.force) return result;
  const shelves = await getConfigService().getShelves();
  const shelf = shelves.find((s) => s.libraryId === result.shelfLibraryId);
  if (!shelf || shelf.audience === 'adult' || shelves.length < 2) return result;
  const details = await book.details().catch(() => null);
  return resolveRequestShelf({ asin: book.asin, title: book.title, primaryGenres: details?.primaryGenres, shelfOverride: shelf.libraryId });
}

/** What the last step of Manual Import shows: the library, and why the import would refuse it. */
export async function previewManualImport(book: SavedBookShelfInput): Promise<{ target: ImportTarget | null; refusal?: string }> {
  const shelves = await getConfigService().getShelves();
  if (shelves.length < 2) return { target: null };
  let lookup: ReturnType<SavedBookShelfInput['details']> | undefined;
  const input = { ...book, details: () => (lookup ??= book.details().catch(() => null)) };
  const planned = await resolveShelfForSavedBook({ ...input, force: true });
  if (!planned.ok || planned.needsChoice) return { target: { kind: 'none' } };
  const chosen = shelves.some((s) => s.libraryId === book.shelfOverride);
  const inPlace = !chosen && (await holdingLibrary(book)) === planned.shelfLibraryId;
  const checked = await resolveManualImportShelf({ ...input, force: false });
  return {
    target: libraryTarget(shelves, await fetchLibraryNames(), planned.shelfLibraryId, inPlace ? { inPlace: true } : {}),
    ...(checked.ok ? {} : { refusal: checked.message }),
  };
}
