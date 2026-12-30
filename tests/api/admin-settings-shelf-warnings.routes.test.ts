/**
 * Component: Library Settings Warnings Tests
 * Documentation: documentation/features/multi-library-prd.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const save = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: (_req: unknown, handler: (r: unknown) => unknown) => handler({ user: { id: 'admin-1', role: 'admin' } }),
  requireAdmin: (_req: unknown, handler: () => unknown) => handler(),
}));
vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({ setManyAtomic: save, get: async (key: string) => stored.values[key] ?? null }),
}));

const { PUT } = await import('@/app/api/admin/settings/audiobookshelf/route');

const de = { libraryId: 'de-lib', name: 'Hörbücher', audience: 'adult', regions: ['de'], mediaPath: '/m/de', isPrimary: true };
const kids = { libraryId: 'kids-lib', name: 'Kinder', audience: 'kids', regions: ['de'], mediaPath: '/m/kids' };
async function put(shelves: object[]) {
  const response = await PUT({ json: async () => ({ serverUrl: 'http://abs', apiToken: 'token', shelves }) } as never);
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  stored.values = {};
});

describe('saving libraries', () => {
  it('refuses one folder for two audiences, naming both libraries', async () => {
    const { status, body } = await put([de, { ...kids, mediaPath: '/m/de/' }]);
    expect(status).toBe(400);
    expect(body.error).toMatch(/"Hörbücher" and "Kinder" are for different audiences/);
    expect(save).not.toHaveBeenCalled();
  });

  it('saves a plain setup without warnings', async () => {
    expect((await put([de, kids])).body).not.toHaveProperty('warnings');
  });

  it('names the open requests of a library that turned into a kids library', async () => {
    stored.values['audiobookshelf.shelves'] = JSON.stringify([de, { ...kids, audience: 'adult' }]);
    prismaMock.request.findMany.mockResolvedValue([{ audiobook: { title: 'Ein Krimi', shelfLibraryId: 'kids-lib' } }]);
    const { status, body } = await put([de, kids]);
    expect(status).toBe(200);
    expect(body.warnings).toEqual([expect.stringMatching(/"Kinder", which is now a kids library: "Ein Krimi"/)]);
  });

  it('saves although the open requests cannot be read', async () => {
    stored.values['audiobookshelf.shelves'] = JSON.stringify([de, { ...kids, audience: 'adult' }]);
    prismaMock.request.findMany.mockRejectedValue(new Error('db down'));
    expect((await put([de, kids])).status).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
