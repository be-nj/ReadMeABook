/**
 * Component: Import Roots (folders Manual and Bulk Import may read from)
 * Documentation: documentation/features/manual-import.md
 *
 * download_dir, media_dir, the media folders of the configured shelves (multi-library) and
 * /bookdrop when mounted. One list for the folder browser, Manual Import, and Bulk Import's scan
 * and import, so a folder one of them offers is never refused by the next.
 */

import fs from 'fs/promises';
import path from 'path';
import { prisma } from '@/lib/db';
import { getConfigService } from '@/lib/services/config.service';
import { getShelfMediaDirs } from '@/lib/utils/media-dir';

export const BOOKDROP_PATH = '/bookdrop';

export interface ImportRoot {
  kind: 'download' | 'media' | 'shelf' | 'bookdrop';
  /** As configured */
  path: string;
  /** Absolute, `/`-separated */
  resolved: string;
}

/** Absolute, `/`-separated form of a folder path */
export const normalizeImportPath = (dir: string) => path.resolve(dir).replace(/\\/g, '/');

/** True when the (normalized) path is one of the roots or inside one */
export function isInImportRoots(normalizedPath: string, roots: readonly Pick<ImportRoot, 'resolved'>[]): boolean {
  return roots.some(({ resolved }) => normalizedPath === resolved || normalizedPath.startsWith(`${resolved}/`));
}

/** Media folders of the shelves; none on Plex, and never the filesystem root */
export async function getShelfImportDirs(): Promise<string[]> {
  if (!(await getConfigService().isAudiobookshelfMode())) return [];
  return (await getShelfMediaDirs()).filter((dir) => path.isAbsolute(dir) && path.resolve(dir) !== path.parse(path.resolve(dir)).root);
}

export async function getImportRoots(): Promise<ImportRoot[]> {
  const [downloadDir, mediaDir, shelfDirs] = await Promise.all([
    prisma.configuration.findUnique({ where: { key: 'download_dir' } }),
    prisma.configuration.findUnique({ where: { key: 'media_dir' } }),
    getShelfImportDirs(),
  ]);

  const roots: ImportRoot[] = [];
  const add = (kind: ImportRoot['kind'], dir: string) => roots.push({ kind, path: dir, resolved: normalizeImportPath(dir) });
  if (downloadDir?.value) add('download', downloadDir.value);
  if (mediaDir?.value) add('media', mediaDir.value);
  for (const dir of shelfDirs) {
    if (!roots.some((root) => root.resolved === normalizeImportPath(dir))) add('shelf', dir);
  }
  try {
    if ((await fs.stat(BOOKDROP_PATH)).isDirectory()) add('bookdrop', BOOKDROP_PATH);
  } catch {
    /* not mounted */
  }
  return roots;
}
