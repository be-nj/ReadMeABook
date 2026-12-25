/**
 * Component: Organize Stop (an import that waits for an admin)
 * Documentation: documentation/phase3/file-organization.md
 */

import { prisma } from '../db';
import { getJobQueueService } from '../services/job-queue.service';
import type { RMABLogger } from '../utils/logger';
import { updateRequestUnlessStopped } from '../utils/request-stop-guard';

/**
 * Ends an import that a retry would only repeat. `final` marks the request `failed` (a manual or bulk
 * import, whose folder and choices exist only in the job); otherwise it goes to `warn`, whose Retry runs
 * the import on the same download again. One notification, and only when the request was written: a
 * request cancelled or deleted meanwhile is left as it is. Returned, never thrown, so no queue retry,
 * no import-attempt count and no auto-block of a good release.
 */
export async function stopImport(
  requestId: string,
  message: string,
  final: boolean,
  logger: RMABLogger
): Promise<{ success: false; message: string; requestId: string }> {
  if (!(await updateRequestUnlessStopped(requestId, { status: final ? 'failed' : 'warn', errorMessage: message }))) {
    logger.info('Request was cancelled or deleted during the import; left as it is');
    return { success: false, message, requestId };
  }
  const request = await prisma.request.findUnique({
    where: { id: requestId },
    include: { audiobook: true, user: { select: { plexUsername: true } } },
  });
  if (request?.audiobook) {
    await getJobQueueService()
      .addNotificationJob('request_error', request.id, request.audiobook.title, request.audiobook.author, request.user?.plexUsername || 'Unknown User', message)
      .catch((error: unknown) => {
        logger.error('Failed to queue notification', { error: error instanceof Error ? error.message : String(error) });
      });
  }
  return { success: false, message, requestId };
}
