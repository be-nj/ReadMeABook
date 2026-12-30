/**
 * Component: Missing Stores Note
 * Documentation: documentation/integrations/audible.md
 */

'use client';

import { AUDIBLE_REGIONS } from '@/lib/types/audible';

interface MissingStoresNoteProps {
  /** Region codes of the stores that did not answer */
  regions: string[];
  /** The search failed or no store at all answered */
  noStoreAnswered?: boolean;
  isRetrying: boolean;
  onRetry: () => void;
}

/** Under the results header when some of a shelf's Audible stores did not answer the search */
export function MissingStoresNote({ regions, noStoreAnswered = false, isRetrying, onRetry }: MissingStoresNoteProps) {
  if (regions.length === 0 && !noStoreAnswered) return null;
  const names = regions.map((code) => AUDIBLE_REGIONS[code as keyof typeof AUDIBLE_REGIONS]?.name ?? code).join(', ');
  return (
    <p role="status" className="text-sm text-amber-700 dark:text-amber-400 px-1">
      {noStoreAnswered
        ? 'The search got no answer from Audible, so books are missing here.'
        : `Audible ${names} did not answer, so ${regions.length === 1 ? 'its' : 'their'} books are missing here.`}{' '}
      <button type="button" onClick={onRetry} disabled={isRetrying} className="font-medium underline disabled:opacity-60">
        {isRetrying ? 'Trying again…' : 'Try again'}
      </button>
    </p>
  );
}
