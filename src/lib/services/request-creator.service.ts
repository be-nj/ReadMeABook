/**
 * Component: Request Creator Service
 * Documentation: documentation/backend/services/goodreads-sync.md
 *
 * Shared request-creation logic used by the API route and the automatic callers (shelf sync, watched lists: `automatic: true`).
 * Encapsulates: duplicate detection, library check, Audnexus enrichment,
 * audiobook record creation, approval flow, notification queuing, and search job triggering.
 */

import { prisma } from '@/lib/db';
import { getJobQueueService } from '@/lib/services/job-queue.service';
import { getConfigService } from '@/lib/services/config.service';
import { findPlexMatch } from '@/lib/utils/audiobook-matcher';
import { parseAudibleRegion, resolveAudiobookDetails } from '@/lib/services/audible-details-resolver';
import { RMABLogger } from '@/lib/utils/logger';
import { shouldSkipAutoSearch } from '@/lib/utils/release-date';
import { seedAsin, getSiblingAsins } from '@/lib/services/works.service';
import { selectShelf, guessAudience, isAudienceDowngrade } from '@/lib/utils/shelf-router';
import { isLibraryCoverSource, sanitizeCoverArtUrl } from '@/lib/utils/cover-art-url';
import { createRequestReplacing, RE_REQUESTABLE_STATUSES, RequestAlreadyReplacedError } from '@/lib/services/request-rerequest';
import { decideAutoReRequest, removedFromLibrarySkip, type AutoReRequestGo } from '@/lib/services/auto-rerequest';

const logger = RMABLogger.create('RequestCreator');

export interface CreateRequestInput {
  asin: string;
  title: string;
  author: string;
  narrator?: string;
  description?: string;
  coverArtUrl?: string;
  /** Audible region the ASIN came from (store-specific ASINs); tried first for details. */
  region?: string;
}

export interface CreateRequestOptions {
  skipAutoSearch?: boolean;
  /** When true, skip the per-user ignore list check (used for manual requests) */
  bypassIgnore?: boolean;
  /**
   * Explicit shelf (library) to file this request into, overriding automatic
   * language/audience routing. When set and it matches a configured shelf, that
   * shelf's media path + library id win. Ignored if it matches no shelf.
   */
  shelfLibraryId?: string;
  /**
   * Allow an override that files a book into a shelf for a *younger* audience
   * than the book itself (e.g. an adult title into a kids library). Admin-only;
   * the API route must verify the caller is an admin before passing this.
   */
  forceShelfOverride?: boolean;
  /** Shelf sync and watched lists: never replace a cancelled request, back off on failures (auto-rerequest.ts) */
  automatic?: boolean;
}

export type CreateRequestResult =
  | { success: true; request: any }
  | {
      success: false;
      reason:
        | 'already_available'
        | 'being_processed'
        | 'duplicate'
        | 'user_not_found'
        | 'ignored'
        | 'cancelled_by_user'
        | 'retry_not_due'
        | 'removed_from_library'
        | 'unsafe_audience_override';
      message: string;
    };

/**
 * Create a request for a user, with full duplicate detection, library checks,
 * Audnexus enrichment, approval flow, notifications, and search job triggering.
 */
