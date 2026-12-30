/**
 * Component: Admin Manual Import Target API
 * Documentation: documentation/features/manual-import.md
 *
 * POST /api/admin/manual-import/target { asin, title?, folderPath, region?, shelfLibraryId? }: the library
 * this import would file the book into, for the dialog's last step. Writes nothing.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { prisma } from '@/lib/db';
import { previewManualImport } from '@/lib/services/manual-import-shelf';
import { lookUpBookDetails } from '@/lib/services/request-book-details';
import { getImportRoots, isInImportRoots, normalizeImportPath } from '@/lib/utils/import-roots';
import { RMABLogger } from '@/lib/utils/logger';
import { readJsonBody } from '@/lib/utils/request-body';

const logger = RMABLogger.create('API.Admin.ManualImport.Target');

export async function POST(request: NextRequest) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      try {
        const body = await readJsonBody(request);
        if (!body.ok) return body.response;
        const { asin, title, folderPath, region, shelfLibraryId } = body.data;
        if (typeof asin !== 'string' || !asin || typeof folderPath !== 'string' || !folderPath) {
          return NextResponse.json({ error: 'asin and folderPath are required' }, { status: 400 });
        }
        const normalizedPath = normalizeImportPath(folderPath);
        if (!isInImportRoots(normalizedPath, await getImportRoots())) {
          return NextResponse.json({ error: 'Access denied: path outside allowed directories' }, { status: 403 });
        }
        const book = await prisma.audiobook.findFirst({
          where: { audibleAsin: asin },
          select: { title: true, shelfMediaPath: true, shelfLibraryId: true },
        });
        return NextResponse.json(await previewManualImport({
          asin,
          title: book?.title ?? (typeof title === 'string' && title ? title : asin),
          saved: book,
          folderPath: normalizedPath,
          shelfOverride: typeof shelfLibraryId === 'string' ? shelfLibraryId : undefined,
          details: () => lookUpBookDetails(asin, { fillSeries: false, ...(typeof region === 'string' ? { region } : {}) }),
        }));
      } catch (error) {
        logger.error('Manual import target failed', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json({ error: 'The library could not be determined' }, { status: 500 });
      }
    });
  });
}
