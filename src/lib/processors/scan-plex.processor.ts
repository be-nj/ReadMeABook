/**
 * Component: Library Scan Job Processor
 * Documentation: documentation/backend/services/jobs.md
 *
 * Scans library (Plex or Audiobookshelf) and populates plex_library table with all audiobooks.
 * Works with both Plex and Audiobookshelf backends via abstraction layer.
 *
 * Multi-library: when no explicit libraryId is supplied, every configured
 * Audiobookshelf library is scanned (see getAudiobookshelfLibraryIds). Per-library
 * work (fetch/upsert/ABS-match) is scoped by plexLibraryId, so scanning one library never
 * disturbs another, and one that can't be read is skipped. Stale rows are removed per library
 * once all are listed. Global passes (orphan cleanup, request matching) run after that. Ownership is the union across libraries.
 */

import { ScanPlexPayload } from '../services/job-queue.service';
import { prisma } from '../db';
import { getLibraryService } from '../services/library';
import { getConfigService } from '../services/config.service';
import { shelfHomeStore } from '../services/shelf-home-store';
import { getThumbnailCacheService } from '../services/thumbnail-cache.service';
import { RMABLogger } from '../utils/logger';
import { resetRequestsAfterLibraryRemoval, type RemovedBook } from './library-removal';
import { createLibraryRowUnlessPresent } from './library-row-insert';
import { matchRequestsToLibrary } from '../services/library/match-requests';
import { followLibraryAsins } from '../services/library/follow-library-asin';
import { cacheLibraryCover } from '../services/library/library-cover';
import { warnPlexItemsWithoutAudibleId } from '../services/library/plex-audible-id-check';
import type { LibraryItem } from '../services/library/ILibraryService';

type ScanLogger = ReturnType<typeof RMABLogger.forJob>;

interface ScanLibraryDeps {
  libraryService: Awaited<ReturnType<typeof getLibraryService>>;
  backendMode: 'plex' | 'audiobookshelf';
  thumbnailCacheService: ReturnType<typeof getThumbnailCacheService>;
  coverCachingParams: { backendBaseUrl: string; authToken: string; backendMode: 'plex' | 'audiobookshelf' };
  logger: ScanLogger;
}

interface ScanLibraryResult {
  /** The items listed (request matching reads them once every library is scanned) */
  libraryItems: LibraryItem[];
  newCount: number;
  updatedCount: number;
  skippedCount: number;
  results: Array<{ id: string; plexGuid: string; title: string; author: string }>;
}

/**
 * Scan a single library: fetch its items, upsert into plex_library (tagged with
 * the library id) and trigger ABS metadata matching. All work here is scoped to
 * `targetLibraryId`.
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
    const matchResult = await matchItemsWithoutAsin(libraryItems, logger, 'items', await shelfHomeStore(targetLibraryId));
    if (matchResult.considered === 0) {
      logger.info(`All items have ASIN, no metadata match needed`);
    }
  }

  return { libraryItems, newCount, updatedCount, skippedCount, results };
}

/** Rows of a listed library whose item is gone. Nothing for a listing without items: it may be a failed one. */
async function findStaleItems(targetLibraryId: string, libraryItems: LibraryItem[], logger: ScanLogger) {
  logger.info(`Checking for stale library records...`);

  const scannedPlexGuids = libraryItems
    .filter(item => item.externalId)
    .map(item => item.externalId);

  // Safety check: Only remove stale records if we actually scanned items
  // This prevents accidentally deleting everything if the library scan fails or returns empty
  if (scannedPlexGuids.length === 0) {
    logger.warn(`Scan returned no items for ${targetLibraryId} - skipping stale record cleanup to prevent data loss`);
    return [];
  }

  // Scoped to this library via plexLibraryId, so other libraries are untouched
  return prisma.plexLibrary.findMany({
    where: {
      plexLibraryId: targetLibraryId,
      plexGuid: {
        notIn: scannedPlexGuids,
      },
    },
  });
}

type UnlinkedBook = RemovedBook & { id: string; audibleAsin: string | null; libraryAsin: string | null };

/**
 * Take a book off a library item that no longer exists. While another configured library holds the same
 * ASIN (the book was moved between shelves, or there were two copies) it stays owned: it is linked to that
 * item and its requests keep their status. Otherwise it is unlinked and its requests move on (#214).
 */
