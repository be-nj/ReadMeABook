/**
 * Component: Orphaned Requests (an in-between status whose job is gone)
 * Documentation: documentation/backend/services/scheduler.md
 *
 * A status is written before its job is queued, and Redis can lose its last second: a crash in between
 * leaves a request that nothing works on. Once after startup such requests go to a status somebody or
 * something continues from. No job is started here. Statuses that wait for a person or a schedule
 * (awaiting_*, denied, failed, warn, ...) are never touched.
 */

import { prisma } from '@/lib/db';
import { getJobQueueService } from '@/lib/services/job-queue.service';
import { isProcessStopping } from '@/lib/utils/process-stopping';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('Startup');

/** A live process writes a status and queues its job far within this time */
export const ORPHAN_CHECK_DELAY_MS = 2 * 60 * 1000;

const SEARCH = { status: 'awaiting_search', errorMessage: 'The search was interrupted by a restart. It runs again with the next scheduled search.' };

/** What each in-between status becomes; never a new download or import on its own */
const RESET: Record<string, { status: string; errorMessage: string }> = {
  pending: SEARCH,
  searching: SEARCH,
  downloading: { status: 'failed', errorMessage: 'The download was interrupted by a restart and is no longer followed. Retry the download or search again.' },
  processing: { status: 'warn', errorMessage: 'The import was interrupted by a restart. Retry it, or run the manual import again.' },
};

/**
 * Reset requests that keep an in-between status for ORPHAN_CHECK_DELAY_MS while neither queue holds a job
 * for them. A queue that cannot be read resets nothing. Returns how many were reset.
 */
export async function resetOrphanedRequests(delayMs: number = ORPHAN_CHECK_DELAY_MS): Promise<number> {
  const candidates = await prisma.request.findMany({
    where: { status: { in: Object.keys(RESET) }, deletedAt: null },
    select: { id: true, status: true, updatedAt: true },
  });
  if (candidates.length === 0) return 0;
  await new Promise<void>((resolve) => { setTimeout(resolve, delayMs).unref?.(); });
  if (isProcessStopping()) return 0;

  // Twice: a job that moves between Bull's lists during one read could be missed by it
  const queue = getJobQueueService();
  const live = new Set([...await queue.getLiveRequestIds(), ...await queue.getLiveRequestIds()]);

  let count = 0;
  for (const { id, status, updatedAt } of candidates) {
    if (live.has(id)) continue;
    // Only while nothing has touched the request since it was read
    const written = await prisma.request.updateMany({
      where: { id, status, updatedAt, deletedAt: null },
      data: { ...RESET[status], progress: 0 },
    });
    if (written.count === 0) continue;
    count++;
    logger.warn(`Request ${id} was "${status}" without a job; now "${RESET[status].status}"`);
  }
  return count;
}

/** Runs in the background: startup never waits for it, and a failure only warns */
export function startOrphanCheckInBackground(): void {
  void resetOrphanedRequests().catch((error: unknown) => {
    logger.warn('Could not check for requests without a job', { error: error instanceof Error ? error.message : String(error) });
  });
}
