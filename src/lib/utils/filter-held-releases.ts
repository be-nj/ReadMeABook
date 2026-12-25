/**
 * Component: Held Releases Filter
 * Documentation: documentation/phase3/file-organization.md
 *
 * Automatic audiobook searches skip exactly the releases the edition check held for a book (another
 * recording by running time), whichever request downloaded them. Never by name alone: the right
 * recording often has the same name. Interactive Search lists them all.
 */

import { prisma } from '@/lib/db';
import { torrentHashForms } from '@/lib/integrations/torrent-ids';
import { normalizeReleaseKey } from '@/lib/utils/release-key';

export interface HeldFilterableResult {
  title: string;
  infoHash?: string;
  downloadUrl?: string;
  infoUrl?: string;
  guid?: string;
}

/** An indexer page counts only together with the name: some indexers send the same page for every release */
const pageKey = (url: string, title: string) => `${url}\n${normalizeReleaseKey(title)}`;

/** `kept`: the results without the book's held releases (one an admin imported anyway is not held any more) */
export async function filterHeldReleases<T extends HeldFilterableResult>(
  audiobookId: string,
  results: T[]
): Promise<{ kept: T[]; heldCount: number }> {
  if (results.length === 0) return { kept: results, heldCount: 0 };
  const held = await prisma.downloadHistory.findMany({
    where: { editionHeld: true, editionAccepted: false, request: { audiobookId } },
    select: { torrentHash: true, magnetLink: true, torrentUrl: true, torrentName: true },
  });
  if (held.length === 0) return { kept: results, heldCount: 0 };

  const hashes = new Set(held.flatMap((d) => (d.torrentHash ? torrentHashForms(d.torrentHash) : [])));
  const links = new Set(held.flatMap((d) => (d.magnetLink ? [d.magnetLink] : [])));
  const pages = new Set(held.flatMap((d) => (d.torrentUrl && d.torrentName ? [pageKey(d.torrentUrl, d.torrentName)] : [])));

  const kept = results.filter((r) => {
    if (r.infoHash && torrentHashForms(r.infoHash).some((form) => hashes.has(form))) return false;
    if (r.downloadUrl && links.has(r.downloadUrl)) return false;
    const page = r.infoUrl || r.guid;
    return !(page && pages.has(pageKey(page, r.title)));
  });
  return { kept, heldCount: results.length - kept.length };
}
