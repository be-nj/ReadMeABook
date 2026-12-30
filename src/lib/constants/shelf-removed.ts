/**
 * Component: Library Stop constants (shared by the import, the automatic re-requests and the request card)
 * Documentation: documentation/phase3/file-organization.md
 */

/** Start of the message on a request whose library was removed from the settings before its import */
export const SHELF_REMOVED_PREFIX = 'Library not set up any more:';

/** Start of the message on a request whose download finished while no library matches its book */
export const SHELF_UNDECIDED_PREFIX = 'No library chosen:';

/** An import stopped until an admin decides on the library */
export const isShelfStop = (message: string | null | undefined): boolean =>
  !!message && (message.startsWith(SHELF_REMOVED_PREFIX) || message.startsWith(SHELF_UNDECIDED_PREFIX));
