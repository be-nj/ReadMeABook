/**
 * Component: Library Scan Job Processor
 * Documentation: documentation/backend/services/jobs.md
 *
 * Scans library (Plex or Audiobookshelf) and populates plex_library table with all audiobooks.
 * Works with both Plex and Audiobookshelf backends via abstraction layer.
 *
 * Multi-library: when no explicit libraryId is supplied, every configured
 * Audiobookshelf library is scanned (see getAudiobookshelfLibraryIds). Per-library
 * work (fetch/upsert/ABS-match/stale-removal) is scoped by plexLibraryId, so scanning
 * one library never disturbs another. Global passes (orphan cleanup, request matching)
 * run once after all libraries are scanned. Ownership is the union across libraries.
 */

import { ScanPlexPayload } from '../services/job-queue.service';
import { prisma } from '../db';
import { getLibraryService } from '../services/library';
import { getConfigService } from '../services/config.service';
import { getThumbnailCacheService } from '../services/thumbnail-cache.service';
import { RMABLogger } from '../utils/logger';
import { resetRequestsAfterLibraryRemoval } from './library-removal';
import { createLibraryRowUnlessPresent } from './library-row-insert';
import { matchRequestsToLibrary } from '../services/library/match-requests';
import { followLibraryAsins } from '../services/library/follow-library-asin';
import { cacheLibraryCover } from '../services/library/library-cover';
import { warnPlexItemsWithoutAudibleId } from '../services/library/plex-audible-id-check';
import type { LibraryItem } from '../services/library/ILibraryService';

interface ScanLibraryDeps {
  libraryService: Awaited<ReturnType<typeof getLibraryService>>;
  backendMode: 'plex' | 'audiobookshelf';
  thumbnailCacheService: ReturnType<typeof getThumbnailCacheService>;
  coverCachingParams: { backendBaseUrl: string; authToken: string; backendMode: 'plex' | 'audiobookshelf' };
  logger: ReturnType<typeof RMABLogger.forJob>;
}

interface ScanLibraryResult {
  /** The items listed (request matching reads them once every library is scanned) */
  libraryItems: LibraryItem[];
  newCount: number;
  updatedCount: number;
  skippedCount: number;
  staleRemovedCount: number;
  audiobooksReset: number;
  requestsReset: number;
  results: Array<{ id: string; plexGuid: string; title: string; author: string }>;
}

/**
 * Scan a single library: fetch its items, upsert into plex_library (tagged with
 * the library id), trigger ABS metadata matching, and remove this library's stale
 * records. All work here is scoped to `targetLibraryId`.
 */
