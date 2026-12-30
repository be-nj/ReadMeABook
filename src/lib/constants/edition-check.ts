/**
 * Component: Edition Check constants (shared by the import, its route and the admin table)
 * Documentation: documentation/phase3/file-organization.md
 */

/** Start of the message on a request held because its download is probably another recording */
export const EDITION_HELD_PREFIX = 'Held before import:';

/** Start of the message on a request held because its library folder already holds other audio */
export const FOLDER_HELD_PREFIX = `${EDITION_HELD_PREFIX} the library folder`;

/** Held for its library folder: Import Anyway files the book in a folder of its own */
export function isHeldForFolder(request: { status: string; errorMessage?: string | null }): boolean {
  return request.status === 'failed' && !!request.errorMessage?.startsWith(FOLDER_HELD_PREFIX);
}

/** A failed request whose finished download waits for an admin's "Import Anyway" */
export function isHeldForEdition(request: { status: string; errorMessage?: string | null }): boolean {
  return request.status === 'failed' && !!request.errorMessage?.startsWith(EDITION_HELD_PREFIX);
}
