/**
 * Component: Audible Search Failure Tests (a store that does not answer)
 * Documentation: documentation/integrations/audible.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => http, get: vi.fn() } }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getAudibleRegion: async () => 'us', get: async () => null }) }));

const { AudibleService } = await import('@/lib/integrations/audible.service');

describe('AudibleService.search', () => {
  let service: InstanceType<typeof AudibleService>;
  beforeEach(() => {
    vi.clearAllMocks();
    service = new AudibleService('uk');
    vi.spyOn(service as unknown as { delay: () => Promise<void> }, 'delay').mockResolvedValue(undefined);
    http.get.mockRejectedValue(new Error('timeout'));
  });

  it('quick: two short tries, then an empty result marked as failed', async () => {
    expect(await service.search('book', 1, { quick: true })).toMatchObject({ results: [], hasMore: false, failed: true });
    expect(http.get).toHaveBeenCalledTimes(2);
    expect(http.get.mock.calls[0][1]).toMatchObject({ timeout: 4000 });
  });

  it('a single store keeps its six tries and the usual timeout', async () => {
    expect(await service.search('book')).toMatchObject({ results: [], failed: true });
    expect(http.get).toHaveBeenCalledTimes(6);
    expect(http.get.mock.calls[0][1]).not.toHaveProperty('timeout');
  });

  it('an answer without books is no failure', async () => {
    http.get.mockResolvedValue({ data: { products: [], total_results: 0 } });
    expect(await service.search('book', 1, { quick: true })).not.toHaveProperty('failed');
  });
});
