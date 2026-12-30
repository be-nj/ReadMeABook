/**
 * Component: Bulk Import Scan API (SSE)
 * Documentation: documentation/features/bulk-import.md
 *
 * Streams audiobook discovery and Audible matching results via Server-Sent Events.
 * Admin-only. Validates path is within allowed roots.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { RMABLogger } from '@/lib/utils/logger';
import { discoverAudiobooks, cleanSearchString } from '@/lib/utils/bulk-import-scanner';
import { resolveAudiobookDetails, searchShelfStores } from '@/lib/services/audible-details-resolver';
import { lookUpBookDetails } from '@/lib/services/request-book-details';
import { getImportBlock, loadImportRoots, isInMediaFolder } from '@/lib/utils/bulk-import-checks';
import { loadImportTargets } from '@/lib/services/import-target';
import { getImportRoots, isInImportRoots, normalizeImportPath } from '@/lib/utils/import-roots';
import { readJsonBody } from '@/lib/utils/request-body';
import { asinShaped } from '@/lib/utils/asin';
import { catalogTitleFitsFolder, extractDigitAsinCandidate } from '@/lib/utils/bulk-import-asin';
import { getConfigService } from '@/lib/services/config.service';
import { getLanguageForRegion } from '@/lib/constants/language-config';

const logger = RMABLogger.create('API.Admin.BulkImport.Scan');

const AUDIBLE_SEARCH_DELAY_MS = 1500;

/** Delay helper for rate limiting. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(request: NextRequest) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      const fs = await import('fs/promises');

      let body: any;
      try {
        const bodyResult = await readJsonBody(request);
        if (!bodyResult.ok) return bodyResult.response;
        body = bodyResult.data;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }

      const { rootPath } = body;
      // The shelf whose Audible stores the text search asks (the primary one when omitted)
      const shelf = typeof body.shelf === 'string' ? body.shelf : undefined;
      if (!rootPath) {
        return NextResponse.json({ error: 'rootPath is required' }, { status: 400 });
      }

      // Validate path
      const roots = await getImportRoots();
      const allowedRoots = roots.map((root) => root.resolved);
      const normalizedPath = normalizeImportPath(rootPath);

      if (!isInImportRoots(normalizedPath, roots)) {
        return NextResponse.json(
          { error: 'Access denied: path outside allowed directories' },
          { status: 403 }
        );
      }

      // Verify directory exists
      try {
        const stat = await fs.stat(normalizedPath);
        if (!stat.isDirectory()) {
          return NextResponse.json({ error: 'Path is not a directory' }, { status: 400 });
        }
      } catch {
        return NextResponse.json({ error: 'Directory not found' }, { status: 404 });
      }

      logger.info(`Bulk import scan started: ${normalizedPath}`);

      // Create SSE stream
      const encoder = new TextEncoder();
      const abortController = new AbortController();

      const stream = new ReadableStream({
        async start(controller) {
          const send = (event: string, data: any) => {
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
              );
            } catch {
              /* stream closed */
            }
          };

          try {
            // Phase 1: Discover audiobook folders
            const audiobooks = await discoverAudiobooks(
              normalizedPath,
              (progress) => {
                send('progress', progress);
              },
              abortController.signal,
              allowedRoots
            );

            if (audiobooks.length === 0) {
              send('complete', { audiobooks: [], message: 'No audiobooks found' });
              controller.close();
              return;
            }

            send('discovery_complete', {
              totalFound: audiobooks.length,
              message: `Found ${audiobooks.length} audiobook folders`,
            });

            // Phase 2: Match each audiobook against Audible
            const importRoots = await loadImportRoots();
            const targetsOf = await loadImportTargets();
            const results: any[] = [];

            for (let i = 0; i < audiobooks.length; i++) {
              if (abortController.signal.aborted) break;

              const book = audiobooks[i];

              send('matching', {
                current: i + 1,
                total: audiobooks.length,
                folderName: book.folderName,
                searchTerm: book.searchTerm,
              });

              let match: any = null;
              let inLibrary = false;
              let hasActiveRequest = false;
              // A confirmed all-digit candidate counts as an extracted ASIN; an unconfirmed one is never shown
              let extractedAsin = book.extractedAsin;

              try {
                // If the scanner extracted an ASIN directly from the folder name,
                // use a direct ASIN lookup (Audnexus API) — more reliable than a
                // keyword text search. Fall back to text search if the lookup fails.
                if (book.extractedAsin) {
                  try {
                    const asinResult = await lookUpBookDetails(book.extractedAsin, { fillSeries: false });
                    if (asinResult) {
                      match = asinResult;
                    }
                  } catch {
                    /* ASIN lookup failed — fall through to text search */
                  }
                } else {
                  // An all-digit ASIN (older books use their ISBN-10) is only a candidate: it is a
                  // direct match when the catalog title fits the folder name. Otherwise, as before,
                  // the text search below runs on book.searchTerm.
                  const candidate = extractDigitAsinCandidate(book.folderName);
                  if (candidate) {
                    try {
                      const resolved = asinShaped(candidate) ? await resolveAudiobookDetails(candidate, undefined, { fillSeries: false }) : null;
                      const candidateResult = resolved?.audiobook;
                      if (candidateResult) {
                        // Compared in the language of the store that answered
                        const candidateLangConfig = getLanguageForRegion(resolved.region ?? await getConfigService().getAudibleRegion());
                        if (catalogTitleFitsFolder(candidateResult.title, book.folderName, candidateLangConfig)) {
                          match = candidateResult;
                          extractedAsin = candidate;
                        }
                      }
                    } catch {
                      /* candidate lookup failed — fall through to text search */
                    }
                  }
                }

                if (!match) {
                  // When an ASIN was extracted from the folder name but the direct
                  // lookup failed, prefer the folder name as the text search term
                  // over book.searchTerm. book.searchTerm may come from a single
                  // tagged file whose album tag is unreliable (e.g. a series name
                  // or intro track), whereas the folder name is the human-assigned
                  // title and is more likely to be accurate.
                  const textSearchTerm = book.extractedAsin
                    ? cleanSearchString(book.folderName)
                    : book.searchTerm;
                  // The files are already on disk: match them in any language
                  match = (await searchShelfStores(textSearchTerm, shelf))[0] ?? null;
                }

                if (match) {
                  // In the library, else an active request by any user (the import refuses both)
                  const block = await getImportBlock(match.asin);
                  inLibrary = block.inLibrary;
                  hasActiveRequest = !inLibrary && block.hasActiveRequest;
                }
              } catch (searchError) {
                logger.warn(
                  `Audible search failed for "${book.searchTerm}": ${
                    searchError instanceof Error ? searchError.message : String(searchError)
                  }`
                );
              }

              const [target] = await targetsOf([{
                asin: match?.asin ?? '', title: match?.title ?? book.folderName, folderPath: normalizeImportPath(book.folderPath), known: match,
              }]);

              const result = {
                index: i,
                folderPath: book.folderPath,
                folderName: book.folderName,
                relativePath: book.relativePath,
                audioFileCount: book.audioFileCount,
                totalSizeBytes: book.totalSizeBytes,
                metadataSource: book.metadataSource,
                extractedAsin,
                searchTerm: book.searchTerm,
                audioFiles: book.audioFiles,
                match: match
                  ? {
                      asin: match.asin,
                      title: match.title,
                      author: match.author,
                      narrator: match.narrator,
                      coverArtUrl: match.coverArtUrl,
                      durationMinutes: match.durationMinutes,
                    }
                  : null,
                inLibrary,
                hasActiveRequest,
                // Delivered files: the review screen offers no Change match on them
                inMediaFolder: await isInMediaFolder(book.folderPath, book.audioFiles, importRoots),
                // The library the import will file the book into, as far as it is known without a lookup
                target,
              };

              results.push(result);
              send('book_matched', result);

              // Rate limit: wait between Audible searches (except after last)
              if (i < audiobooks.length - 1) {
                await delay(AUDIBLE_SEARCH_DELAY_MS);
              }
            }

            send('complete', {
              totalFound: results.length,
              matched: results.filter((r) => r.match !== null).length,
              inLibrary: results.filter((r) => r.inLibrary).length,
            });
          } catch (error) {
            logger.error('Bulk import scan failed', {
              error: error instanceof Error ? error.message : String(error),
            });
            send('error', {
              message: error instanceof Error ? error.message : 'Scan failed',
            });
          } finally {
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        },
        cancel() {
          abortController.abort();
        },
      });

      // Cast to NextResponse: SSE streams require raw Response constructor,
      // but requireAdmin types expect NextResponse. The Response is valid at runtime.
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      }) as unknown as NextResponse;
    });
  });
}
