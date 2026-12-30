/**
 * Component: Orphaned Requests Tests (an in-between status whose job is gone)
 * Documentation: documentation/backend/services/scheduler.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string; status: string; updatedAt: Date; deletedAt: Date | null; errorMessage?: string | null };
type Where = { id?: string; status: string | { in: string[] }; updatedAt?: Date };
const db = vi.hoisted(() => ({ rows: [] as Row[] }));
const liveMock = vi.hoisted(() => vi.fn<() => Promise<Set<string>>>());
const stopping = vi.hoisted(() => ({ value: false }));

const matches = (row: Row, { id, status, updatedAt }: Where) =>
  (!id || row.id === id) && !row.deletedAt
  && (typeof status === 'string' ? row.status === status : status.in.includes(row.status))
  && (!updatedAt || row.updatedAt.getTime() === updatedAt.getTime());

vi.mock('@/lib/db', () => ({
  prisma: {
    request: {
      findMany: vi.fn(async ({ where }: { where: Where }) => db.rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const hit = db.rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
  },
}));
// Only the read: a call that queues a job would throw
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => ({ getLiveRequestIds: liveMock }) }));
vi.mock('@/lib/utils/process-stopping', () => ({ isProcessStopping: () => stopping.value }));

const { resetOrphanedRequests } = await import('@/lib/startup/orphaned-requests');

const row = (status: string, id = status): Row => ({ id, status, updatedAt: new Date('2026-01-01T00:00:00Z'), deletedAt: null });
const statuses = () => Object.fromEntries(db.rows.map((r) => [r.id, r.status]));

beforeEach(() => {
  db.rows = [];
  stopping.value = false;
  liveMock.mockReset().mockResolvedValue(new Set());
});

describe('resetOrphanedRequests', () => {
  it('moves requests without a job to a status that can go on, and says why', async () => {
    db.rows = ['pending', 'searching', 'downloading', 'processing'].map((s) => row(s));
    expect(await resetOrphanedRequests(0)).toBe(4);
    expect(statuses()).toEqual({ pending: 'awaiting_search', searching: 'awaiting_search', downloading: 'failed', processing: 'warn' });
    for (const r of db.rows) expect(r.errorMessage).toMatch(/interrupted by a restart/);
  });

  it('leaves a request whose job is queued or running, also one seen in only one of the two reads', async () => {
    db.rows = [row('processing', 'a'), row('downloading', 'b')];
    liveMock.mockResolvedValueOnce(new Set(['a'])).mockResolvedValueOnce(new Set(['b']));
    expect(await resetOrphanedRequests(0)).toBe(0);
    expect(statuses()).toEqual({ a: 'processing', b: 'downloading' });
  });

  it('never touches requests that wait for a person or a schedule, or are done', async () => {
    const waiting = ['awaiting_approval', 'awaiting_search', 'awaiting_release', 'awaiting_import', 'failed', 'warn', 'denied', 'cancelled', 'downloaded', 'available'];
    db.rows = [...waiting.map((s) => row(s)), { ...row('processing', 'deleted'), deletedAt: new Date() }];
    const before = statuses();
    expect(await resetOrphanedRequests(0)).toBe(0);
    expect(statuses()).toEqual(before);
  });

  it('leaves a request that something touched meanwhile, even with the same status', async () => {
    db.rows = [row('pending')];
    liveMock.mockImplementation(async () => { db.rows[0].updatedAt = new Date(); return new Set(); });
    expect(await resetOrphanedRequests(0)).toBe(0);
    expect(statuses()).toEqual({ pending: 'pending' });
  });

  it('resets nothing when the queues cannot be read or the app is stopping', async () => {
    db.rows = [row('processing')];
    liveMock.mockRejectedValueOnce(new Error('redis down'));
    await expect(resetOrphanedRequests(0)).rejects.toThrow('redis down');
    stopping.value = true;
    expect(await resetOrphanedRequests(0)).toBe(0);
    expect(statuses()).toEqual({ processing: 'processing' });
  });
});
