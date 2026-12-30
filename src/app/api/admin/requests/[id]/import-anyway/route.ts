/**
 * Component: Admin Import Anyway API
 * Documentation: documentation/phase3/file-organization.md
 *
 * Imports the finished download of a request the edition check held (organize-edition-check.ts),
 * without checking its running time again: the decision is stored on the download
 * (DownloadHistory.editionAccepted), so a retried import keeps it.
 * A download held because its library folder holds another recording goes to a folder of its own
 * (or to the usual one, when that is free by now); its running time was not in question, so nothing is stored.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { prisma } from '@/lib/db';
import { isHeldForEdition, isHeldForFolder } from '@/lib/constants/edition-check';
import { getJobQueueService } from '@/lib/services/job-queue.service';
import { refuseAccessRequest } from '@/lib/services/access-request-guard';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('API.Admin.Requests.ImportAnyway');

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      try {
        const { id } = await params;
        const held = await prisma.request.findFirst({ where: { id, deletedAt: null } });
        if (!held) {
          return NextResponse.json({ error: 'NotFound', message: 'Request not found' }, { status: 404 });
        }
        const accessRefusal = await refuseAccessRequest(id);
        if (accessRefusal) return accessRefusal;
        if (!isHeldForEdition(held)) {
          return NextResponse.json({ error: 'InvalidStatus', message: 'This request has no download held before import' }, { status: 400 });
        }

        const download = await prisma.downloadHistory.findFirst({
          where: { requestId: id, selected: true },
          orderBy: { createdAt: 'desc' },
        });
        if (!download?.downloadPath) {
          return NextResponse.json({ error: 'NoDownload', message: 'The finished download was not found; use Manual Import' }, { status: 400 });
        }

        const jobQueue = getJobQueueService();
        if (await jobQueue.hasQueuedImport(id)) {
          return NextResponse.json({ error: 'ImportQueued', message: 'An import for this request is already queued or running' }, { status: 409 });
        }
        // Guarded on what was read, and before the job: two clicks queue one import
        const { count } = await prisma.request.updateMany({
          where: { id, status: held.status, errorMessage: held.errorMessage, deletedAt: null },
          data: { status: 'processing', progress: 100, errorMessage: null, autoRerequestCount: 0 },
        });
        if (count !== 1) {
          return NextResponse.json({ error: 'Changed', message: 'This request changed meanwhile; try again' }, { status: 409 });
        }
        const forFolder = isHeldForFolder(held);
        try {
          if (!forFolder) await prisma.downloadHistory.update({ where: { id: download.id }, data: { editionAccepted: true } });
          await jobQueue.addOrganizeJob(id, held.audiobookId, download.downloadPath, undefined, undefined, undefined, download.id, forFolder ? { separateFolder: true } : { acceptEdition: true });
        } catch (error) {
          await prisma.request.updateMany({
            where: { id, status: 'processing' },
            data: { status: held.status, errorMessage: held.errorMessage },
          });
          if (!forFolder) await prisma.downloadHistory.update({ where: { id: download.id }, data: { editionAccepted: false } }).catch(() => undefined);
          throw error;
        }
        logger.info(`Importing the held download of request ${id} anyway`, { requestId: id, adminId: req.user?.id });
        return NextResponse.json({ success: true, message: 'Import started' });
      } catch (error) {
        logger.error('Failed to import a held download', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json({ error: 'ImportError', message: 'Failed to start the import' }, { status: 500 });
      }
    });
  });
}
