/**
 * Component: Waiting-for-Admin Texts (what a requester reads for an import stopped until an admin decides)
 * Documentation: documentation/phase3/file-organization.md
 *
 * The stored messages name buttons, settings and libraries a requester has no access to.
 */

import { EDITION_HELD_PREFIX, FOLDER_HELD_PREFIX } from './edition-check';
import { isShelfStop } from './shelf-removed';

/** The requester's text for a stopped import, or null for any other message */
export function waitingForAdminText(message: string | null | undefined): string | null {
  // Checked first: it starts with EDITION_HELD_PREFIX too
  if (message?.startsWith(FOLDER_HELD_PREFIX)) {
    return 'The download finished, but the library already has another recording of this book. An admin has to decide what happens with it. You don\'t need to do anything.';
  }
  if (message?.startsWith(EDITION_HELD_PREFIX)) {
    return 'The download finished, but it may be another recording of this book. An admin has to check it first. You don\'t need to do anything.';
  }
  if (isShelfStop(message)) {
    return 'The download finished, but an admin has to choose the library for this book first. You don\'t need to do anything.';
  }
  return null;
}
