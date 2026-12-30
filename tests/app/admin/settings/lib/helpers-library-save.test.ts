/**
 * Component: Admin Settings Helpers, saving the Library tab's libraries
 * Documentation: documentation/settings-pages.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchWithAuthMock = vi.hoisted(() => vi.fn());
const mutateMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/utils/api', () => ({ fetchWithAuth: fetchWithAuthMock }));
vi.mock('swr', () => ({ default: vi.fn(), mutate: mutateMock }));

const { saveTabSettings } = await import('@/app/admin/settings/lib/helpers');

const settings = { backendMode: 'audiobookshelf', audibleRegion: 'us', audibleLanguageFilter: false, audiobookshelf: { shelves: [] } };
const save = () => saveTabSettings('library', settings as never, [], []);

describe('saveTabSettings: libraries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refreshes the library selects of the other pages, after a successful save only', async () => {
    fetchWithAuthMock.mockImplementation(async (url: string) => ({ ok: !url.endsWith('/audiobookshelf'), json: async () => ({}) }));
    await expect(save()).rejects.toThrow();
    expect(mutateMock).not.toHaveBeenCalled();
    fetchWithAuthMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    await save();
    expect(mutateMock).toHaveBeenCalledWith('/api/shelves');
  });

  it('passes on the warnings of a successful save', async () => {
    fetchWithAuthMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, warnings: ['Same folder twice.'] }) });
    expect(await save()).toEqual({ warnings: ['Same folder twice.'] });
    fetchWithAuthMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    expect(await save()).toEqual({});
  });
});
