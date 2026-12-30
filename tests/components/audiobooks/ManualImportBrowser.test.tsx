/**
 * Component: Manual Import Browser Tests (request type flows to the browse and import APIs, #278)
 * Documentation: documentation/features/manual-import.md
 */

// @vitest-environment jsdom

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchWithAuthMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/utils/api', () => ({ fetchWithAuth: fetchWithAuthMock }));
const shelves = vi.hoisted(() => ({ list: [] as object[] }));
vi.mock('@/lib/hooks/useAudiobooks', () => ({ useShelves: () => ({ shelves: shelves.list }) }));
vi.mock('next/image', () => ({ __esModule: true, default: () => null }));

const book = { asin: 'B0E2E27801', title: 'Book', author: 'Author' };
const json = (body: unknown, ok = true) => ({ ok, json: async () => body });

function answer(url: string) {
  if (url === '/api/admin/filesystem/browse') return json({ roots: [{ name: 'Downloads', path: '/downloads', icon: 'download' }] });
  if (url.startsWith('/api/admin/filesystem/browse?')) {
    return json({
      path: '/downloads',
      entries: [],
      ...(url.includes('type=ebook')
        ? { ebookFiles: [{ name: 'Book.epub', size: 2048 }] }
        : { audioFiles: [{ name: 'Book.mp3', size: 4096 }] }),
    });
  }
  if (url === '/api/admin/manual-import') return json({ success: true, requestId: 'r' });
  return json({ error: 'unexpected' }, false);
}

async function openAndImport(props: Record<string, unknown>) {
  const { ManualImportBrowser } = await import('@/components/audiobooks/ManualImportBrowser');
  const onSuccess = vi.fn();
  render(<ManualImportBrowser isOpen onClose={vi.fn()} onSuccess={onSuccess} audiobook={book} {...props} />);
  await act(async () => {});
  fireEvent.click(screen.getByText('Downloads'));
  await act(async () => {});
  return { onSuccess };
}

const browseUrl = () => fetchWithAuthMock.mock.calls.map((c) => c[0] as string).find((u) => u.includes('?path='));
const importBody = () => {
  const call = fetchWithAuthMock.mock.calls.find((c) => c[0] === '/api/admin/manual-import');
  return call ? JSON.parse(call[1].body) : undefined;
};

