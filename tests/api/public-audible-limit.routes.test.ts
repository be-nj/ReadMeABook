/**
 * Component: Public Audible Routes, Limits Without a Login
 * Documentation: documentation/integrations/audible.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetBuckets, RATE_LIMITS } from '@/lib/utils/rateLimit';

const m = vi.hoisted(() => ({ user: vi.fn(), asked: [] as Array<string | undefined> }));

vi.mock('@/lib/middleware/auth', () => ({ getOptionalAuthUser: m.user }));
vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({
    getShelves: async () => [{ libraryId: 'lib', regions: ['us', 'uk', 'au', 'ca'], isPrimary: true }],
  }),
}));
vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: (region?: string) => ({
    getRegion: () => region ?? 'us',
    getAudiobookDetails: async () => { m.asked.push(region); return null; },
    search: async (query: string) => {
      m.asked.push(region);
      return { query, results: [], totalResults: 0, page: 1, hasMore: false };
    },
  }),
}));
vi.mock('@/lib/utils/deduplicate-audiobooks', () => ({ deduplicateAndCollectGroups: (books: unknown[]) => ({ books, groups: [] }) }));
vi.mock('@/lib/services/works-heal', () => ({ detachVetoedAsins: async () => {} }));
vi.mock('@/lib/services/works.service', () => ({ persistDedupGroups: async () => {}, collapseByExistingWorks: async (books: unknown[]) => books }));
vi.mock('@/lib/utils/audiobook-matcher', () => ({ enrichAudiobooksWithMatches: async (books: unknown[]) => books }));
vi.mock('@/lib/utils/ignored-audiobooks', () => ({ annotateWithIgnoreStatus: async (books: unknown[]) => books }));

const PER_ADDRESS = RATE_LIMITS['audible-public-address'].limit;
const ALL = RATE_LIMITS['audible-public-total'].limit;

const details = async (address: string, query = '') => {
  const { GET } = await import('@/app/api/audiobooks/[asin]/route');
  const request = new NextRequest(`http://app/api/audiobooks/B000000001${query}`, { headers: { 'x-forwarded-for': address } });
  return GET(request, { params: Promise.resolve({ asin: 'B000000001' }) });
};
const search = async (address: string) => {
  const { GET } = await import('@/app/api/audiobooks/search/route');
  return GET(new NextRequest('http://app/api/audiobooks/search?q=tides', { headers: { 'x-forwarded-for': address } }));
};

describe('public Audible routes', () => {
  beforeEach(() => {
    _resetBuckets();
    m.asked.length = 0;
    m.user.mockResolvedValue(null);
  });

  it('asks at most two stores without a login', async () => {
    await details('198.51.100.1', '?region=uk');
    expect(m.asked).toEqual(['uk', undefined]);

    m.asked.length = 0;
    const payload = await (await search('198.51.100.1')).json();
    expect(m.asked).toEqual(['us', 'uk']);
    expect(payload.regions).toEqual(['us', 'uk']);
  });

  it('counts search and details of one address together and answers 429 without asking Audible', async () => {
    for (let i = 0; i < PER_ADDRESS; i += 1) {
      expect((await (i % 2 ? search : details)('198.51.100.1')).status).not.toBe(429);
    }
    m.asked.length = 0;

    for (const call of [search, details]) {
      const refused = await call('198.51.100.1');
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await refused.json()).message).toMatch(/sign in/i);
    }
    expect(m.asked).toEqual([]);
    expect((await search('198.51.100.2')).status).toBe(200);
  });

  it('gives a made-up address in front of the real one no extra budget', async () => {
    for (let i = 0; i < PER_ADDRESS; i += 1) await search(`203.0.113.${i % 250}, 198.51.100.1`);
    expect((await search('203.0.113.251, 198.51.100.1')).status).toBe(429);
  });

  it('caps all visitors together when every call claims another address', async () => {
    for (let i = 0; i < ALL; i += 1) await search(`198.51.${i >> 8}.${i & 255}`);
    expect((await search('198.51.99.1')).status).toBe(429);
  });

  it('neither limits nor narrows a signed-in user', async () => {
    m.user.mockResolvedValue({ id: 'user-1' });
    for (let i = 0; i <= ALL; i += 1) expect((await search('198.51.100.1')).status).toBe(200);

    m.asked.length = 0;
    await search('198.51.100.1');
    expect(m.asked).toEqual(['us', 'uk', 'au', 'ca']);
    m.asked.length = 0;
    await details('198.51.100.1');
    expect(m.asked).toEqual([undefined, 'uk', 'au', 'ca']);
  });
});
