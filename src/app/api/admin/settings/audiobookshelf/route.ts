/**
 * Audiobookshelf Settings API
 * Documentation: documentation/settings-pages.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { ConfigUpdate } from '@/lib/services/config.service';
import { RMABLogger } from '@/lib/utils/logger';
import { resolveSecretForUrl } from '@/lib/utils/saved-credential';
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

        // Normalise shelves. Accept legacy libraryIds/libraryId from older clients
        // by deriving minimal shelves from them.
        type IncomingShelf = {
          libraryId?: unknown;
          language?: unknown;
          audience?: unknown;
          region?: unknown;
          regions?: unknown;
          mediaPath?: unknown;
          isPrimary?: unknown;
        };
        let normalizedShelves: Array<{
          libraryId: string;
          language: string;
          audience: 'kids' | 'teen' | 'adult';
          region: string;
          regions: string[];
          mediaPath: string;
          isPrimary: boolean;
        }>;

        // A shelf searches a set of Audible stores; its home store (regions[0])
        // implies the routing language (region → language is 1:1). Derive the
        // language when the client didn't send one, so routing never relies on
        // an empty language field. `region` stays as a mirror of regions[0].
        const { normalizeShelfRegions, languageForRegions } = await import('@/lib/utils/shelf-regions');

        if (Array.isArray(shelves)) {
          normalizedShelves = (shelves as IncomingShelf[])
            .filter((s) => s && typeof s.libraryId === 'string' && s.libraryId.length > 0)
            .map((s) => {
              const regions = normalizeShelfRegions(s.regions, s.region);
              return {
                libraryId: s.libraryId as string,
                language:
                  typeof s.language === 'string' && s.language.length > 0
                    ? s.language
                    : languageForRegions(regions),
                audience:
                  s.audience === 'kids' || s.audience === 'teen' || s.audience === 'adult'
                    ? s.audience
                    : 'adult',
                region: regions[0] ?? '',
                regions,
                mediaPath: typeof s.mediaPath === 'string' ? s.mediaPath : '',
                isPrimary: s.isPrimary === true,
              };
            });
        } else {
          const legacyIds: string[] = Array.isArray(libraryIds)
            ? libraryIds.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
            : (libraryId ? [libraryId] : []);
          normalizedShelves = legacyIds.map((id, i) => ({
            libraryId: id,
            language: '',
            audience: 'adult' as const,
            region: '',
            regions: [],
            mediaPath: '',
            isPrimary: i === 0,
          }));
        }

        // Ensure exactly one primary.
        if (normalizedShelves.length > 0 && !normalizedShelves.some((s) => s.isPrimary)) {
          normalizedShelves[0].isPrimary = true;
        }

        const ids = normalizedShelves.map((s) => s.libraryId);
        const primary = normalizedShelves.find((s) => s.isPrimary) || normalizedShelves[0];

        // Ebook library: a string ('' clears it); omitted keeps the saved value
        if (ebookLibraryId !== undefined && typeof ebookLibraryId !== 'string') {
          return NextResponse.json({ error: 'ebookLibraryId must be a string' }, { status: 400 });
        }

        const { getConfigService } = await import('@/lib/services/config.service');
        const configService = getConfigService();

        // Clearing both fields disconnects Audiobookshelf (URL and token removed together)
        const disconnect = !serverUrl && !apiToken;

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
          { key: 'audiobookshelf.shelves', value: JSON.stringify(normalizedShelves) },
          // Mirrors for owned-sync and legacy readers not yet using shelves.
          { key: 'audiobookshelf.library_ids', value: JSON.stringify(ids) },
          { key: 'audiobookshelf.library_id', value: primary?.libraryId || '' },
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

        // Update configuration
        await configService.setMany(updates);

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
          message: 'Audiobookshelf settings saved successfully'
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
