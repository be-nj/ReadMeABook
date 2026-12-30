/**
 * Component: Shelf Scope Select
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Which library's Audible stores a search asks; it never decides where a book is filed. Nothing to choose with a single shelf.
 */

'use client';

import type { ShelfSummary } from '@/lib/hooks/useAudiobooks';
import { AUDIBLE_REGIONS } from '@/lib/types/audible';

interface ShelfScopeSelectProps {
  id: string;
  shelves: ShelfSummary[];
  /** Library id of the chosen shelf; '' = the default (primary) one */
  value: string;
  onChange: (libraryId: string) => void;
  className?: string;
  label?: string;
}

export function ShelfScopeSelect({ id, shelves, value, onChange, className = '', label = 'Library' }: ShelfScopeSelectProps) {
  if (shelves.length <= 1) return null;
  const storeNames = (regions: string[]) =>
    regions.map((r) => AUDIBLE_REGIONS[r as keyof typeof AUDIBLE_REGIONS]?.name || r).join(', ');
  return (
    <div className={`flex items-center gap-2 text-sm ${className}`}>
      <label htmlFor={id} className="text-gray-500 dark:text-gray-400">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
      >
        <option value="">Default ({shelves.find((s) => s.isPrimary)?.label || shelves[0].label})</option>
        {shelves.map((s) => (
          <option key={s.libraryId} value={s.libraryId}>
            {s.label} ({storeNames(s.regions)})
          </option>
        ))}
      </select>
    </div>
  );
}