describe('ManualImportBrowser', () => {
  beforeEach(() => {
    fetchWithAuthMock.mockReset();
    fetchWithAuthMock.mockImplementation(async (url: string) => answer(url));
  });

  it('an ebook import lists ebook files and imports for the ebook request', async () => {
    const { onSuccess } = await openAndImport({ requestType: 'ebook', requestId: 'req-eb' });

    expect(browseUrl()).toBe('/api/admin/filesystem/browse?path=%2Fdownloads&type=ebook');
    expect(screen.getByText('Book.epub')).toBeInTheDocument();
    expect(screen.queryByText('Book.mp3')).toBeNull();
    expect(screen.getByText(/ebook file in this folder/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});

    expect(importBody()).toEqual({
      asin: book.asin, folderPath: '/downloads', selectedFiles: ['Book.epub'], cleanupSource: false,
      requestId: 'req-eb', requestType: 'ebook',
    });
    expect(onSuccess).toHaveBeenCalled();
  });

  it('an audiobook import is unchanged: audio listing, no type or request id sent', async () => {
    await openAndImport({});

    expect(browseUrl()).toBe('/api/admin/filesystem/browse?path=%2Fdownloads');
    expect(screen.getByText('Book.mp3')).toBeInTheDocument();
    expect(screen.getByText(/audio file in this folder/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});

    expect(importBody()).toEqual({ asin: book.asin, folderPath: '/downloads', selectedFiles: ['Book.mp3'], cleanupSource: false });
  });

  it('a running time that differs is a warning: Import Anyway sends the confirmation', async () => {
    const { onSuccess } = await openAndImport({});
    fetchWithAuthMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/admin/manual-import' && !JSON.parse(String(init?.body)).acceptRuntime
        ? json({ error: 'These files run 3 h 43 min, Audible lists 21 h 2 min', code: 'RuntimeMismatch' }, false)
        : answer(url));
    fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});
    expect(screen.getByText(/These files run 3 h 43 min/)).toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Import Anyway' }));
    await act(async () => {});
    expect(JSON.parse(fetchWithAuthMock.mock.calls.at(-1)![1].body)).toMatchObject({ acceptRuntime: true });
    expect(onSuccess).toHaveBeenCalled();
  });

  it('another refusal offers no Import Anyway', async () => {
    await openAndImport({});
    fetchWithAuthMock.mockImplementation(async (url: string) =>
      url === '/api/admin/manual-import' ? json({ error: 'Choose a library', code: 'ShelfRequired' }, false) : answer(url));
    fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});
    expect(screen.getByText('Choose a library')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import Anyway' })).toBeNull();
  });

  it('a folder that changed since it was listed is shown again instead of imported', async () => {
    await openAndImport({});
    fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
    fetchWithAuthMock.mockImplementation(async (url: string) => url.startsWith('/api/admin/filesystem/browse?')
      ? json({ path: '/downloads', entries: [], audioFiles: [{ name: 'Book.mp3', size: 4096 }, { name: 'Book 2.mp3', size: 1024 }] })
      : answer(url));
    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});
    expect(importBody()).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Start Import' }));
    await act(async () => {});
    expect(importBody().selectedFiles.sort()).toEqual(['Book 2.mp3', 'Book.mp3']);
  });

  describe('the library of the last step (several libraries)', () => {
    const LIBRARIES = [
      { libraryId: 'de-lib', label: 'German', audience: 'adult' },
      { libraryId: 'kids-lib', label: 'Children', audience: 'kids' },
    ];
    const kids = { kind: 'library', libraryId: 'kids-lib', label: 'Children', audience: 'kids', inPlace: true };
    const german = { kind: 'library', libraryId: 'de-lib', label: 'German', audience: 'adult' };
    let preview: (sent: { shelfLibraryId?: string }) => object;
    const start = () => screen.getByRole('button', { name: 'Start Import' });

    beforeEach(() => {
      shelves.list = LIBRARIES;
      fetchWithAuthMock.mockImplementation(async (url: string, init?: RequestInit) =>
        url === '/api/admin/manual-import/target' ? json(preview(JSON.parse(String(init?.body)))) : answer(url));
      return () => { shelves.list = []; };
    });

    const openConfirm = async (props: Record<string, unknown>) => {
      const opened = await openAndImport(props);
      fireEvent.click(screen.getByRole('button', { name: /Select This Folder/ }));
      await act(async () => {});
      return opened;
    };

    it('a library other than the one shown, for a younger audience, is named and must be confirmed', async () => {
      preview = () => ({ target: kids, refusal: 'Too old for that library' });
      await openConfirm({ shownShelf: 'de-lib' });

      expect(screen.getByLabelText('File into library')).toHaveValue('kids-lib');
      expect(screen.getByRole('alert').textContent).toContain('The files are already in the folder of "Children"');
      expect(screen.getByRole('alert').textContent).toContain('The book details showed "German"');
      expect(screen.getByRole('alert').textContent).toContain('Too old for that library');
      expect(start()).toBeDisabled();

      fireEvent.click(screen.getByLabelText('File it into "Children" anyway'));
      fireEvent.click(start());
      await act(async () => {});
      expect(importBody()).toMatchObject({ forceShelfOverride: true });
      expect(importBody()).not.toHaveProperty('shelfLibraryId');
    });

    it('another library can be chosen right there', async () => {
      preview = ({ shelfLibraryId }) => ({ target: shelfLibraryId === 'de-lib' ? german : kids });
      await openConfirm({ shownShelf: 'de-lib' });
      fireEvent.change(screen.getByLabelText('File into library'), { target: { value: 'de-lib' } });
      await act(async () => {});
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.click(start());
      await act(async () => {});
      expect(importBody()).toMatchObject({ shelfLibraryId: 'de-lib' });
      expect(importBody()).not.toHaveProperty('forceShelfOverride');
    });

    it('without a matching library the import waits for a choice instead of failing', async () => {
      preview = ({ shelfLibraryId }) => ({ target: shelfLibraryId ? german : { kind: 'none' } });
      await openConfirm({ shownShelf: '' });
      expect(start()).toBeDisabled();
      expect(screen.getByText(/Choose where to file it/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('File into library'), { target: { value: 'de-lib' } });
      await act(async () => {});
      expect(start()).toBeEnabled();
    });

    it('a library already forced in the book details is not asked again', async () => {
      preview = () => ({ target: { ...kids, inPlace: undefined }, refusal: 'Too old for that library' });
      await openConfirm({ shownShelf: 'kids-lib', shelfChoice: { shelfLibraryId: 'kids-lib', forceShelfOverride: true } });
      fireEvent.click(start());
      await act(async () => {});
      expect(importBody()).toMatchObject({ shelfLibraryId: 'kids-lib', forceShelfOverride: true });
    });

    it('nothing to confirm when the shown library is the target', async () => {
      preview = () => ({ target: german });
      await openConfirm({ shownShelf: 'de-lib' });
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.click(start());
      await act(async () => {});
      expect(importBody()).not.toHaveProperty('shelfLibraryId');
    });

    it('a failed check leaves the decision to the import', async () => {
      fetchWithAuthMock.mockImplementation(async (url: string) => answer(url));
      await openConfirm({ shownShelf: 'de-lib' });
      expect(start()).toBeEnabled();
    });
  });
});
