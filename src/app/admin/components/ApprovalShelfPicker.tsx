/**
 * Component: Approval Library Picker (dashboard "Requests Awaiting Approval")
 * Documentation: documentation/admin-features/request-approval.md
 *
 * The library the book of a request goes to, to check and change; required while no library matches it.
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
  /** The library the request goes to without a change; undefined when none matches */
  target?: string;
  value: ApprovalShelfSelection | undefined;
  disabled: boolean;
  onChange: (value: ApprovalShelfSelection) => void;
}

export function ApprovalShelfPicker({ title, target, value, disabled, onChange }: ApprovalShelfPickerProps) {
  const { shelves } = useShelves();
  return (
    <div data-testid="approval-shelf" className="mx-4 mb-3">
      <label className="block text-xs font-medium text-gray-600 dark:text-gray-400">
        {target ? 'Goes to' : 'No library matches this book. File it into'}
        <select
          aria-label={`Library for ${title}`}
          value={value?.shelfLibraryId ?? target ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ shelfLibraryId: e.target.value })}
          className="mt-1 w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {!target && <option value="">Select a library…</option>}
          {target && !shelves.some((s) => s.libraryId === target) && <option value={target}>{target}</option>}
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
