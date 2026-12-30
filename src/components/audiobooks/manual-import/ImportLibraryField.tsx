/**
 * Component: Manual Import Library Field
 * Documentation: documentation/features/manual-import.md
 *
 * The library the files will end up in, asked from the server for the chosen folder. The admin can change
 * it here, and confirms one that differs from the library the book details showed or is for a younger
 * audience than the book. Nothing shows with fewer than two libraries.
 */

'use client';

import React, { useEffect, useState } from 'react';
import { useShelves } from '@/lib/hooks/useAudiobooks';
import type { ShelfChoice } from '@/lib/hooks/useRequests';
import type { ImportTarget } from '@/lib/services/import-target';
import { fetchWithAuth } from '@/lib/utils/api';

interface ImportLibraryInput {
  /** An audiobook import on its last step */
  enabled: boolean;
  audiobook: { asin: string; title: string; region?: string };
  folderPath: string | null;
  /** The library picked in the book details, if any */
  shelfChoice?: ShelfChoice;
  /** The library the book details showed ('' or undefined: none) */
  shownShelf?: string;
}

interface Preview {
  key: string;
  target: ImportTarget | null;
  refusal?: string;
}

export function useImportLibrary({ enabled, audiobook, folderPath, shelfChoice, shownShelf }: ImportLibraryInput) {
  const { shelves } = useShelves();
  const active = enabled && !!folderPath && shelves.length > 1;
  const [picked, setPicked] = useState(shelfChoice?.shelfLibraryId ?? '');
  // The library the admin confirmed; another one needs its own confirmation
  const [confirmedId, setConfirmedId] = useState(shelfChoice?.forceShelfOverride ? shelfChoice.shelfLibraryId : null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const { asin, title, region } = audiobook;
  const key = JSON.stringify([folderPath, picked]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      let next: Preview = { key, target: null };
      try {
        const res = await fetchWithAuth('/api/admin/manual-import/target', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asin, title, folderPath, ...(region && { region }), ...(picked && { shelfLibraryId: picked }) }),
        });
        if (res.ok) next = { key, ...(await res.json()) };
      } catch {
        // The import itself still refuses an unsafe or missing library
      }
      if (!cancelled) setPreview(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [active, key, asin, title, region, folderPath, picked]);

  const checking = active && preview?.key !== key;
  const current = checking ? null : preview;
  const target = current?.target?.kind === 'library' ? current.target : null;
  const labelOf = (libraryId?: string) => shelves.find((s) => s.libraryId === libraryId)?.label ?? libraryId;
  const differs = !!target && !picked && !!shownShelf && target.libraryId !== shownShelf;
  const reasons = [
    ...(differs
      ? [`${target.inPlace ? `The files are already in the folder of "${target.label}", so the book stays there.` : `The book goes to "${target.label}".`} The book details showed "${labelOf(shownShelf)}".`]
      : []),
    ...(current?.refusal ? [current.refusal] : []),
  ];
  const confirmed = !!target && confirmedId === target.libraryId;
  const force = confirmed ? !!current?.refusal : !current?.target && !!shelfChoice?.forceShelfOverride && picked === shelfChoice.shelfLibraryId;

  return {
    active,
    shelves,
    checking,
    target,
    value: picked || target?.libraryId || '',
    reasons,
    confirmed,
    confirm: (yes: boolean) => setConfirmedId(yes ? target?.libraryId ?? null : null),
    pick: setPicked,
    /** The import can't start yet: still checking, no library, or one to confirm */
    blocked: active && (checking || current?.target?.kind === 'none' || (reasons.length > 0 && !confirmed)),
    /** Sent with the import */
    choice: active
      ? { ...(picked && { shelfLibraryId: picked }), ...(force && { forceShelfOverride: true }) }
      : shelfChoice,
  };
}

interface ImportLibraryFieldProps {
  library: ReturnType<typeof useImportLibrary>;
  disabled: boolean;
  onPick: (libraryId: string) => void;
}

export function ImportLibraryField({ library, disabled, onPick }: ImportLibraryFieldProps) {
  if (!library.active) return null;
  const { target, reasons } = library;
  return (
    <div className="p-4 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700">
      <label
        htmlFor="manual-import-library"
        className="block text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-1.5"
      >
        File into library
      </label>
      <select
        id="manual-import-library"
        value={library.value}
        disabled={disabled}
        onChange={(e) => onPick(e.target.value)}
        className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        {!library.value && <option value="" disabled>{library.checking ? 'Checking…' : 'Select a library…'}</option>}
        {library.shelves.map((s) => (
          <option key={s.libraryId} value={s.libraryId}>{s.label}</option>
        ))}
      </select>
      <div aria-live="polite" className="text-xs">
        {library.checking && <p className="mt-1.5 text-gray-500 dark:text-gray-400">Checking the library…</p>}
        {!library.checking && !library.value && (
          <p className="mt-1.5 text-amber-700 dark:text-amber-300">No library could be chosen for this book. Choose where to file it.</p>
        )}
        {target?.inPlace && reasons.length === 0 && (
          <p className="mt-1.5 text-gray-600 dark:text-gray-400">The files are already in this library and stay there.</p>
        )}
      </div>
      {target && reasons.length > 0 && (
        <div role="alert" className="mt-2 rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {reasons.map((reason) => <p key={reason} className="mb-1">{reason}</p>)}
          <label className="mt-2 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={library.confirmed}
              disabled={disabled}
              onChange={(e) => library.confirm(e.target.checked)}
              className="rounded border-amber-400 dark:border-amber-600"
            />
            File it into &quot;{target.label}&quot; anyway
          </label>
        </div>
      )}
    </div>
  );
}
