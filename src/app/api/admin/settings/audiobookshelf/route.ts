/**
 * Audiobookshelf Settings API
 * Documentation: documentation/settings-pages.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import type { ConfigUpdate, Shelf } from '@/lib/services/config.service';
import { legacyShelves, normalizeShelf, parseStoredShelves, shelfConfigError, shelfConfigWarnings, withOnePrimary } from '@/lib/utils/shelf-config';
import { RMABLogger } from '@/lib/utils/logger';
import { resolveSecretForUrl } from '@/lib/utils/saved-credential';
import { openRequestWarnings } from '@/lib/services/shelf-open-requests';
import { savedAudiobookshelfCredential } from '@/lib/services/saved-credentials.service';
import { readJsonBody } from '@/lib/utils/request-body';
import { REQUESTER_TAG_SETTING_KEY } from '@/lib/constants/requester-tags';
import { EXPLICIT_MARK_SETTING_KEY } from '@/lib/constants/explicit-mark';

const logger = RMABLogger.create('API.Admin.Settings.Audiobookshelf');

export async function PUT(request: NextRequest) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      try {
        const bodyResult = await readJsonBody(request);
        if (!bodyResult.ok) return bodyResult.response;
        const body = bodyResult.data;
        const { serverUrl, apiToken, shelves, libraryIds, libraryId, ebookLibraryId, triggerScanAfterImport, tagRequester, explicitMarkEnabled } = body;

        // Ebook library: a string ('' clears it); omitted keeps the saved value
        if (ebookLibraryId !== undefined && typeof ebookLibraryId !== 'string') {
          return NextResponse.json({ error: 'ebookLibraryId must be a string' }, { status: 400 });
        }

        const { getConfigService } = await import('@/lib/services/config.service');
        const configService = getConfigService();

        // Clearing both fields disconnects Audiobookshelf (URL and token removed together)
        const disconnect = !serverUrl && !apiToken;

        // Shelves (multi-library). `shelves` replaces the set. An older client sends only library ids: configured
        // shelves then keep their stores, audience and path, and libraryId names the primary one
        let nextShelves: Shelf[] | null = null; // null: `audiobookshelf.shelves` stays as it is
        let ids: string[] | null = null; // null: the mirrors stay too
        if (Array.isArray(shelves)) {
          nextShelves = withOnePrimary(shelves.map(normalizeShelf).filter((s): s is Shelf => s !== null));
        } else {
          const sentIds = Array.isArray(libraryIds) ? libraryIds.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0) : null;
          const sentPrimary = typeof libraryId === 'string' && libraryId ? libraryId : null;
          const stored = parseStoredShelves(await configService.get('audiobookshelf.shelves'));
          const known = (id: string) => stored.some((s) => s.libraryId === id);
          const wanted = sentIds ?? (sentPrimary ? (known(sentPrimary) ? stored.map((s) => s.libraryId) : [sentPrimary]) : []);
          if (wanted.length === 0) {
            if (disconnect) nextShelves = [];
          } else if (stored.length > 0) {
            const added = legacyShelves(
              wanted.filter((id) => !known(id)),
              await configService.get('audible.region'),
              await configService.get('media_dir')
            ).map((s) => ({ ...s, isPrimary: false }));
            const kept = [...stored.filter((s) => wanted.includes(s.libraryId)), ...added];
            nextShelves = withOnePrimary(
              sentPrimary && wanted.includes(sentPrimary) ? kept.map((s) => ({ ...s, isPrimary: s.libraryId === sentPrimary })) : kept
            );
          } else {
            // Still a config without shelves: they are derived when read, the first id as primary
            ids = sentPrimary && wanted.includes(sentPrimary) ? [sentPrimary, ...wanted.filter((id) => id !== sentPrimary)] : wanted;
          }
        }
        if (nextShelves) {
          const shelfError = disconnect ? null : shelfConfigError(nextShelves, await configService.get('download_dir'));
          if (shelfError) return NextResponse.json({ error: shelfError }, { status: 400 });
          ids = nextShelves.map((s) => s.libraryId);
        }
        const primaryId = nextShelves?.find((s) => s.isPrimary)?.libraryId ?? ids?.[0] ?? '';

        // A masked, empty or omitted token keeps the saved one — only when the URL stays the saved URL
        const resolvedToken = disconnect
          ? { ok: true as const, secret: '', reusedSaved: false }
          : await resolveSecretForUrl({
              kind: 'audiobookshelf',
              url: serverUrl,
              supplied: apiToken,
              emptyMeansSaved: true,
              optional: true,
              loadSaved: savedAudiobookshelfCredential,
            });
        if (!resolvedToken.ok) {
          return NextResponse.json({ error: resolvedToken.error }, { status: 400 });
        }

        const updates: ConfigUpdate[] = [
          { key: 'audiobookshelf.server_url', value: serverUrl || '' },
          ...(nextShelves ? [{ key: 'audiobookshelf.shelves', value: JSON.stringify(nextShelves) }] : []),
          // Mirrors for owned-sync and legacy readers not yet using shelves.
          ...(ids
            ? [
                { key: 'audiobookshelf.library_ids', value: JSON.stringify(ids) },
                { key: 'audiobookshelf.library_id', value: primaryId },
              ]
            : []),
          { key: 'audiobookshelf.trigger_scan_after_import', value: triggerScanAfterImport === true ? 'true' : 'false' },
        ];

        if (typeof ebookLibraryId === 'string') {
          updates.push({ key: 'audiobookshelf.ebook_library_id', value: ebookLibraryId.trim() });
        }

        // Write the token only when a new one was entered, or when disconnecting
        if (disconnect || (!resolvedToken.reusedSaved && resolvedToken.secret !== '')) {
          updates.push({
            key: 'audiobookshelf.api_token',
            value: resolvedToken.secret,
            encrypted: true,
          });
        }

        // Requester tags (#232): written only when sent as a boolean; a saved off → on change
        // queues the backfill once
        let startBackfill = false;
        if (typeof tagRequester === 'boolean') {
          const wasOn = (await configService.get(REQUESTER_TAG_SETTING_KEY)) === 'true';
          startBackfill = tagRequester && !wasOn;
          updates.push({ key: REQUESTER_TAG_SETTING_KEY, value: tagRequester ? 'true' : 'false' });
        }

        // Explicit mark (#542, off by default): written only when sent as a boolean
        if (typeof explicitMarkEnabled === 'boolean') {
          updates.push({ key: EXPLICIT_MARK_SETTING_KEY, value: explicitMarkEnabled ? 'true' : 'false' });
        }

        const warnings = nextShelves
          ? [...shelfConfigWarnings(nextShelves), ...(await openRequestWarnings(parseStoredShelves(await configService.get('audiobookshelf.shelves')), nextShelves))]
          : [];

        // In one transaction: the shelves and their mirrors, and the URL with its token, belong together
        await configService.setManyAtomic(updates);

        if (startBackfill) {
          try {
            const { getJobQueueService } = await import('@/lib/services/job-queue.service');
            await getJobQueueService().addBackfillRequesterTagsJob();
          } catch (error) {
            logger.error('Failed to queue the requester tag backfill', { error: error instanceof Error ? error.message : String(error) });
          }
        }

        return NextResponse.json({
          success: true,
          message: 'Audiobookshelf settings saved successfully',
          ...(warnings.length > 0 && { warnings }),
        });
      } catch (error) {
        logger.error('Failed to save Audiobookshelf settings', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json(
          { error: 'Failed to save settings' },
          { status: 500 }
        );
      }
    });
  });
}