async function scanSingleLibrary(targetLibraryId: string, deps: ScanLibraryDeps): Promise<ScanLibraryResult> {
  const { libraryService, backendMode, thumbnailCacheService, coverCachingParams, logger } = deps;

  logger.info(`Fetching content from library ${targetLibraryId}`);

  // 3. Get all audiobooks from library using abstraction layer
  const libraryItems = await libraryService.getLibraryItems(targetLibraryId);

  logger.info(`Found ${libraryItems.length} items in library ${targetLibraryId}`);

  let newCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  const results: ScanLibraryResult['results'] = [];

  // 4. Process each library item - populate plex_library table
  // Note: Table is still called plex_library for backwards compatibility, but now stores items from any backend
  for (const item of libraryItems) {
    if (!item.title || !item.externalId) {
      skippedCount++;
      continue;
    }

    try {
      // Check if this audiobook already exists in plex_library by externalId (plexGuid or abs_item_id)
      let existing = await prisma.plexLibrary.findFirst({
        where: { plexGuid: item.externalId },
      });

      if (!existing) {
        // Create new plex_library entry
        const insert = await createLibraryRowUnlessPresent({
          plexGuid: item.externalId,
          plexRatingKey: item.id,
          title: item.title,
          author: item.author || 'Unknown Author',
          narrator: item.narrator,
          summary: item.description,
          duration: item.duration ? BigInt(Math.round(item.duration * 1000)) : null, // Convert seconds to milliseconds
          year: item.year,
          asin: item.asin,  // Store ASIN from library backend (Plex or Audiobookshelf)
          isbn: item.isbn,  // Store ISBN from library backend
          thumbUrl: item.coverUrl,
          plexLibraryId: targetLibraryId,
          filePath: item.path, // ABS item folder (request link, #284); Plex: none
          addedAt: item.addedAt,
          lastScannedAt: new Date(),
        });

        if (insert.created) {
          const newLibraryItem = insert.row;

          // Cache library cover (synchronous with smart skip-if-exists logic; ABS: named by ASIN, #325a)
          const cover = await cacheLibraryCover(thumbnailCacheService, coverCachingParams, item, null);
          if (cover) {
            await prisma.plexLibrary.update({
              where: { id: newLibraryItem.id },
              data: { cachedLibraryCoverPath: cover },
            });
          }

          newCount++;
          logger.info(`Added new: "${item.title}" by ${item.author}`);

          results.push({
            id: newLibraryItem.id,
            plexGuid: newLibraryItem.plexGuid,
            title: item.title,
            author: item.author,
          });
          continue;
        }

        // Another job inserted this item after our lookup (#222): update its row instead
        existing = insert.row;
        logger.info(`"${item.title}" was just added by another job; updating it`);
      }

      // Update existing record with latest data
      await prisma.plexLibrary.update({
        where: { id: existing.id },
        data: {
          title: item.title,
          author: item.author || existing.author,
          narrator: item.narrator || existing.narrator,
          summary: item.description || existing.summary,
          duration: item.duration ? BigInt(Math.round(item.duration * 1000)) : existing.duration, // Convert seconds to milliseconds
          year: item.year || existing.year,
          asin: item.asin || existing.asin,  // Store ASIN from library backend
          isbn: item.isbn || existing.isbn,  // Store ISBN from library backend
          thumbUrl: item.coverUrl || existing.thumbUrl,
          plexLibraryId: targetLibraryId,
          plexRatingKey: item.id || existing.plexRatingKey,
          filePath: item.path ?? existing.filePath, // ABS item folder (request link, #284); Plex: none
          lastScannedAt: new Date(),
          updatedAt: new Date(),
        },
      });

      // Cache library cover (skip-if-exists; ABS: a changed item ASIN fetches it again, #325a)
      const cover = await cacheLibraryCover(thumbnailCacheService, coverCachingParams, item, existing);
      if (cover !== undefined) {
        await prisma.plexLibrary.update({
          where: { id: existing.id },
          data: { cachedLibraryCoverPath: cover },
        });
      }

      updatedCount++;
    } catch (error) {
      logger.error(`Failed to process "${item.title}": ${error instanceof Error ? error.message : 'Unknown error'}`);
      skippedCount++;
    }
  }

  logger.info(`Scan complete for ${targetLibraryId}: ${libraryItems.length} items scanned, ${newCount} new, ${updatedCount} updated, ${skippedCount} skipped`);

  // 4a. For Plex: say when items lack the Audible ID that request matching needs (#298)
  if (backendMode === 'plex') {
    warnPlexItemsWithoutAudibleId(libraryItems, logger);
  }

  // 4b. For Audiobookshelf: Trigger metadata match for items without ASIN, and store the ASIN
  // from the match response now (#287), before requests are matched in step 6
  if (backendMode === 'audiobookshelf') {
    logger.info(`Checking for Audiobookshelf items without ASIN...`);
    const { matchItemsWithoutAsin } = await import('../services/audiobookshelf/match-missing-asins');
    const matchResult = await matchItemsWithoutAsin(libraryItems, logger);
    if (matchResult.considered === 0) {
      logger.info(`All items have ASIN, no metadata match needed`);
    }
  }

  // 5. Remove stale records from plex_library (items no longer in the actual library)
  // This ensures the database is a fresh snapshot of the library state.
  // Scoped to this library via plexLibraryId, so other libraries are untouched
  logger.info(`Checking for stale library records...`);

  const scannedPlexGuids = libraryItems
    .filter(item => item.externalId)
    .map(item => item.externalId);

  let staleRemovedCount = 0;
  let audiobooksReset = 0;
  let requestsReset = 0;

  // Safety check: Only remove stale records if we actually scanned items
  // This prevents accidentally deleting everything if the library scan fails or returns empty
  if (scannedPlexGuids.length > 0) {
    // Find all plex_library entries for this library that were NOT seen in this scan
    const staleLibraryItems = await prisma.plexLibrary.findMany({
      where: {
        plexLibraryId: targetLibraryId,
        plexGuid: {
          notIn: scannedPlexGuids,
        },
      },
    });

    if (staleLibraryItems.length > 0) {
    logger.info(`Found ${staleLibraryItems.length} stale library records to remove`);

    // For each stale library item, clean up references
    for (const staleItem of staleLibraryItems) {
      try {
        // Find audiobooks that reference this stale library item
        const linkedAudiobooks = await prisma.audiobook.findMany({
          where: {
            OR: [
              { plexGuid: staleItem.plexGuid },
              { absItemId: staleItem.plexGuid },
            ],
          },
          include: {
            requests: {
              where: { deletedAt: null },
            },
          },
        });

        // Reset audiobook records and their requests
        for (const audiobook of linkedAudiobooks) {
          // Clear library linkage (and the library ASIN followed from that item, #325a)
          await prisma.audiobook.update({
            where: { id: audiobook.id },
            data: { status: 'requested', plexGuid: null, absItemId: null, libraryAsin: null, updatedAt: new Date() },
          });

          audiobooksReset++;

          // 'available' requests: 'failed' when the files are gone too, else 'downloaded' (#214)
          requestsReset += await resetRequestsAfterLibraryRemoval(audiobook, logger);

          logger.info(`Reset audiobook "${staleItem.title}" (no longer in library)`);
        }

        // Delete the stale library record
        await prisma.plexLibrary.delete({
          where: { id: staleItem.id },
        });

        staleRemovedCount++;
      } catch (error) {
        logger.error(`Failed to remove stale library item "${staleItem.title}": ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

      logger.info(`Removed ${staleRemovedCount} stale records, reset ${audiobooksReset} audiobooks and ${requestsReset} requests`);
    } else {
      logger.info(`No stale library records found`);
    }
  } else {
    logger.warn(`Scan returned no items for ${targetLibraryId} - skipping stale record cleanup to prevent data loss`);
  }

  return { libraryItems, newCount, updatedCount, skippedCount, staleRemovedCount, audiobooksReset, requestsReset, results };
}

/**
 * Process library scan job
 * Scans the configured library/libraries and updates plex_library (works for both Plex and Audiobookshelf)
 */
export async function processScanPlex(payload: ScanPlexPayload): Promise<any> {
  const { libraryId, partial, jobId } = payload;

  const logger = RMABLogger.forJob(jobId, 'ScanLibrary');

  logger.info(`Scanning library ${libraryId || 'default'}${partial ? ' (partial)' : ''}`);

  try {
    // 1. Get library service (automatically selects Plex or Audiobookshelf based on config)
    const libraryService = await getLibraryService();
    const configService = getConfigService();
    const backendMode = await configService.getBackendMode();
    const thumbnailCacheService = getThumbnailCacheService();

    logger.info(`Backend mode: ${backendMode}`);

    // 2. Determine which libraries to scan.
    // An explicit libraryId scans just that one (back-compat). Otherwise scan all
    // configured libraries: every Audiobookshelf library, or the single Plex library.
    let libraryIds: string[];
    if (libraryId) {
      libraryIds = [libraryId];
    } else if (backendMode === 'audiobookshelf') {
      libraryIds = await configService.getAudiobookshelfLibraryIds();
      if (libraryIds.length === 0) {
        throw new Error('Audiobookshelf library not configured');
      }
    } else {
      const plexConfig = await configService.getPlexConfig();
      if (!plexConfig.libraryId) {
        throw new Error('Plex audiobook library not configured');
      }
      libraryIds = [plexConfig.libraryId];
    }

    logger.info(`Scanning ${libraryIds.length} librar${libraryIds.length === 1 ? 'y' : 'ies'}: ${libraryIds.join(', ')}`);

    // Get cover caching parameters (needed for thumbnail caching) - backend-level, fetched once
    const coverCachingParams = await (libraryService as any).getCoverCachingParams();

    const deps: ScanLibraryDeps = {
      libraryService,
      backendMode,
      thumbnailCacheService,
      coverCachingParams,
      logger,
    };

    // 3-5. Scan each library (per-library work, union into plex_library)
    const libraryItems: LibraryItem[] = [];
    let newCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let staleRemovedCount = 0;
    let audiobooksReset = 0;
    let requestsReset = 0;
    const results: ScanLibraryResult['results'] = [];

    for (const targetLibraryId of libraryIds) {
      const r = await scanSingleLibrary(targetLibraryId, deps);
      libraryItems.push(...r.libraryItems);
      newCount += r.newCount;
      updatedCount += r.updatedCount;
      skippedCount += r.skippedCount;
      staleRemovedCount += r.staleRemovedCount;
      audiobooksReset += r.audiobooksReset;
      requestsReset += r.requestsReset;
      results.push(...r.results);
    }

    // 5b. Clean up orphaned audiobooks (audiobooks with plexGuid/absItemId that don't exist in plex_library)
    // This handles cases where the library record was already deleted but audiobook record wasn't updated.
    // Global across all libraries: runs once after every library has been scanned.
    logger.info(`Checking for orphaned audiobooks...`);

    const allPlexGuidsInLibrary = await prisma.plexLibrary.findMany({
      select: { plexGuid: true },
    });
    const validPlexGuids = allPlexGuidsInLibrary.map(item => item.plexGuid);

    let orphanedAudiobooksReset = 0;
    let orphanedRequestsReset = 0;

    // Find audiobooks with plexGuid/absItemId that don't exist in plex_library
    const orphanedAudiobooks = await prisma.audiobook.findMany({
      where: {
        OR: [
          {
            plexGuid: { not: null },
          },
          {
            absItemId: { not: null },
          },
        ],
      },
      include: {
        requests: {
          where: { deletedAt: null },
        },
      },
    });

    for (const audiobook of orphanedAudiobooks) {
      const linkedId = audiobook.plexGuid || audiobook.absItemId;

      // Skip if this audiobook's library ID is valid (exists in plex_library)
      if (linkedId && validPlexGuids.includes(linkedId)) {
        continue;
      }

      // This audiobook is orphaned - its library link points to nothing
      try {
        logger.info(`Found orphaned audiobook: "${audiobook.title}" (linked to non-existent library item)`);

        // Clear library linkage
        await prisma.audiobook.update({
          where: { id: audiobook.id },
          data: {
            status: 'requested',
            plexGuid: null,
            absItemId: null,
            libraryAsin: null,
            updatedAt: new Date(),
          },
        });

        orphanedAudiobooksReset++;

        // 'available' requests: 'failed' when the files are gone too, else 'downloaded' (#214)
        orphanedRequestsReset += await resetRequestsAfterLibraryRemoval(audiobook, logger);
      } catch (error) {
        logger.error(`Failed to reset orphaned audiobook "${audiobook.title}": ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    if (orphanedAudiobooksReset > 0) {
      logger.info(`Reset ${orphanedAudiobooksReset} orphaned audiobooks and ${orphanedRequestsReset} requests`);
    } else {
      logger.info(`No orphaned audiobooks found`);
    }

    // Global: once, against the union of all libraries.
    // 6. Match non-terminal audiobook requests (ASIN; ABS: delivered books by path/hash). Ebooks stop at 'downloaded'
    const matching = await matchRequestsToLibrary({ backendMode, libraryId: libraryIds, listedItems: libraryItems, logger });
    await followLibraryAsins(backendMode, logger); // ABS: delivered requests show the item's current ASIN (#325a)

    logger.info(`Matched ${matching.matched}/${matching.total} requests`, {
      librariesScanned: libraryIds.length,
      totalScanned: libraryItems.length,
      newCount,
      updatedCount,
      skippedCount,
      staleRemovedCount,
      audiobooksReset,
      requestsReset,
      orphanedAudiobooksReset,
      orphanedRequestsReset,
      matchedDownloads: matching.matched,
    });

    return {
      success: true,
      message: `Library scan completed successfully (${backendMode})`,
      backendMode,
      libraryIds,
      totalScanned: libraryItems.length,
      newCount,
      updatedCount,
      skippedCount,
      staleRemovedCount,
      audiobooksReset,
      requestsReset,
      orphanedAudiobooksReset,
      orphanedRequestsReset,
      newAudiobooks: results,
      matchedDownloads: matching.matched,
    };
  } catch (error) {
    logger.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    throw error;
  }
}
