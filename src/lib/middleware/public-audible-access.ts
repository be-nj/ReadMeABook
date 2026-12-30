/**
 * Component: Public Audible Access
 * Documentation: documentation/integrations/audible.md
 *
 * Audiobook search and details answer without a login. Each such call makes the server ask
 * Audible, so callers without a login share a small budget and get fewer stores. Signed-in
 * users and API tokens with access to the route are not limited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getOptionalAuthUser } from '@/lib/middleware/auth';
import { clientAddressKey } from '@/lib/utils/client-address';
import { reserve } from '@/lib/utils/rateLimit';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('PublicAudibleAccess');

/** Stores asked for a caller without a login */
export const PUBLIC_STORE_LIMIT = 2;

export type PublicAudibleAccess = { userId?: string; refusal?: undefined } | { refusal: NextResponse };

/**
 * The signed-in caller, or a counted anonymous one, or a 429. The second bucket covers all
 * anonymous callers: on a directly published port a client can put any address in the header.
 */
export async function publicAudibleAccess(request: NextRequest): Promise<PublicAudibleAccess> {
  const user = await getOptionalAuthUser(request);
  if (user) return { userId: user.id };

  const result = reserve([
    { namespace: 'audible-public-address', key: clientAddressKey(request.headers) },
    { namespace: 'audible-public-total', key: 'all' },
  ]);
  if (result.ok) return {};

  const { firstRefusal, namespace, key, retryAfterSeconds } = result.refusal;
  if (firstRefusal) logger.warn('Audible lookups without a login paused', { limit: namespace, key });
  return {
    refusal: NextResponse.json(
      { error: 'TooManyRequests', message: 'Too many lookups without signing in. Sign in or try again later.' },
      { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
    ),
  };
}
