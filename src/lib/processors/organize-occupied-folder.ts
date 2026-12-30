/**
 * Component: Organize Occupied Folder (hold an import whose book folder holds another recording)
 * Documentation: documentation/phase3/file-organization.md
 */

import { FOLDER_HELD_PREFIX } from '../constants/edition-check';
import type { OrganizationResult } from '../utils/file-organizer';
import type { RMABLogger } from '../utils/logger';
import { holdForEdition } from './organize-edition-check';
import { stopImport } from './organize-stop';

const NAMES_SHOWN = 2;

export function occupiedFolderMessage({ folder, files }: NonNullable<OrganizationResult['occupied']>, manual: boolean): string {
  const more = files.length > NAMES_SHOWN ? ` and ${files.length - NAMES_SHOWN} more` : '';
  const found = `"${folder}" already holds audio that is not part of this import (${files.slice(0, NAMES_SHOWN).join(', ')}${more})`;
  const advice = 'Nothing was imported or changed. Remove the old recording, or add {asin} or {narrator} to the path template';
  return manual
    ? `Not imported: the library folder ${found}. ${advice}, then run the import again.`
    : `${FOLDER_HELD_PREFIX} ${found}. ${advice}, then use Import Anyway. If the old recording is still there, Import Anyway puts this one into a folder of its own beside it.`;
}

/**
 * A client download waits like one held by the edition check (`failed`, Import Anyway), but its release is
 * not noted as held: the recording is right, only its folder is taken. A manual or bulk import fails.
 */
export async function holdForOccupiedFolder(
  requestId: string,
  occupied: NonNullable<OrganizationResult['occupied']>,
  manual: boolean,
  logger: RMABLogger
): Promise<{ success: false; message: string; requestId: string }> {
  const message = occupiedFolderMessage(occupied, manual);
  return manual ? stopImport(requestId, message, true, logger) : holdForEdition(requestId, undefined, message, logger);
}
