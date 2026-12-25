/**
 * Component: Edition Check Tests (a download that is probably another recording is not imported)
 * Documentation: documentation/phase3/file-organization.md
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RMABLogger } from '@/lib/utils/logger';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const jobQueueMock = vi.hoisted(() => ({ addNotificationJob: vi.fn(async () => undefined) }));
/** File name -> minutes the header claims / the packets add up to */
const probes = vi.hoisted(() => ({ header: {} as Record<string, number>, packets: {} as Record<string, number>, packetCalls: 0 }));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => jobQueueMock }));
vi.mock('@/lib/utils/chapter-merger', () => ({
  probeAudioFile: async (file: string) => {
    const minutes = probes.header[file.split('/').pop()!];
    if (minutes === undefined) throw new Error('unreadable');
    return { duration: minutes * 60_000 };
  },
}));
vi.mock('@/lib/utils/audio-duration', () => ({
  probeStreamDurationMs: async (file: string) => { probes.packetCalls++; return probes.packets[file.split('/').pop()!] * 60_000; },
}));

const { findEditionMismatch, findRuntimeWarning, holdForEdition, isEditionAccepted, isWithinTolerance, otherAsinInNames } = await import('@/lib/processors/organize-edition-check');
const { isHeldForEdition } = await import('@/lib/constants/edition-check');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as RMABLogger;
const ASIN = 'B0EDITION1';
let root: string;

const lists = (durationMinutes?: number) => async () => ({ asin: ASIN, title: 'Book', author: 'Author', durationMinutes }) as never;
function download(files: Record<string, number>): string {
  for (const [name, minutes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), 'audio');
    probes.header[path.basename(name)] = minutes;
  }
  return root;
}

