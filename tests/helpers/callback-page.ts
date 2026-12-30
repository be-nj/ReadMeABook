/**
 * Component: Sign-in Callback Page Test Helper
 * Documentation: documentation/backend/services/auth.md
 */

import vm from 'vm';

/** Runs the page's inline script as a browser would and returns where it navigates to. */
export function runCallbackPage(html: string): { href: string | null; injected: boolean } {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const sandbox = {
    injected: false,
    window: { location: { href: null as string | null } },
    setTimeout: (callback: () => void) => callback(),
  };
  vm.runInNewContext(script, sandbox);
  return { href: sandbox.window.location.href, injected: sandbox.injected };
}

/** The user name the login page would read from the callback's URL hash. */
export function usernameFromHash(href: string | null): string | undefined {
  const encoded = /authData=([^&]+)/.exec(href ?? '')?.[1];
  return encoded ? JSON.parse(decodeURIComponent(encoded)).user.username : undefined;
}
