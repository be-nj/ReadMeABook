/**
 * Component: Approval Library Picker (dashboard "Requests Awaiting Approval")
 * Documentation: documentation/admin-features/request-approval.md
 *
 * Shown on a request no library matches: the admin picks the library the book goes to.
 */

'use client';

import React from 'react';
import { useShelves } from '@/lib/hooks/useAudiobooks';

export interface ApprovalShelfSelection {
  shelfLibraryId: string;
  /** Set once the server refused the library as too young for the book */
  refusal?: string;
  force?: boolean;
}

interface ApprovalShelfPickerProps {
  /** The request's title, for the select's accessible name */
  title: string;
  value: ApprovalShelfSelection | undefined;
  disabled: boolean;
  onChange: (value: ApprovalShelfSelection) => void;
}

export function ApprovalShelfPicker({ title, value, disabled, onChange }: ApprovalShelfPickerProps) {
  const { shelves } = useShelves();
  return (
    <div data-testid="approval-shelf" className="mx-4 mb-3">
      <label className="block text-xs font-medium text-gray-600 dark:text-gray-400">
        No library matches this book. File it into
        <select
          aria-label={`Library for ${title}`}
          value={value?.shelfLibraryId ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ shelfLibraryId: e.target.value })}
          className="mt-1 w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="">Select a library…</option>
          {shelves.map((s) => (
            <option key={s.libraryId} value={s.libraryId}>{s.label}</option>
          ))}
        </select>
      </label>
      {value?.refusal && (
        <div role="alert" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          <p>{value.refusal}</p>
          <label className="mt-1 flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={value.force === true}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, force: e.target.checked })}
              className="rounded border-amber-400 dark:border-amber-600"
            />
            File it there anyway
          </label>
        </div>
      )}
    </div>
  );
}
