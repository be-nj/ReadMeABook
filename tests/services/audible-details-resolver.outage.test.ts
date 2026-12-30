/**
 * Component: Audible Details Resolver, services that do not answer
 * Documentation: documentation/integrations/audible.md
 *
 * Runs the resolver with the real AudibleService over a simulated HTTP client and clock.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = 'hang' | 'book' | 'missing' | number;
const web = vi.hoisted(() => ({
  answer: (_store: string): unknown => 'hang',
  calls: [] as string[],
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => ({
    getAudibleRegion: async () => 'us',
    get: async () => null,
    getShelves: async () => [{ libraryId: 'l1', region: 'us' }, { libraryId: 'l2', region: 'uk' }, { libraryId: 'l3', region: 'de' }],
  }),
}));
vi.mock('axios', async (importOriginal) => {
  const real = await importOriginal<typeof import('axios')>();
  const failure = (fields: object) => Object.assign(new Error('request failed'), { isAxiosError: true }, fields);
  const request = async (source: string, config: { timeout?: number; signal?: AbortSignal }, fallbackTimeout: number) => {
    if (config.signal?.aborted) throw failure({ code: 'ERR_CANCELED' });
    web.calls.push(source);
    const answer = web.answer(source) as Answer;
    if (answer === 'hang') {
      return new Promise((_resolve, reject) => {
        setTimeout(() => reject(failure({ code: 'ECONNABORTED' })), config.timeout ?? fallbackTimeout);
        config.signal?.addEventListener('abort', () => reject(failure({ code: 'ERR_CANCELED' })));
      });
    }
    if (typeof answer === 'number') throw failure({ response: { status: answer } });
    if (source.startsWith('audnexus')) {
      if (answer === 'missing') throw failure({ response: { status: 404 } });
      return { data: { title: 'The Glass Tide', seriesPrimary: { name: 'Tides', position: '1' } } };
    }
    return { data: { product: answer === 'book' ? { asin: 'B000000001', title: 'The Glass Tide' } : { asin: 'B000000001' } } };
  };
  const get = (_url: string, config: { timeout?: number; params?: { region?: string } } = {}) =>
    request(`audnexus:${config.params?.region}`, config, 10_000);
  const create = (defaults: { baseURL: string; timeout: number }) => ({
    get: (_url: string, config = {}) => request(new URL(defaults.baseURL).host, config, defaults.timeout),
  });
  return { ...real, default: { ...real.default, get, create }, get, create };
});

const CATALOG = { us: 'api.audible.com', uk: 'api.audible.co.uk', de: 'api.audible.de' };

/** The resolver's answer and the simulated seconds it took */
async function resolve(preferred?: 'us' | 'uk' | 'de') {
  const { resolveAudiobookDetails } = await import('@/lib/services/audible-details-resolver');
  const start = Date.now();
  let done = false;
  const pending = resolveAudiobookDetails('B000000001', preferred).finally(() => { done = true; });
  while (!done && Date.now() - start < 600_000) await vi.advanceTimersByTimeAsync(250);
  return { result: await pending, seconds: (Date.now() - start) / 1000 };
}

describe('resolveAudiobookDetails when services do not answer', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    web.calls = [];
  });
  afterEach(() => vi.useRealTimers());

  it('gives up after about 20 seconds and asks no second store when nothing answers', async () => {
    web.answer = () => 'hang';

    const { result, seconds } = await resolve();

    expect(result).toBeNull();
    expect(seconds).toBeLessThanOrEqual(21);
    expect(web.calls).toContain(CATALOG.us);
    expect(web.calls).not.toContain(CATALOG.uk);
    expect(web.calls).not.toContain(CATALOG.de);

    // Nothing keeps asking in the background
    const calls = web.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(web.calls.length).toBe(calls);
  });

  it('still finds the book in the catalog when only Audnexus hangs', async () => {
    web.answer = (source) => (source.startsWith('audnexus') ? 'hang' : 'book');

    const { result, seconds } = await resolve();

    expect(result?.audiobook.title).toBe('The Glass Tide');
    expect(seconds).toBeLessThanOrEqual(10);
  });

  it('asks a hanging Audnexus once, then only the catalogs of the other stores', async () => {
    web.answer = (source) => (source.startsWith('audnexus') ? 'hang' : source === CATALOG.de ? 'book' : 'missing');

    const { result, seconds } = await resolve();

    expect(result?.region).toBe('de');
    expect(web.calls.some((call) => call === 'audnexus:uk' || call === 'audnexus:de')).toBe(false);
    expect(seconds).toBeLessThanOrEqual(10);
  });

  it('asks the next store when a store answers "not found"', async () => {
    web.answer = (source) => (source === 'audnexus:de' ? 'book' : 'missing');

    const { result, seconds } = await resolve('uk');

    expect(result?.region).toBe('de');
    expect(web.calls).toEqual(['audnexus:uk', CATALOG.uk, 'audnexus:us', CATALOG.us, 'audnexus:de']);
    expect(seconds).toBeLessThan(1);
  });

  it('asks no further store when a store refuses for too many requests', async () => {
    web.answer = (source) => (source === CATALOG.us ? 429 : 'missing');

    expect((await resolve()).result).toBeNull();
    expect(web.calls).not.toContain(CATALOG.uk);
  });
});
