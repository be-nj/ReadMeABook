/**
 * Component: Resolve Existing Path
 * Documentation: documentation/phase3/file-organization.md
 */

import fs from 'fs/promises';
import path from 'path';

const stripTrailing = (name: string) => name.replace(/[\s.]+$/, '');

/**
 * Resolve a download path to the entry that actually exists on disk.
 *
 * Download clients report a torrent's name verbatim, but many filesystems
 * (and SMB/CIFS) silently strip trailing whitespace and dots when creating the
 * directory — so a torrent named "Book " lands in "Book". Only for a missing path
 * whose own name ends that way, the one entry beside it that is equal up to those
 * characters is used (case counts). With none or several the original path is
 * returned, and the caller surfaces its ENOENT: another download with a similar
 * name must never be imported, or removed, in its place.
 */
export async function resolveExistingPath(p: string): Promise<string> {
  try {
    await fs.stat(p);
    return p;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }
  const name = path.basename(p);
  const wanted = stripTrailing(name);
  if (wanted === name || wanted.length === 0) return p;
  const parent = path.dirname(p);
  const entries = await fs.readdir(parent).catch(() => []);
  const matches = entries.filter((entry) => stripTrailing(entry) === wanted);
  return matches.length === 1 ? path.join(parent, matches[0]) : p;
}
