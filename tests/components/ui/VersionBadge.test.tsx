/**
 * Component: Version Badge Tests
 * Documentation: documentation/frontend/components.md
 */

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { VersionBadge } from '@/components/ui/VersionBadge';

const originalVersion = process.env.NEXT_PUBLIC_APP_VERSION;
const originalCommit = process.env.NEXT_PUBLIC_GIT_COMMIT;

describe('VersionBadge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalVersion === undefined) {
      delete process.env.NEXT_PUBLIC_APP_VERSION;
    } else {
      process.env.NEXT_PUBLIC_APP_VERSION = originalVersion;
    }
    if (originalCommit === undefined) {
      delete process.env.NEXT_PUBLIC_GIT_COMMIT;
    } else {
      process.env.NEXT_PUBLIC_GIT_COMMIT = originalCommit;
    }
  });

  it('renders semantic version from build-time env var', async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = '1.0.0';
    process.env.NEXT_PUBLIC_GIT_COMMIT = 'abcdef1234';
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ version: '1.0.0' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<VersionBadge />);

    expect(await screen.findByText('v1.0.0')).toBeInTheDocument();
    // Should not call /api/version since build-time version is available
    expect(fetchMock).not.toHaveBeenCalledWith('/api/version');
  });

  it('falls back to API when build-time version is unavailable', async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = 'unknown';
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ version: 'v1.2.3', commit: 'abc1234' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<VersionBadge />);

    expect(await screen.findByText('v1.2.3')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/version');
  });

  it('shows dev version when API fetch fails', async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = 'unknown';
    const fetchMock = vi.fn().mockRejectedValue(new Error('down'));
    const errorMock = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', fetchMock);

    render(<VersionBadge />);

    await waitFor(() => {
      expect(screen.getByText('vDEV')).toBeInTheDocument();
    });
    expect(errorMock).toHaveBeenCalledWith('Failed to fetch version:', expect.any(Error));
  });

  describe('a build of the fork (-multilib)', () => {
    const renderFork = async (upstream: string, commit = 'abcdef1234', version = '1.4.0') => {
      process.env.NEXT_PUBLIC_APP_VERSION = `${version}-multilib`;
      process.env.NEXT_PUBLIC_GIT_COMMIT = commit;
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ version: upstream }) }));
      render(<VersionBadge />);
      return screen.findByRole('link');
    };

    it('links to the fork\'s own history up to this build: upstream has no such release', async () => {
      expect(await renderFork('1.4.0')).toHaveAttribute('href', 'https://github.com/be-nj/ReadMeABook/commits/abcdef1');
    });

    it('without a commit links to the upstream release it is based on', async () => {
      expect(await renderFork('1.4.0', 'unknown')).toHaveAttribute('href', 'https://github.com/kikootwo/ReadMeABook/releases/tag/v1.4.0');
    });

    it('is not older than the upstream patch release it is based on', async () => {
      const link = await renderFork('1.4.1', 'abcdef1234', '1.4.1');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(link).not.toHaveAttribute('data-update-available');
    });

    it('notices an upstream patch release', async () => {
      const link = await renderFork('1.4.1');
      await waitFor(() => expect(link).toHaveAttribute('data-update-available', 'true'));
      expect(link).toHaveAttribute('href', 'https://github.com/kikootwo/ReadMeABook/releases/tag/v1.4.1');
    });
  });
});