beforeEach(() => {
  vi.clearAllMocks();
  probes.header = {};
  probes.packets = {};
  probes.packetCalls = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rmab-edition-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('findEditionMismatch', () => {
  it('names both running times and the other ASIN when the recording differs', async () => {
    const folder = download({ 'Book [B0EDITION2].m4b': 1415 });
    const message = await findEditionMismatch(path.join(folder, 'Book [B0EDITION2].m4b'), ASIN, lists(1262), logger);
    expect(message).toContain('runs 23 h 35 min');
    expect(message).toContain('Audible lists 21 h 2 min');
    expect(message).toContain('B0EDITION2');
    expect(isHeldForEdition({ status: 'failed', errorMessage: message })).toBe(true);
  });

  it('adds up the files of a folder, disc folders included', async () => {
    const folder = download({ 'CD1/01.m4b': 300, 'CD2/02.m4b': 310, 'cover.jpg': 0 });
    expect(await findEditionMismatch(folder, ASIN, lists(600), logger)).toBeNull();
    expect(await findEditionMismatch(folder, ASIN, lists(900), logger)).toContain('10 h 10 min');
  });

  it('a book held in two formats fits', async () => {
    expect(await findEditionMismatch(download({ 'a.m4b': 600, 'b.mp3': 602 }), ASIN, lists(600), logger)).toBeNull();
    expect(probes.packetCalls).toBe(0);
  });

  it('an estimated MP3 header is measured by its packets before the book is held', async () => {
    const folder = download({ 'a.mp3': 900 });
    probes.packets = { 'a.mp3': 600 };
    expect(await findEditionMismatch(folder, ASIN, lists(600), logger)).toBeNull();
    probes.packets = { 'a.mp3': 890 };
    expect(await findEditionMismatch(folder, ASIN, lists(600), logger)).toContain('14 h 50 min');
  });

  it.each([
    ['Audible lists no running time', lists(undefined)],
    ['the lookup finds nothing', async () => null],
    ['the lookup fails', async () => { throw new Error('offline'); }],
  ])('imports as before when %s', async (_label, load) => {
    expect(await findEditionMismatch(download({ 'a.m4b': 900 }), ASIN, load as never, logger)).toBeNull();
  });

  it('imports as before when a file cannot be measured, the path is missing or there is no ASIN', async () => {
    const folder = download({ 'a.m4b': 900 });
    expect(await findEditionMismatch(folder, null, lists(600), logger)).toBeNull();
    expect(await findEditionMismatch(path.join(folder, 'gone'), ASIN, lists(600), logger)).toBeNull();
    delete probes.header['a.m4b'];
    expect(await findEditionMismatch(folder, ASIN, lists(600), logger)).toBeNull();
  });
});

describe('findRuntimeWarning (manual import)', () => {
  it('measures the chosen files only, and names both running times', async () => {
    const folder = download({ 'CD1/01.m4b': 300, 'CD1/02.m4b': 310 });
    expect(await findRuntimeWarning(folder, ['CD1/01.m4b', 'CD1/02.m4b'], ASIN, lists(600), logger)).toBeNull();
    const warning = await findRuntimeWarning(folder, ['CD1/01.m4b'], ASIN, lists(600), logger);
    expect(warning).toContain('run 5 h 0 min');
    expect(warning).toContain('Audible lists 10 h 0 min');
    expect(warning).toContain('still being copied');
  });

  it('no names = the whole folder; nothing listed = no warning', async () => {
    const folder = download({ 'a.m4b': 600 });
    expect(await findRuntimeWarning(folder, [], ASIN, lists(900), logger)).toContain('10 h 0 min');
    expect(await findRuntimeWarning(folder, [], ASIN, lists(undefined), logger)).toBeNull();
  });
});

describe('tolerance and names', () => {
  it('allows 5 percent, and at least 5 minutes for short books', () => {
    expect(isWithinTolerance(1262 * 1.049, 1262)).toBe(true);
    expect(isWithinTolerance(1262 * 1.051, 1262)).toBe(false);
    expect(isWithinTolerance(34, 30)).toBe(true);
    expect(isWithinTolerance(36, 30)).toBe(false);
  });

  it('reads only bracketed ASINs other than the requested one', () => {
    expect(otherAsinInNames([`Book [${ASIN.toLowerCase()}].m4b`, 'Foundation B0EDITION2'], ASIN)).toBeNull();
    expect(otherAsinInNames(['Book (b0edition2).m4b'], ASIN)).toBe('B0EDITION2');
  });
});

describe('holdForEdition', () => {
  it('fails the request with the reason and notifies once', async () => {
    prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.request.findUnique.mockResolvedValue({ id: 'req-1', audiobook: { title: 'Book', author: 'Author' }, user: { plexUsername: 'u' } });
    expect(await holdForEdition('req-1', 'dh-1', 'Held before import: x', logger)).toMatchObject({ success: false });
    expect(prismaMock.request.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', errorMessage: 'Held before import: x' }) }));
    expect(jobQueueMock.addNotificationJob).toHaveBeenCalledTimes(1);
    expect(prismaMock.downloadHistory.updateMany.mock.calls.concat(prismaMock.downloadHistory.update.mock.calls)).toEqual([[expect.objectContaining({ where: expect.objectContaining({ id: 'dh-1' }), data: expect.objectContaining({ editionHeld: true }) })]]);
  });

  it('leaves a request cancelled meanwhile alone', async () => {
    prismaMock.request.updateMany.mockResolvedValue({ count: 0 });
    await holdForEdition('req-1', 'dh-1', 'Held before import: x', logger);
    expect(jobQueueMock.addNotificationJob).not.toHaveBeenCalled();
  });
});

describe('isEditionAccepted', () => {
  it('is what Import Anyway stored on the download', async () => {
    prismaMock.downloadHistory.findUnique.mockResolvedValueOnce({ editionAccepted: true }).mockResolvedValueOnce({ editionAccepted: false }).mockResolvedValueOnce(null);
    expect(await isEditionAccepted('dh-1')).toBe(true);
    expect(await isEditionAccepted('dh-1')).toBe(false);
    expect(await isEditionAccepted('dh-gone')).toBe(false);
    expect(await isEditionAccepted(undefined)).toBe(false);
  });
});
