/**
 * Component: Response Security Headers Tests
 * Documentation: documentation/deployment/unified.md
 */

import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config';

describe('security headers', () => {
  it('sends them on every route, without a script policy', async () => {
    const rules = await nextConfig.headers?.();

    expect(rules).toEqual([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ]);
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
