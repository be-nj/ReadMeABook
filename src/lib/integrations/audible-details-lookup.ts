/**
 * Component: Audible Details Lookup Budget
 * Documentation: documentation/integrations/audible.md
 *
 * One details lookup may ask Audnexus and the catalog of several stores, each with its own
 * retries. This gives the whole lookup one time limit and remembers which side did not answer.
 * The state travels in an AsyncLocalStorage, so `getAudiobookDetails` keeps its signature; a
 * call outside a lookup behaves as before.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { isTransient, type FetchError } from './audible-series-fill';

/** Time for a whole lookup, all stores together (a series fill at the end may add 5 s) */
export const DETAILS_LOOKUP_LIMIT_MS = 20_000;
/** Audnexus gets only part of it, so the catalog is still asked when Audnexus hangs */
const AUDNEXUS_LIMIT_MS = 8_000;

interface DetailsLookup {
  endsAt: number;
  /** Audnexus did not answer: it serves every store, so it is not asked again */
  audnexusDown: boolean;
  /** A store's catalog did not answer (network, timeout, 429, blocked, 5xx) */
  storeDown: boolean;
}

const lookups = new AsyncLocalStorage<DetailsLookup>();

/** Run one lookup over any number of stores within DETAILS_LOOKUP_LIMIT_MS */
export function runDetailsLookup<T>(run: (lookup: Readonly<DetailsLookup>) => Promise<T>): Promise<T> {
  const lookup = { endsAt: Date.now() + DETAILS_LOOKUP_LIMIT_MS, audnexusDown: false, storeDown: false };
  return lookups.run(lookup, () => run(lookup));
}

/** Run a fetch with its retries in the time the lookup has left; at the end the signal stops both */
async function withinLookup<T>(
  lookup: DetailsLookup,
  limitMs: number,
  fetch: (signal?: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('No answer within the time for a details lookup'), { code: 'ETIMEDOUT' }));
      controller.abort();
    }, Math.max(0, Math.min(limitMs, lookup.endsAt - Date.now())));
  });
  try {
    return await Promise.race([fetch(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Audnexus answers 500 for a book that is not out yet; that is an answer, not an outage */
function isUnreleased(error: FetchError): boolean {
  const message = (error.response as { data?: { message?: unknown } } | undefined)?.data?.message;
  return typeof message === 'string' && message.includes('Release date is in the future');
}

/** An Audnexus request of a details lookup */
export async function audnexusFetch<T>(fetch: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  const lookup = lookups.getStore();
  if (!lookup) return fetch();
  if (lookup.audnexusDown) throw new Error('Audnexus did not answer earlier in this lookup');
  try {
    return await withinLookup(lookup, AUDNEXUS_LIMIT_MS, fetch);
  } catch (error) {
    const failure = (error ?? {}) as FetchError;
    if (isTransient(failure) && !isUnreleased(failure)) lookup.audnexusDown = true;
    throw error;
  }
}

/** A catalog request that decides whether a store knows the book */
export async function catalogFetch<T>(fetch: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  const lookup = lookups.getStore();
  if (!lookup) return fetch();
  try {
    return await withinLookup(lookup, DETAILS_LOOKUP_LIMIT_MS, fetch);
  } catch (error) {
    if (isTransient((error ?? {}) as FetchError)) lookup.storeDown = true;
    throw error;
  }
}
