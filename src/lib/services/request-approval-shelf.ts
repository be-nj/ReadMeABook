/**
 * Component: Request Approval Library (the shelf of an approved audiobook request)
 * Documentation: documentation/admin-features/request-approval.md
 *
 * The admin sees the library each request goes to and can change it. With several shelves, a request no shelf matches waits in awaiting_approval (request-shelf.ts:
 * needsChoice). Approving it takes the library the admin chose; without one the automatic match runs
 * once more (the lookup may have failed before) and, if there is still none, nothing is approved.
 */

import { prisma } from '@/lib/db';
import { getConfigService, type Shelf } from '@/lib/services/config.service';
import { lookUpBookDetails } from '@/lib/services/request-book-details';
import { configuredShelfOf, resolveShelfForSavedBook, SHELF_CHOICE_REQUIRED, shelfColumns, type SavedShelf } from '@/lib/services/request-shelf';

export interface ApprovalShelfChoice {
  /** Library id the admin picked on the card */
  shelfLibraryId?: string;
  /** The admin confirmed a library for a younger audience than the book */
  forceShelfOverride?: boolean;
}

/** `save` writes the shelf on the book; it is called once the approval's other checks passed */
export type ApprovalShelf =
  | { ok: true; save: () => Promise<void> }
  | { ok: false; code: 'shelf_required' | 'unsafe_shelf'; message: string };

interface ShelfCandidate {
  type: string;
  accessRequest?: boolean;
  audiobook: SavedShelf;
}

/** True for a request that can only be approved with a library: several shelves, none saved on its book */
export function awaitsShelfChoice(request: ShelfCandidate, shelves: Shelf[]): boolean {
  return shelves.length > 1
    && request.type === 'audiobook'
    && request.accessRequest !== true
    && !configuredShelfOf(request.audiobook, shelves);
}

/** The library an approved audiobook goes to, for the card; undefined with one library or none, or while none is saved */
export function approvalTarget(request: ShelfCandidate, shelves: Shelf[]): string | undefined {
  if (shelves.length < 2 || request.type !== 'audiobook' || request.accessRequest === true) return undefined;
  return configuredShelfOf(request.audiobook, shelves)?.libraryId;
}

const NOTHING_TO_SAVE: ApprovalShelf = { ok: true, save: async () => {} };

export async function resolveApprovalShelf(
  request: ShelfCandidate & { audiobook: SavedShelf & { id: string; title: string; audibleAsin: string | null } },
  choice: ApprovalShelfChoice
): Promise<ApprovalShelf> {
  const shelves = await getConfigService().getShelves();
  const changed = choice.shelfLibraryId !== undefined && shelves.length > 1 && request.type === 'audiobook'
    && shelves.some((s) => s.libraryId === choice.shelfLibraryId)
    && configuredShelfOf(request.audiobook, shelves)?.libraryId !== choice.shelfLibraryId;
  // An access request reaches this only after its book left the library: it is approved like any other
  if (!changed && !awaitsShelfChoice({ ...request, accessRequest: false }, shelves)) return NOTHING_TO_SAVE;
  const { id, title, audibleAsin } = request.audiobook;
  const shelf = await resolveShelfForSavedBook({
    asin: audibleAsin ?? '',
    title,
    saved: request.audiobook,
    shelfOverride: choice.shelfLibraryId,
    force: choice.forceShelfOverride,
    details: async () => (audibleAsin ? lookUpBookDetails(audibleAsin, { fillSeries: false }) : null),
  });
  if (!shelf.ok) return { ok: false, code: 'unsafe_shelf', message: shelf.message };
  if (shelf.needsChoice) return { ok: false, code: 'shelf_required', message: SHELF_CHOICE_REQUIRED };
  const data = shelfColumns(shelf);
  return 'shelfLibraryId' in data
    ? { ok: true, save: async () => { await prisma.audiobook.update({ where: { id }, data }); } }
    : NOTHING_TO_SAVE;
}
