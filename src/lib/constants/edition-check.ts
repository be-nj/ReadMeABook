/**
 * Component: Edition Check constants (shared by the import, its route and the admin table)
 * Documentation: documentation/phase3/file-organization.md
 */

/** Start of the message on a request held because its download is probably another recording */
export const EDITION_HELD_PREFIX = 'Held before import:';

/** A failed request whose finished download waits for an admin's "Import Anyway" */
export function isHeldForEdition(request: { status: string; errorMessage?: string | null }): boolean {
  return request.status === 'failed' && !!request.errorMessage?.startsWith(EDITION_HELD_PREFIX);
}
