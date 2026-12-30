/**
 * Component: Library Choice of the details dialog (multi-library)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * The routing preview for a book, the library select above the dialog's actions, and what a request or
 * manual import sends for it.
 */

'use client';

import React, { useEffect, useState } from 'react';
import { AUDIENCE_READERS } from '@/lib/constants/audience';
import { fetchWithAuth } from '@/lib/utils/api';
import type { ShelfSummary } from '@/lib/hooks/useAudiobooks';
import type { ShelfChoice } from '@/lib/hooks/useRequests';
import type { ShelfAudience } from '@/lib/services/config.service';
import { isAudienceDowngrade } from '@/lib/utils/shelf-router';

type ShelfOption = Pick<ShelfSummary, 'libraryId' | 'label' | 'audience'>;

interface ShelfChoiceInput {
  asin: string;
  region?: string;
  /** The request action shows: load the preview. Every change starts over. */
  enabled: boolean;
  isAdmin: boolean;
}

export function useShelfChoice({ asin, region, enabled, isAdmin }: ShelfChoiceInput) {
  const [options, setOptions] = useState<ShelfOption[]>([]);
  const [reason, setReason] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  // Only a shelf the user picked is sent; an untouched preselection leaves the routing to the server
  const [touched, setTouched] = useState(false);
  // Detected audience of the book itself (from the routing preview) + admin force.
  const [bookAudience, setBookAudience] = useState<ShelfAudience>('adult');
  const [force, setForce] = useState(false);
  // The server's reason for refusing the chosen shelf (e.g. the audience could not be looked up)
  const [refusal, setRefusal] = useState<string | null>(null);

  // Only shown when more than one shelf is configured (single shelf = nothing to pick).
  useEffect(() => {
    // Nothing carries over from an earlier opening while the new preview loads, or if it fails
    setOptions([]);
    setSelected('');
    setTouched(false);
    setReason(null);
    setBookAudience('adult');
    setForce(false);
    setRefusal(null);
    if (!enabled || !asin) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithAuth(`/api/audiobooks/${asin}/shelf-route${region ? `?region=${encodeURIComponent(region)}` : ''}`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const opts: ShelfOption[] = data.shelves || [];
        if (opts.length < 2) return;
        setOptions(opts);
        setReason(data.reason ?? null);
        setBookAudience(data.audience || 'adult');
        setSelected(data.resolved?.libraryId || '');
      } catch {
        // Non-fatal: the request still works with automatic routing.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, asin, region]);

  const selectedAudience = options.find((s) => s.libraryId === selected)?.audience;
  // A library for a younger audience than the book is blocked unless an admin forces it
  const isDowngrade = touched && !!selectedAudience && (!!refusal || isAudienceDowngrade(bookAudience, selectedAudience));

  // Sent with a request (plain or from Interactive Search) and with a manual import
  const choice: ShelfChoice | undefined = touched && selectedAudience
    ? { shelfLibraryId: selected, ...(isDowngrade && isAdmin && force ? { forceShelfOverride: true } : {}) }
    : undefined;

  return {
    options,
    reason,
    selected,
    selectedAudience,
    bookAudience,
    isAdmin,
    isDowngrade,
    refusal,
    force,
    setForce,
    choice,
    /** A non-admin picked a downgrade, or an admin hasn't forced it */
    blocked: isDowngrade && (!isAdmin || !force),
    /** No shelf matches the book: a new request waits until the user picks one (no cross-language fallback) */
    needsChoice: options.length > 0 && !selected,
    select: (libraryId: string) => {
      setSelected(libraryId);
      setTouched(true);
      setForce(false);
      setRefusal(null);
    },
    /** The server refused the chosen shelf */
    refuse: (message: string) => {
      setForce(false);
      setRefusal(message);
    },
  };
}

function downgradeText({ bookAudience, selectedAudience, isAdmin }: ReturnType<typeof useShelfChoice>): string {
  // The preview reports an unknown audience as adult
  const book = bookAudience === 'adult' ? 'This book is for adults, or its audience is unknown' : `This book is for ${AUDIENCE_READERS[bookAudience]}`;
  return `${book}, and this library is for ${AUDIENCE_READERS[selectedAudience ?? 'adult']}. ${isAdmin
    ? 'Choose another library, or confirm this one.'
    : 'Choose another library, or ask an admin to add the book here.'}`;
}

/** Full-width row above the actions, so the action button and the icon buttons stay on one aligned line */
export function ShelfChoiceField({ shelf }: { shelf: ReturnType<typeof useShelfChoice> }) {
  if (shelf.options.length === 0) return null;
  return (
    <div className="mb-3">
      <label
        htmlFor="shelf-route-select"
        className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
      >
        File into library
      </label>
      <select
        id="shelf-route-select"
        aria-label="File into library"
        value={shelf.selected}
        onChange={(e) => shelf.select(e.target.value)}
        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        {(shelf.reason || !shelf.selected) && <option value="">Select a library…</option>}
        {shelf.options.map((s) => (
          <option key={s.libraryId} value={s.libraryId}>
            {s.label}
          </option>
        ))}
      </select>
      {shelf.reason && (
        <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
          No automatic match — please choose where to file this book.
        </p>
      )}
      {shelf.isDowngrade && (
        <div className="mt-2 rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-900/20 px-3 py-2">
          <p className="text-xs text-amber-700 dark:text-amber-300">
            {shelf.refusal ?? downgradeText(shelf)}
          </p>
          {shelf.isAdmin && (
            <label className="mt-2 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={shelf.force}
                onChange={(e) => shelf.setForce(e.target.checked)}
                className="rounded border-amber-400 dark:border-amber-600"
              />
              File it here anyway
            </label>
          )}
        </div>
      )}
    </div>
  );
}
