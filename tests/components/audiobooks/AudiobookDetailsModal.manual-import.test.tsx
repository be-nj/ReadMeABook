/**
 * Component: Audiobook Details Modal Tests, Manual Import from a request card (#278)
 * Documentation: documentation/features/manual-import.md
 */

// @vitest-environment jsdom

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const useAuthMock = vi.hoisted(() => vi.fn());

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => useAuthMock() }));
vi.mock('@/contexts/PreferencesContext', () => ({
  usePreferences: () => ({ squareCovers: false, setSquareCovers: vi.fn(), cardSize: 5, setCardSize: vi.fn() }),
}));
vi.mock('@/lib/hooks/useAudiobooks', () => ({
  useAudiobookDetails: () => ({
    audiobook: { asin: 'ASIN123', title: 'Detail Book', author: 'Detail Author', description: '', genres: [] },
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/lib/hooks/useRequests', () => ({
  useCreateRequest: () => ({ createRequest: vi.fn(), isLoading: false }),
  useEbookStatus: () => ({ ebookStatus: { ebookSourcesEnabled: false, hasActiveEbookRequest: false }, revalidate: vi.fn() }),
  useDownloadStatus: () => ({ downloadAvailable: false, requestId: null }),
  useFetchEbookByAsin: () => ({ fetchEbook: vi.fn(), isLoading: false }),
}));
vi.mock('@/components/requests/InteractiveTorrentSearchModal', () => ({ InteractiveTorrentSearchModal: () => null }));
vi.mock('@/components/audiobooks/ManualImportBrowser', () => ({
  ManualImportBrowser: ({ requestType, requestId, audiobook, shelfChoice }: { requestType?: string; requestId?: string; audiobook: { region?: string }; shelfChoice?: unknown }) => (
    <div data-testid="manual-import" data-request-type={requestType ?? ''} data-request-id={requestId ?? ''} data-region={audiobook.region ?? ''} data-shelf={JSON.stringify(shelfChoice ?? null)} />
  ),
}));
const fetchWithAuthMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/utils/api', async (importOriginal) => ({ ...(await importOriginal<object>()), fetchWithAuth: fetchWithAuthMock }));
vi.mock('next/image', () => ({ __esModule: true, default: () => null }));

async function openManualImport(props: Record<string, unknown>, pickShelf?: string) {
  const { AudiobookDetailsModal } = await import('@/components/audiobooks/AudiobookDetailsModal');
  render(<AudiobookDetailsModal asin="ASIN123" isOpen onClose={vi.fn()} isAvailable={false} {...props} />);
  await act(async () => {});
  if (pickShelf) fireEvent.change(screen.getByLabelText('File into library'), { target: { value: pickShelf } });
  fireEvent.click(screen.getByTitle('Manual Import'));
  return screen.getByTestId('manual-import');
}

describe('AudiobookDetailsModal Manual Import', () => {
  beforeEach(() => {
    useAuthMock.mockReturnValue({ user: { id: 'admin-1', username: 'admin', role: 'admin' } });
    fetchWithAuthMock.mockResolvedValue({ ok: false, json: async () => ({}) });
  });

  it('an ebook request card opens an ebook import for that request', async () => {
    const browser = await openManualImport({ requestStatus: 'failed', requestId: 'req-eb', requestType: 'ebook' });
    expect(browser).toHaveAttribute('data-request-type', 'ebook');
    expect(browser).toHaveAttribute('data-request-id', 'req-eb');
  });

  it('an audiobook request card opens the audiobook import, as before (no request id)', async () => {
    const browser = await openManualImport({ requestStatus: 'failed', requestId: 'req-ab', requestType: 'audiobook' });
    expect(browser).toHaveAttribute('data-request-type', 'audiobook');
    expect(browser).toHaveAttribute('data-request-id', '');
  });

  it('hands the store of the search result and the chosen shelf to the import', async () => {
    fetchWithAuthMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        shelves: [{ libraryId: 'en-lib', label: 'English', audience: 'adult' }, { libraryId: 'de-lib', label: 'German', audience: 'adult' }],
        resolved: { libraryId: 'de-lib' }, reason: null, language: 'en', audience: 'adult',
      }),
    });
    const browser = await openManualImport({ region: 'us' }, 'en-lib');
    expect(browser).toHaveAttribute('data-region', 'us');
    expect(browser).toHaveAttribute('data-shelf', JSON.stringify({ shelfLibraryId: 'en-lib' }));
  });

  it('a book opened without a request imports an audiobook', async () => {
    const browser = await openManualImport({});
    expect(browser).toHaveAttribute('data-request-type', 'audiobook');
    expect(browser).toHaveAttribute('data-request-id', '');
  });
});
