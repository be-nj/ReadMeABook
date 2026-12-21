/**
 * Component: Media Directory Resolver
 * Documentation: documentation/phase3/file-organization.md
 */

import { prisma } from '../db';

/** Fallback used when neither the `media_dir` setting nor MEDIA_DIR is set. */
export const DEFAULT_MEDIA_DIR = '/media/audiobooks';

/**
 * Resolve the configured media library root: `media_dir` setting, then the
 * MEDIA_DIR env var, then the default. Single source for the organizer and
 * post-organize cleanup so both agree on where the library lives.
 */
export async function getMediaDir(): Promise<string> {
  const config = await prisma.configuration.findUnique({
    where: { key: 'media_dir' },
  });
  return config?.value || process.env.MEDIA_DIR || DEFAULT_MEDIA_DIR;
}

/** The distinct media folders in an `audiobookshelf.shelves` value; throws when it is not a JSON list. */
export function parseShelfMediaDirs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const shelves: unknown = JSON.parse(raw);
  if (!Array.isArray(shelves)) throw new Error('audiobookshelf.shelves is not a list');
  const dirs = shelves
    .map((shelf) => (shelf as { mediaPath?: unknown } | null)?.mediaPath)
    .filter((dir): dir is string => typeof dir === 'string' && dir.trim() !== '');
  return [...new Set(dirs)];
}

/**
 * Media folders of the configured shelves (multi-library routing): books are imported there
 * instead of into media_dir. Empty without shelves, or when the setting can't be read as a list.
 */
export async function getShelfMediaDirs(): Promise<string[]> {
  const config = await prisma.configuration.findUnique({
    where: { key: 'audiobookshelf.shelves' },
  });
  try {
    return parseShelfMediaDirs(config?.value);
  } catch {
    return [];
  }
}
