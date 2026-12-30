/**
 * Component: Stored Shelf List (the raw `audiobookshelf.shelves` value)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Shared by the full reading (shelf-config.ts) and the media folders alone (media-dir.ts).
 */

/** The entries of a stored JSON list; empty when nothing is stored. Throws when it is not a list. */
export function readStoredList(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('audiobookshelf.shelves is not a list');
  return parsed;
}

/** A stored shelf's media folder, trimmed; '' when it has none */
export function storedMediaPath(shelf: unknown): string {
  const dir = (shelf as { mediaPath?: unknown } | null)?.mediaPath;
  return typeof dir === 'string' ? dir.trim() : '';
}
