/**
 * Component: Shelf Labels
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Display names for shelves: the Audiobookshelf library name behind each
 * shelf's libraryId. Best-effort — on any failure the id is the label.
 */

import type { Shelf, ShelfAudience } from '@/lib/services/config.service';
import { absRequest } from '@/lib/services/audiobookshelf/api';
import { shelfRegions } from '@/lib/utils/shelf-regions';

const LIBRARY_NAMES_TIMEOUT_MS = 5000;

/** Map of Audiobookshelf library id → display name (empty on failure, or when the server doesn't answer in time). */
export async function fetchLibraryNames(): Promise<Record<string, string>> {
  try {
    const { libraries } = await absRequest<{ libraries?: Array<{ id?: string; name?: string } | null> }>('/libraries', {
      timeoutMs: LIBRARY_NAMES_TIMEOUT_MS,
    });
    const map: Record<string, string> = {};
    for (const lib of libraries || []) {
      if (lib?.id) map[lib.id] = lib.name || lib.id;
    }
    return map;
  } catch {
    return {};
  }
}

/** Public (non-admin) view of a shelf: what the search/request UI needs. */
export interface ShelfSummary {
  libraryId: string;
  label: string;
  language: string;
  audience: ShelfAudience;
  regions: string[];
  isPrimary: boolean;
}

export function summarizeShelves(shelves: Shelf[], names: Record<string, string>): ShelfSummary[] {
  return shelves.map((s) => ({
    libraryId: s.libraryId,
    label: names[s.libraryId] || s.name || s.libraryId,
    language: s.language,
    audience: s.audience,
    regions: shelfRegions(s),
    isPrimary: s.isPrimary === true,
  }));
}
