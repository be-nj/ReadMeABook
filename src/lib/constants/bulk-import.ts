/**
 * Component: Bulk Import shared constants (refusal reasons, match search limits)
 * Documentation: documentation/features/bulk-import.md
 *
 * Client-safe: the review screen and the execute/match routes read the same words and limits.
 */

/** The reason an import row was refused (execute `results[].error`), shown on the finished screen. */
export const BULK_IMPORT_REFUSAL = {
  invalidAsin: 'Invalid ASIN',
  duplicate: 'Same book as another row',
  notFound: 'Audiobook not found',
  lookupFailed: 'Failed to fetch audiobook details',
  inLibrary: 'Already in your library',
  requested: 'Already requested',
  noLibrary: 'No library matches its language and audience; use Manual Import and pick the library',
} as const;

/** The review row's marker when another included row names the same book (it is held back, not sent). */
export const SAME_BOOK_MARKER = 'Same book as another row: change or skip one';

/** Label of the library select: it picks the stores to search, not where the books go. */
export const SEARCH_STORES_LABEL = 'Search the Audible stores of';

/** Longest search text GET /api/admin/bulk-import/match accepts. */
export const MATCH_QUERY_MAX_LENGTH = 200;

/** Results the match search returns (first page of Audible's search). */
export const MATCH_RESULT_LIMIT = 20;
