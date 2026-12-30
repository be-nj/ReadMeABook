/**
 * Component: OIDC State Cookie
 * Documentation: documentation/backend/services/auth.md
 *
 * Ties an OIDC sign-in to the browser that started it: the login route sets one cookie per
 * sign-in, and the callback accepts a `state` only together with its cookie. Without it, a
 * callback link made by one person could be opened in another person's browser.
 *
 * SameSite=Lax: the provider sends the browser back with a cross-site top-level GET, which
 * carries Lax cookies but not Strict ones.
 */

import crypto from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { arrivedOverHttps } from './known-browser';

const COOKIE_PREFIX = 'rmab_oidc_';
const COOKIE_PATH = '/api/auth/oidc';
/** As long as OIDCAuthProvider keeps a started sign-in */
const MAX_AGE_SECONDS = 10 * 60;
/** Marks a login request that was already moved to the callback's address */
const MOVED_PARAM = 'moved';

/** One name per sign-in, so sign-ins started in two tabs do not end each other */
function cookieName(state: string): string {
  return COOKIE_PREFIX + crypto.createHash('sha256').update(state).digest('hex').slice(0, 16);
}

export function setOidcStateCookie(response: NextResponse, request: NextRequest, state: string): void {
  response.cookies.set(cookieName(state), state, {
    httpOnly: true,
    sameSite: 'lax',
    path: COOKIE_PATH,
    maxAge: MAX_AGE_SECONDS,
    // By request scheme: browsers drop a Secure cookie set over plain http
    secure: arrivedOverHttps(request),
  });
}

/** True when this browser started the sign-in that `state` belongs to */
export function hasOidcStateCookie(request: NextRequest, state: string): boolean {
  return request.cookies.get(cookieName(state))?.value === state;
}

export function clearOidcStateCookie(response: NextResponse, state: string): void {
  response.cookies.set(cookieName(state), '', { httpOnly: true, sameSite: 'lax', path: COOKIE_PATH, maxAge: 0 });
}

/**
 * The provider always returns to the configured public address. A sign-in opened under another
 * one (e.g. the LAN address) must start there too, or its cookie would be missing in the
 * callback. Returns the address to move to, or null. Moves once at most, so a proxy that
 * rewrites Host cannot cause a loop.
 */
export function oidcLoginAddress(request: NextRequest, baseUrl: string): string | null {
  if (request.nextUrl.searchParams.has(MOVED_PARAM) || !URL.canParse(baseUrl)) return null;
  if (request.headers.get('host') === new URL(baseUrl).host) return null;
  return `${baseUrl}/api/auth/oidc/login?${MOVED_PARAM}=1`;
}
