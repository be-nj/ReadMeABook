/**
 * Component: Organize Stop Tests (an import that waits for an admin)
 * Documentation: documentation/phase3/file-organization.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RMABLogger } from '@/lib/utils/logger';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const jobQueueMock = vi.hoisted(() => ({ addNotificationJob: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));

const { stopImport } = await import('@/lib/processors/organize-stop');
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as RMABLogger;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.request.findUnique.mockResolvedValue({ id: 'req-1', audiobook: { title: 'Book', author: 'Author' }, user: { plexUsername: 'reader' } });
  jobQueueMock.addNotificationJob.mockResolvedValue(undefined);
});

describe('stopImport', () => {
  it.each([[false, 'warn'], [true, 'failed']])('final %s: the request goes to %s, with one notification', async (final, status) => {
    expect(await stopImport('req-1', 'Why', final, logger)).toEqual({ success: false, message: 'Why', requestId: 'req-1' });
    expect(prismaMock.request.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status, errorMessage: 'Why' }) }));
    expect(jobQueueMock.addNotificationJob).toHaveBeenCalledTimes(1);
  });

  it('a request cancelled meanwhile is left alone', async () => {
    prismaMock.request.updateMany.mockResolvedValue({ count: 0 });
    await stopImport('req-1', 'Why', false, logger);
    expect(jobQueueMock.addNotificationJob).not.toHaveBeenCalled();
  });
});
