/**
 * Component: Requester Tag Backfill Processor (#232)
 * Documentation: documentation/features/requester-tags.md
 *
 * Queued when the admin turns requester tagging on. Lists every configured Audiobookshelf library
 * once and runs the shared item step in backfill mode: every eligible available request of a taggable
 * user whose item is listed, sequentially, uncapped; while the Explicit mark setting is on, the items
 * of marked requests also get the Explicit flag (#542). Stops when tagging is turned off or after consecutive ABS failures.
 * Idempotent.
 */

import { RMABLogger } from '../utils/logger';
import { getConfigService } from '../services/config.service';
import { getLibraryService } from '../services/library';
import type { LibraryItem } from '../services/library/ILibraryService';
import { applyItemMarks, isRequesterTaggingOn, REQUESTER_TAG_SETTING_KEY, type ItemMarkResult } from '../services/audiobookshelf/requester-tags';
import { isExplicitMarkOn } from '../services/audiobookshelf/explicit-flag';

export interface BackfillRequesterTagsPayload {
  jobId?: string;
}

export type BackfillRequesterTagsResult = ItemMarkResult | { skipped: true; reason: string };

export async function processBackfillRequesterTags(payload: BackfillRequesterTagsPayload): Promise<BackfillRequesterTagsResult> {
  const logger = RMABLogger.forJob(payload.jobId, 'RequesterTagBackfill');
  const configService = getConfigService();

  if ((await configService.getBackendMode()) !== 'audiobookshelf') {
    logger.info('Requester tags apply to Audiobookshelf only; skipping');
    return { skipped: true, reason: 'not_audiobookshelf' };
  }
  if (!(await isRequesterTaggingOn())) {
    logger.info('Requester tagging is off; skipping');
    return { skipped: true, reason: 'disabled' };
  }
  const libraryIds = [...new Set(await configService.getAudiobookshelfLibraryIds())];
  if (libraryIds.length === 0) {
    logger.warn('Audiobookshelf library not configured; skipping');
    return { skipped: true, reason: 'no_library' };
  }

  const libraryService = await getLibraryService();
  const listedItems: LibraryItem[] = [];
  for (const libraryId of libraryIds) listedItems.push(...(await libraryService.getLibraryItems(libraryId)));
  logger.info(`Backfilling requester tags over ${listedItems.length} library items`);
  const result = await applyItemMarks({
    deliveredBookIds: [],
    listedItems,
    logger,
    tagging: true,
    explicit: await isExplicitMarkOn(),
    mode: 'backfill',
    shouldContinue: async () => {
      configService.clearCache(REQUESTER_TAG_SETTING_KEY);
      return isRequesterTaggingOn();
    },
  });
  logger.info(
    `Requester tag backfill: ${result.tagged} tagged, ${result.alreadyTagged} already tagged, ${result.failed} failed; ` +
    `skipped ${result.skippedShared} shared, ${result.skippedNoTag} without a tag, ${result.skippedUser} users, ` +
    `${result.skippedUnapproved} without approval, ${result.skippedImported} admin imports; ${result.markedExplicit} marked explicit` +
    `${result.stoppedEarly ? ' (stopped early)' : ''}`
  );
  return result;
}
