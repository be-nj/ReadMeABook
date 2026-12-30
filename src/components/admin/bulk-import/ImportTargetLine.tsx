/**
 * Component: Bulk Import - the library a review row goes to
 * Documentation: documentation/features/bulk-import.md
 */

'use client';

import React from 'react';
import type { ImportTarget } from '@/lib/services/import-target';

const AUDIENCE_NAMES = { kids: 'kids', teen: 'teens', adult: 'adults' } as const;

function targetText(target: ImportTarget): { text: string; warning?: string } {
  if (target.kind === 'at_import') return { text: 'Library: decided at import' };
  if (target.kind === 'none') return { text: 'Library: none matches', warning: 'use Manual Import and choose one' };
  return {
    text: `${target.inPlace ? 'Stays in library' : 'Goes to library'}: ${target.label}`,
    ...(target.younger && target.audience && { warning: `for ${AUDIENCE_NAMES[target.audience]}, but the book is for an older audience` }),
  };
}

export function ImportTargetLine({ target }: { target?: ImportTarget }) {
  if (!target) return null;
  const { text, warning } = targetText(target);
  return (
    <p data-testid="import-target" className={`text-xs mt-0.5 break-words ${warning ? 'text-amber-700 dark:text-amber-300' : 'text-gray-600 dark:text-gray-400'}`}>
      {text}
      {warning && ` (${warning})`}
    </p>
  );
}
