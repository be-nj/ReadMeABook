/**
 * Component: OIDC Auth API Route Tests
 * Documentation: documentation/testing.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { runCallbackPage, usernameFromHash } from '../helpers/callback-page';

const authProviderMock = vi.hoisted(() => ({
  initiateLogin: vi.fn(),
  handleCallback: vi.fn(),
}));
const getBaseUrlMock = vi.hoisted(() => vi.fn(() => 'http://app'));

vi.mock('@/lib/services/auth', () => ({
  getAuthProvider: async () => authProviderMock,
}));

vi.mock('@/lib/utils/url', () => ({
  getBaseUrl: getBaseUrlMock,
}));

const makeRequest = (url: string, headers: Record<string, string> = {}) =>
  new NextRequest(url, { headers: { host: new URL(url).host, ...headers } });

const CALLBACK_URL = 'http://app/api/auth/oidc/callback?code=abc&state=def';

/** Start a sign-in and return the browser's Cookie header for the callback */
async function startSignIn(state = 'def'): Promise<string> {
  authProviderMock.initiateLogin.mockResolvedValue({ redirectUrl: 'http://oidc/login', state });
  const { GET } = await import('@/app/api/auth/oidc/login/route');
  const response = await GET(makeRequest('http://app/api/auth/oidc/login'));
  return response.cookies.getAll().map(({ name, value }) => `${name}=${value}`).join('; ');
}

const signedInAs = (username: string) => ({
  success: true,
  tokens: { accessToken: 'access', refreshToken: 'refresh' },
  user: { id: 'u1', username, email: 'a@b.com', avatarUrl: null },
  isFirstLogin: false,
});

describe('OIDC auth routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirects to provider on login', async () => {
    authProviderMock.initiateLogin.mockResolvedValue({ redirectUrl: 'http://oidc/login', state: 'def' });
    const { GET } = await import('@/app/api/auth/oidc/login/route');

    const response = await GET(makeRequest('http://app/api/auth/oidc/login'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://oidc/login');
  });

  it('returns error when OIDC login URL is missing', async () => {
    authProviderMock.initiateLogin.mockResolvedValue({});
    const { GET } = await import('@/app/api/auth/oidc/login/route');

    const response = await GET(makeRequest('http://app/api/auth/oidc/login'));
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload.error).toMatch(/Failed to generate authorization URL/);
  });

  it('redirects to login when OIDC login initiation fails', async () => {
    authProviderMock.initiateLogin.mockRejectedValue(new Error('boom'));
    const { GET } = await import('@/app/api/auth/oidc/login/route');

    const response = await GET(makeRequest('http://app/api/auth/oidc/login'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login?error=');
  });

  it('redirects to login on missing code/state', async () => {
    const { GET } = await import('@/app/api/auth/oidc/callback/route');

    const response = await GET(makeRequest('http://app/api/auth/oidc/callback'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login?error=');
  });

  it('redirects with pending approval when required', async () => {
    authProviderMock.handleCallback.mockResolvedValue({ success: false, requiresApproval: true });
    const { GET } = await import('@/app/api/auth/oidc/callback/route');

    const response = await GET(makeRequest(CALLBACK_URL, { cookie: await startSignIn() }));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://app/login?pending=approval');
  });

  it('returns HTML response for successful callback', async () => {
    authProviderMock.handleCallback.mockResolvedValue({
      success: true,
      tokens: { accessToken: 'access', refreshToken: 'refresh' },
      user: { id: 'u1', username: 'user', email: 'a@b.com', avatarUrl: null, isAdmin: false },
      isFirstLogin: false,
    });

    const { GET } = await import('@/app/api/auth/oidc/callback/route');
    const response = await GET(makeRequest(CALLBACK_URL, { cookie: await startSignIn() }));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it.each(["O'Brien", "'-(injected=true)-'", '</script><script>injected=true</script>', 'line\u2028break "q" \\'])(
    'passes the user name %j to the login page as plain data',
    async (username) => {
      authProviderMock.handleCallback.mockResolvedValue(signedInAs(username));
      const { GET } = await import('@/app/api/auth/oidc/callback/route');

      const response = await GET(makeRequest(CALLBACK_URL, { cookie: await startSignIn() }));
      const page = runCallbackPage(await response.text());

      expect(page.injected).toBe(false);
      expect(page.href).toMatch(/^http:\/\/app\/login\?auth=success#authData=/);
      expect(usernameFromHash(page.href)).toBe(username);
    }
  );

  it.each([
    ['no cookie', async () => ''],
    ['the cookie of another sign-in', () => startSignIn('other')],
  ])('refuses a callback link opened in a browser with %s, without using it up', async (_name, cookie) => {
    authProviderMock.handleCallback.mockResolvedValue(signedInAs('mallory'));
    const { GET } = await import('@/app/api/auth/oidc/callback/route');

    const response = await GET(makeRequest(CALLBACK_URL, { cookie: await cookie() }));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('http://app/login?error=');
    expect(authProviderMock.handleCallback).not.toHaveBeenCalled();
  });

  it('keeps two sign-ins started in the same browser apart', async () => {
    authProviderMock.handleCallback.mockResolvedValue(signedInAs('alice'));
    const cookie = [await startSignIn('def'), await startSignIn('second')].join('; ');
    const { GET } = await import('@/app/api/auth/oidc/callback/route');

    expect((await GET(makeRequest(CALLBACK_URL, { cookie }))).status).toBe(200);
    expect((await GET(makeRequest(CALLBACK_URL.replace('def', 'second'), { cookie }))).status).toBe(200);
  });

  it.each([
    ['plain http', {}, false],
    ['https behind a proxy', { 'x-forwarded-proto': 'https' }, true],
  ])('sets a short-lived HttpOnly Lax state cookie over %s', async (_name, headers, secure) => {
    authProviderMock.initiateLogin.mockResolvedValue({ redirectUrl: 'http://oidc/login', state: 'def' });
    const { GET } = await import('@/app/api/auth/oidc/login/route');

    const response = await GET(makeRequest('http://app/api/auth/oidc/login', headers as Record<string, string>));

    const [cookie] = response.cookies.getAll();
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/api/auth/oidc', maxAge: 600 });
    expect(Boolean(cookie.secure)).toBe(secure);
  });

  it('moves a sign-in opened under another address to the callback address first, once', async () => {
    authProviderMock.initiateLogin.mockResolvedValue({ redirectUrl: 'http://oidc/login', state: 'def' });
    const { GET } = await import('@/app/api/auth/oidc/login/route');

    const first = await GET(makeRequest('http://192.0.2.7:3030/api/auth/oidc/login'));
    const location = first.headers.get('location')!;
    expect(location).toMatch(/^http:\/\/app\/api\/auth\/oidc\/login\?/);
    expect(authProviderMock.initiateLogin).not.toHaveBeenCalled();

    // A proxy that rewrites Host must not cause a loop
    const second = await GET(makeRequest(location, { host: 'internal:3030' }));
    expect(second.headers.get('location')).toBe('http://oidc/login');
  });
});
