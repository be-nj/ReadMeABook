/**
 * Component: Audiobook Search API Route
 * Documentation: documentation/integrations/audible.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { searchStores } from '@/lib/services/search-stores';
import { enrichAudiobooksWithMatches } from '@/lib/utils/audiobook-matcher';
import { deduplicateAndCollectGroups } from '@/lib/utils/deduplicate-audiobooks';
import { editionsByCard } from '@/lib/utils/collapsed-card-editions';
import { persistDedupGroups, collapseByExistingWorks } from '@/lib/services/works.service';
import { detachVetoedAsins } from '@/lib/services/works-heal';
import { PUBLIC_STORE_LIMIT, publicAudibleAccess } from '@/lib/middleware/public-audible-access';
import { RMABLogger } from '@/lib/utils/logger';
import { annotateWithIgnoreStatus } from '@/lib/utils/ignored-audiobooks';
import { getConfigService } from '@/lib/services/config.service';
import type { AudibleRegion } from '@/lib/types/audible';
import { asAudibleRegion, shelfRegions } from '@/lib/utils/shelf-regions';
import { LANGUAGE_DISPLAY_NAMES } from '@/lib/constants/language-config';
import { hasSearchFilters, overlongSearchFilters, readSearchFilters, SEARCH_FILTER_MAX_LENGTH } from '@/lib/utils/search-filters';

const logger = RMABLogger.create('API.Audiobooks.Search');

/**
 * Resolve the Audible regions a search fans out over (ADR-0002, amended):
 *  - explicit `region` param → that one store (API clients, power users);
 *  - `shelf=<libraryId>` → that shelf's store set (the UI's scope picker);
 *  - otherwise the primary shelf's stores (else the first shelf's);
 *  - no shelves at all → [undefined] = the global default service.
 */
async function resolveSearchRegions(
  regionParam: string | null,
  shelfParam: string | null,
): Promise<{ regions: Array<AudibleRegion | undefined>; shelf: string | null }> {
  const region = asAudibleRegion(regionParam);
  if (region) return { regions: [region], shelf: null };
  try {
    const shelves = await getConfigService().getShelves();
    const chosen =
      (shelfParam && shelves.find((s) => s.libraryId === shelfParam)) ||
      shelves.find((s) => s.isPrimary) ||
      shelves[0];
    if (chosen) {
      const regions = shelfRegions(chosen);
      if (regions.length > 0) return { regions, shelf: chosen.libraryId };
    }
  } catch {
    // Fall back to the global region.
  }
  return { regions: [undefined], shelf: null };
}

/**
 * GET /api/audiobooks/search?q=query&title=&author=&narrator=&page=1[&shelf=<libraryId>|&region=de]
 * Search for audiobooks on Audible. Needs keywords (q) or at least one title/author/narrator filter;
 * all four are trimmed (blank counts as absent), each filter at most SEARCH_FILTER_MAX_LENGTH characters.
 * A shelf's stores are searched in parallel and merged; every result carries the `region` it came
 * from (ASINs are store-specific). `failedRegions`: stores whose books are missing because they did not
 * answer; pass them as `without=uk,...` with the later pages. Request details and ignore flags are added
 * only for a checked account.
 */
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const query = (searchParams.get('q') || searchParams.get('query') || '').trim();
    const filters = readSearchFilters((name) => searchParams.get(name));
    const page = parseInt(searchParams.get('page') || '1', 10);

    if (!query && !hasSearchFilters(filters)) {
      return NextResponse.json(
        {
          error: 'ValidationError',
          message: 'A search query or a title, author or narrator filter is required',
        },
        { status: 400 }
      );
    }

    if (overlongSearchFilters(filters).length > 0) {
      return NextResponse.json(
        {
          error: 'ValidationError',
          message: `Title, author and narrator are each limited to ${SEARCH_FILTER_MAX_LENGTH} characters`,
        },
        { status: 400 }
      );
    }

    // Optional caller (session or API token); without one the calls are limited and ask fewer stores
    const access = await publicAudibleAccess(request);
    if (access.refusal) return access.refusal;
    const { userId } = access;

    const { regions: scope, shelf } = await resolveSearchRegions(searchParams.get('region'), searchParams.get('shelf'));

    const regions = userId ? scope : scope.slice(0, PUBLIC_STORE_LIMIT);

    // A store that failed on an earlier page stays out of the later ones: its first books would be missing
    const without = page > 1 ? (searchParams.get('without') ?? '').split(',') : [];
    const remaining = regions.filter((region) => !region || !without.includes(region));
    const asked = remaining.length > 0 ? remaining : regions;

    const perRegion = await searchStores(asked, query, page, { filters });
    for (const { results, region } of perRegion) {
      for (const book of results) (book as { region?: string }).region = region;
    }

    const failedNow = perRegion.filter((r) => r.failed).map((r) => r.region);
    const failedRegions = [
      ...regions.filter((region): region is AudibleRegion => !!region && !asked.includes(region)),
      ...(failedNow.length < perRegion.length ? failedNow : []),
    ];

    const filteredRegion = perRegion.find((r) => r.languageFilter)?.languageFilter;

    // Merge store by store (home store first); dedup below collapses the same
    // book's editions across stores and the works table remembers the siblings.
    const results = {
      query,
      page,
      results: perRegion.flatMap((r) => r.results),
      totalResults: perRegion.reduce((sum, r) => sum + (r.totalResults || 0), 0),
      hasMore: perRegion.some((r) => r.hasMore),
      // A shelf's stores share one language: one note with the hidden books of all of them
      languageFilter: filteredRegion && {
        language: filteredRegion.language,
        hiddenCount: perRegion.reduce((sum, r) => sum + (r.languageFilter?.hiddenCount ?? 0), 0),
      },
    };

    // Two-pass dedup: local title/narrator/duration matching first, then collapse
    // any remaining duplicates that the works table already knows are the same book
    // (handles cases where source metadata diverges across paths or pages).
    await detachVetoedAsins(results.results); // wrongly linked volumes (#599)
    const { books: dedupedResults, groups } = deduplicateAndCollectGroups(results.results);

    if (groups.length > 0) {
      persistDedupGroups(groups).catch(() => {});
    }

    const collapsedResults = await collapseByExistingWorks(dedupedResults);

    // Enrich search results with availability and request status information
    const enrichedResults = await enrichAudiobooksWithMatches(collapsedResults, userId, editionsByCard(groups));

    // Annotate with per-user ignore status
    const annotatedResults = await annotateWithIgnoreStatus(enrichedResults, userId);

    return NextResponse.json({
      success: true,
      query: results.query,
      results: annotatedResults,
      totalResults: enrichedResults.length,
      page: results.page,
      hasMore: results.hasMore,
      regions: perRegion.map((r) => r.region),
      shelf,
      ...(failedRegions.length > 0 && { failedRegions }),
      // Nothing found because no store answered, which is not "no results"
      ...(failedNow.length === perRegion.length && { noStoreAnswered: true }),
      // Only while the admin language filter is on: a page can then be empty with hasMore
      ...(results.languageFilter && {
        hiddenCount: results.languageFilter.hiddenCount,
        filterLanguage: LANGUAGE_DISPLAY_NAMES[results.languageFilter.language],
      }),
    });
  } catch (error) {
    logger.error('Failed to search audiobooks', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      {
        error: 'SearchError',
        message: 'Failed to search audiobooks',
      },
      { status: 500 }
    );
  }
}