export async function createRequestForUser(
  userId: string,
  audiobook: CreateRequestInput,
  options: CreateRequestOptions = {}
): Promise<CreateRequestResult> {
  const { skipAutoSearch = false, bypassIgnore = false, automatic = false, shelfLibraryId: shelfOverride, forceShelfOverride = false } = options;

  // Check for existing active request (downloaded/available) for this ASIN
  const existingActiveRequest = await prisma.request.findFirst({
    where: {
      audiobook: { audibleAsin: audiobook.asin },
      type: 'audiobook',
      status: { in: ['downloaded', 'available'] },
      deletedAt: null,
    },
  });

  if (existingActiveRequest) {
    const status = existingActiveRequest.status;
    return {
      success: false,
      reason: status === 'available' ? 'already_available' : 'being_processed',
      message: status === 'available'
        ? 'This audiobook is already available in your library'
        : 'This audiobook is being processed and will be available soon',
    };
  }

  // A book removed from the library comes back only through a manual request (#214)
  const removedSkip = automatic ? await removedFromLibrarySkip(audiobook.asin) : null;
  if (removedSkip) return removedSkip;

  // Check if audiobook is already in Plex/ABS library
  const plexMatch = await findPlexMatch({
    asin: audiobook.asin,
    title: audiobook.title,
    author: audiobook.author,
    narrator: audiobook.narrator,
  });

  if (plexMatch) {
    return {
      success: false,
      reason: 'already_available',
      message: 'This audiobook is already available in your library',
    };
  }

  // Check per-user ignore list (skipped for manual requests via bypassIgnore)
  if (!bypassIgnore) {
    const isIgnored = await checkIgnoreList(userId, audiobook.asin);
    if (isIgnored) {
      return {
        success: false,
        reason: 'ignored',
        message: 'This audiobook is on your ignore list',
      };
    }
  }

  // Fetch full details from Audnexus for year/series/releaseDate
  let year: number | undefined;
  let series: string | undefined;
  let seriesPart: string | undefined;
  let seriesAsin: string | undefined;
  let releaseDate: Date | null = null;
  let bookLanguage: string | undefined;
  let bookGenres: string[] | undefined;
  try {
    const audnexusData = (await resolveAudiobookDetails(audiobook.asin, parseAudibleRegion(audiobook.region)))?.audiobook ?? null;

    if (audnexusData?.releaseDate) {
      try {
        const parsed = new Date(audnexusData.releaseDate);
        if (!isNaN(parsed.getTime())) {
          releaseDate = parsed;
          const releaseYear = parsed.getFullYear();
          if (!isNaN(releaseYear)) {
            year = releaseYear;
          }
        }
      } catch {
        // Ignore parse errors
      }
    }
    if (audnexusData?.series) series = audnexusData.series;
    if (audnexusData?.seriesPart) seriesPart = audnexusData.seriesPart;
    if (audnexusData?.seriesAsin) seriesAsin = audnexusData.seriesAsin;
    if (audnexusData?.language) bookLanguage = audnexusData.language;
    if (audnexusData?.genres) bookGenres = audnexusData.genres;
  } catch (error) {
    logger.warn(`Failed to fetch Audnexus data for ASIN ${audiobook.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }

  // Resolve the target shelf (multi-library routing). Stored on the audiobook so
  // the organize step files the download into the right library path. Falls back
  // to the global media_dir downstream when no shelf matches.
  let shelfMediaPath: string | null = null;
  let shelfLibraryId: string | null = null;

  // Load shelves (best-effort; routing is optional).
  let shelves: Awaited<ReturnType<ReturnType<typeof getConfigService>['getShelves']>> = [];
  try {
    shelves = await getConfigService().getShelves();
  } catch (error) {
    logger.warn(`Shelf routing failed for ASIN ${audiobook.asin}: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }

  if (shelves.length > 0) {
    // An explicit override (from the request dialog) wins over auto-routing.
    const overridden = shelfOverride
      ? shelves.find((s) => s.libraryId === shelfOverride)
      : undefined;
    if (overridden) {
      // Guard: never let a manual override file a book into a shelf for a
      // younger audience than the book itself (e.g. an adult title into a kids
      // library) unless an admin explicitly forces it.
      const bookAudience = guessAudience(bookGenres);
      if (isAudienceDowngrade(bookAudience, overridden.audience) && !forceShelfOverride) {
        return {
          success: false,
          reason: 'unsafe_audience_override',
          message: `"${audiobook.title}" looks like a ${bookAudience} title; filing it into a ${overridden.audience} library is blocked. An admin can force this.`,
        };
      }
      shelfMediaPath = overridden.mediaPath || null;
      shelfLibraryId = overridden.libraryId || null;
      logger.info(`Shelf override for "${audiobook.title}" -> library ${shelfLibraryId}${forceShelfOverride ? ' (forced)' : ''}`);
    } else {
      if (shelfOverride) {
        logger.warn(`Shelf override "${shelfOverride}" matched no configured shelf; falling back to auto-routing`);
      }
      const route = selectShelf({ language: bookLanguage, genres: bookGenres }, shelves);
      if (route.shelf) {
        shelfMediaPath = route.shelf.mediaPath || null;
        shelfLibraryId = route.shelf.libraryId || null;
      } else {
        logger.info(`No shelf auto-matched for "${audiobook.title}" (${route.reason}); will use default media path`);
      }
    }
  }

  // Find or create audiobook record
  let audiobookRecord = await prisma.audiobook.findFirst({
    where: { audibleAsin: audiobook.asin },
  });

  if (!audiobookRecord) {
    audiobookRecord = await prisma.audiobook.create({
      data: {
        audibleAsin: audiobook.asin,
        title: audiobook.title,
        author: audiobook.author,
        narrator: audiobook.narrator,
        description: audiobook.description,
        coverArtUrl: sanitizeCoverArtUrl(audiobook.coverArtUrl),
        year,
        series,
        seriesPart,
        seriesAsin,
        shelfMediaPath,
        shelfLibraryId,
        status: 'requested',
      },
    });
    logger.debug(`Created audiobook ${audiobookRecord.id} for ASIN ${audiobook.asin}`);
  } else {
    // Update existing record with clean metadata (e.g. Audnexus title replacing Goodreads title)
    const updates: Record<string, any> = {};
    if (audiobook.title && audiobook.title !== audiobookRecord.title) updates.title = audiobook.title;
    if (audiobook.author && audiobook.author !== audiobookRecord.author) updates.author = audiobook.author;
    const safeCoverArtUrl = sanitizeCoverArtUrl(audiobook.coverArtUrl);
    // Fill a missing cover, or upgrade one the library can't use (e.g. a shelf-sync fallback) to one it can
    const existingCover = sanitizeCoverArtUrl(audiobookRecord.coverArtUrl);
    if (safeCoverArtUrl && (!existingCover || (!isLibraryCoverSource(existingCover) && isLibraryCoverSource(safeCoverArtUrl)))) {
      updates.coverArtUrl = safeCoverArtUrl;
    }
    if (year) updates.year = year;
    if (series) updates.series = series;
    if (seriesPart) updates.seriesPart = seriesPart;
    if (seriesAsin) updates.seriesAsin = seriesAsin;
    if (shelfMediaPath) updates.shelfMediaPath = shelfMediaPath;
    if (shelfLibraryId) updates.shelfLibraryId = shelfLibraryId;

    if (Object.keys(updates).length > 0) {
      audiobookRecord = await prisma.audiobook.update({
        where: { id: audiobookRecord.id },
        data: updates,
      });
    }
  }

  // Seed works table for cross-ASIN matching (Layer 2: request-time seeding)
  seedAsin(
    audiobook.asin,
    audiobookRecord.title,
    audiobookRecord.author,
    audiobookRecord.narrator || undefined,
    undefined // duration not available at request time
  ).catch(() => {});

  // Check if user already has an active request for this audiobook
  const existingRequest = await prisma.request.findFirst({
    where: {
      userId,
      audiobookId: audiobookRecord.id,
      type: 'audiobook',
      deletedAt: null,
    },
  });

  // A failed/warn/cancelled request is replaced by the new one (atomically, below),
  // keeping its blocklist; it is not touched until the new request is created
  let replacesRequest: { id: string; customSearchTerms: string | null } | null = null;
  let autoReRequest: AutoReRequestGo | undefined; // set only by automatic callers; user requests start at count 0
  if (existingRequest) {
    if (!RE_REQUESTABLE_STATUSES.includes(existingRequest.status)) {
      return {
        success: false,
        reason: 'duplicate',
        message: 'You have already requested this audiobook',
      };
    }
    if (automatic) {
      const decision = await decideAutoReRequest(existingRequest, audiobookRecord.title);
      if (decision.skip) return decision.skip;
      autoReRequest = decision;
    }
    replacesRequest = { id: existingRequest.id, customSearchTerms: existingRequest.customSearchTerms ?? null };
  }

  // Check ANY user's active request for same audiobook (avoid duplicate processing)
  const anyActiveRequest = await prisma.request.findFirst({
    where: {
      audiobookId: audiobookRecord.id,
      type: 'audiobook',
      status: { notIn: ['failed', 'warn', 'cancelled', 'available', 'downloaded'] },
      deletedAt: null,
    },
  });

  if (anyActiveRequest && anyActiveRequest.userId !== userId) {
    return {
      success: false,
      reason: 'being_processed',
      message: 'This audiobook is already being requested by another user',
    };
  }

  // Determine if approval is needed
  let needsApproval = false;
  let shouldTriggerSearch = !skipAutoSearch;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, autoApproveRequests: true, plexUsername: true },
  });

  if (!user) {
    return { success: false, reason: 'user_not_found', message: 'User not found' };
  }

  if (user.role === 'admin') {
    needsApproval = false;
  } else {
    if (user.autoApproveRequests === true) {
      needsApproval = false;
    } else if (user.autoApproveRequests === false) {
      needsApproval = true;
    } else {
      const globalConfig = await prisma.configuration.findUnique({
        where: { key: 'auto_approve_requests' },
      });
      const globalAutoApprove = globalConfig === null ? true : globalConfig.value === 'true';
      needsApproval = !globalAutoApprove;
    }
  }

  // Evaluate release-date gate (skip-unreleased-auto-search)
  let releaseGateSkip = false;
  if (!needsApproval && !skipAutoSearch) {
    try {
      const configService = getConfigService();
      const skipUnreleasedSetting = (await configService.get('indexer.skip_unreleased')) !== 'false';
      const gate = shouldSkipAutoSearch({ releaseDate }, skipUnreleasedSetting);
      releaseGateSkip = gate.skip;
    } catch (error) {
      logger.warn(`Failed to evaluate release-date gate: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  let initialStatus: string;
  if (needsApproval) {
    initialStatus = 'awaiting_approval';
    shouldTriggerSearch = false;
  } else if (skipAutoSearch) {
    initialStatus = 'awaiting_search';
  } else if (releaseGateSkip) {
    initialStatus = 'awaiting_release';
    shouldTriggerSearch = false;
  } else {
    initialStatus = 'pending';
  }

  // Create the request (replacing a failed one keeps its blocklist and search terms)
  let newRequest;
  try {
    newRequest = await createRequestReplacing(
      {
        data: {
          userId,
          audiobookId: audiobookRecord.id,
          status: initialStatus,
          type: 'audiobook',
          progress: 0,
          releaseDate,
          ...(replacesRequest?.customSearchTerms && { customSearchTerms: replacesRequest.customSearchTerms }),
          ...(autoReRequest && { autoRerequestCount: autoReRequest.nextCount }),
        },
        include: {
          audiobook: true,
          user: { select: { id: true, plexUsername: true } },
        },
      },
      replacesRequest?.id ?? null
    );
  } catch (error) {
    if (error instanceof RequestAlreadyReplacedError) {
      logger.info(`Request ${error.requestId} was re-requested concurrently; not creating a second request`);
      return { success: false, reason: 'duplicate', message: 'You have already requested this audiobook' };
    }
    throw error;
  }
  if (replacesRequest) {
    logger.debug(`Replaced ${existingRequest?.status} request ${replacesRequest.id} with ${newRequest.id} (blocklist carried over)`);
    if (autoReRequest) logger.info(`${autoReRequest.logLine} (new request ${newRequest.id})`);
  }

  if (releaseGateSkip) {
    logger.info(`Skipped auto-search for unreleased book`, {
      gateSource: 'InitialAutoSearch',
      requestId: newRequest.id,
      audiobookTitle: audiobookRecord.title,
      releaseDate: releaseDate?.toISOString() ?? null,
    });
  }

  const jobQueue = getJobQueueService();

  // Send notification
  const notificationType = initialStatus === 'awaiting_approval' ? 'request_pending_approval' : 'request_approved';
  await jobQueue.addNotificationJob(
    notificationType,
    newRequest.id,
    audiobookRecord.title,
    audiobookRecord.author,
    user.plexUsername || 'Unknown User'
  ).catch((error) => {
    logger.error('Failed to queue notification', { error: error instanceof Error ? error.message : String(error) });
  });

  // Trigger search job
  if (shouldTriggerSearch) {
    await jobQueue.addSearchJob(newRequest.id, {
      id: audiobookRecord.id,
      title: audiobookRecord.title,
      author: audiobookRecord.author,
      asin: audiobookRecord.audibleAsin || undefined,
    });
  }

  return { success: true, request: newRequest };
}

/**
 * Check if an ASIN (or any of its sibling ASINs via the works table)
 * is on the user's ignore list. Returns true if the book should be blocked.
 */
async function checkIgnoreList(userId: string, asin: string): Promise<boolean> {
  // Direct check: is this exact ASIN ignored?
  const directIgnore = await prisma.ignoredAudiobook.findUnique({
    where: { userId_asin: { userId, asin } },
  });
  if (directIgnore) return true;

  // Works-system expansion: check sibling ASINs
  try {
    const siblingMap = await getSiblingAsins([asin]);
    const siblings = siblingMap.get(asin);
    if (siblings && siblings.length > 0) {
      const siblingIgnore = await prisma.ignoredAudiobook.findFirst({
        where: {
          userId,
          asin: { in: siblings },
        },
      });
      if (siblingIgnore) return true;
    }
  } catch {
    // Works expansion is best-effort — if it fails, only direct check applies
  }

  return false;
}