async function unlinkFromLibrary(
  audiobook: UnlinkedBook,
  otherCopies: { libraryIds: string[]; goneGuids: string[] } | null,
  logger: ScanLogger
): Promise<{ relinked: boolean; requestsReset: number }> {
  const asins = [...new Set([audiobook.libraryAsin, audiobook.audibleAsin].filter((asin): asin is string => !!asin))];
  const copy = otherCopies && asins.length > 0
    ? await prisma.plexLibrary.findFirst({
        where: {
          plexLibraryId: { in: otherCopies.libraryIds },
          plexGuid: { notIn: otherCopies.goneGuids },
          OR: asins.map((asin) => ({ asin: { equals: asin, mode: 'insensitive' as const } })),
        },
        select: { plexGuid: true, plexLibraryId: true },
      })
    : null;
  if (copy) {
    // followLibraryAsins fills in the library ASIN of the new item later in this run
    await prisma.audiobook.update({
      where: { id: audiobook.id },
      data: { plexGuid: null, absItemId: copy.plexGuid, libraryAsin: null, updatedAt: new Date() },
    });
    logger.info(`"${audiobook.title}" is still in library ${copy.plexLibraryId}; linked to item ${copy.plexGuid}`);
    return { relinked: true, requestsReset: 0 };
  }

  // Clear library linkage (and the library ASIN followed from that item, #325a)
  await prisma.audiobook.update({
    where: { id: audiobook.id },
    data: { status: 'requested', plexGuid: null, absItemId: null, libraryAsin: null, updatedAt: new Date() },
  });
  // 'available' requests: 'failed' when the files are gone too, else 'downloaded' (#214)
  return { relinked: false, requestsReset: await resetRequestsAfterLibraryRemoval(audiobook, logger) };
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

    // One library that can't be read (deleted in Audiobookshelf, server error) leaves the others alone;
    // its rows stay as they are. Only when none could be read does the job fail.
    const listed: Array<{ libraryId: string; items: LibraryItem[] }> = [];
    const failedLibraryIds: string[] = [];
    let lastError: unknown;
    for (const targetLibraryId of libraryIds) {
      try {
        const r = await scanSingleLibrary(targetLibraryId, deps);
        listed.push({ libraryId: targetLibraryId, items: r.libraryItems });
        libraryItems.push(...r.libraryItems);
        newCount += r.newCount;
        updatedCount += r.updatedCount;
        skippedCount += r.skippedCount;
        results.push(...r.results);
      } catch (error) {
        lastError = error;
        failedLibraryIds.push(targetLibraryId);
        logger.error(`Library ${targetLibraryId} could not be scanned: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }
    if (listed.length === 0) throw lastError;

    // 5. Remove stale records from plex_library (items no longer in the actual library), so the
    // database is a fresh snapshot. After every library is listed: a book moved to another shelf
    // is then already known there
    const staleLibraryItems: Awaited<ReturnType<typeof findStaleItems>> = [];
    for (const { libraryId: listedId, items } of listed) {
      staleLibraryItems.push(...(await findStaleItems(listedId, items, logger)));
    }
    const otherCopies = libraryIds.length > 1
      ? { libraryIds, goneGuids: staleLibraryItems.map((item) => item.plexGuid) }
      : null;

    if (staleLibraryItems.length > 0) {
      logger.info(`Found ${staleLibraryItems.length} stale library records to remove`);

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

          for (const audiobook of linkedAudiobooks) {
            const unlinked = await unlinkFromLibrary(audiobook, otherCopies, logger);
            if (unlinked.relinked) continue;
            audiobooksReset++;
            requestsReset += unlinked.requestsReset;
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

        const unlinked = await unlinkFromLibrary(audiobook, otherCopies, logger);
        if (unlinked.relinked) continue;
        orphanedAudiobooksReset++;
        orphanedRequestsReset += unlinked.requestsReset;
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
      message: failedLibraryIds.length > 0
        ? `Library scan completed (${backendMode}); not readable: ${failedLibraryIds.join(', ')}`
        : `Library scan completed successfully (${backendMode})`,
      backendMode,
      libraryIds,
      ...(failedLibraryIds.length > 0 ? { failedLibraryIds } : {}),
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
