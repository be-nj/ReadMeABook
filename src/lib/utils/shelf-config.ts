/**
 * Component: Shelf Configuration (stored values to shelves)
 * Documentation: documentation/features/multi-library-prd.md
 *
 * One reading of `audiobookshelf.shelves` and of the single-library keys it replaced, for
 * ConfigurationService.getShelves(), the settings page and the settings save.
 */

import path from 'path';
import type { Shelf, ShelfAudience } from '@/lib/services/config.service';
import { DEFAULT_AUDIBLE_REGION } from '@/lib/types/audible';
import { languageForRegions, normalizeShelfRegions } from '@/lib/utils/shelf-regions';

const parseList = (raw: string | null | undefined): unknown[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * One shelf from an untrusted value, or null without a library id. The stores set the language (home
 * store, regions[0]); a sent language counts only for a shelf without stores.
 */
export function normalizeShelf(raw: unknown): Shelf | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.libraryId !== 'string' || !s.libraryId) return null;
  const regions = normalizeShelfRegions(s.regions, s.region);
  const audience: ShelfAudience = s.audience === 'kids' || s.audience === 'teen' ? s.audience : 'adult';
  return {
    libraryId: s.libraryId,
    language: languageForRegions(regions) || (typeof s.language === 'string' ? s.language : ''),
    audience,
    region: regions[0] ?? '',
    regions,
    mediaPath: typeof s.mediaPath === 'string' ? s.mediaPath.trim() : '',
    isPrimary: s.isPrimary === true,
    ...(typeof s.name === 'string' && s.name.trim() ? { name: s.name.trim() } : {}),
  };
}

/** Exactly one primary: the first marked shelf, else the first one */
export function withOnePrimary(shelves: Shelf[]): Shelf[] {
  const primary = Math.max(0, shelves.findIndex((s) => s.isPrimary));
  return shelves.map((s, i) => ({ ...s, isPrimary: i === primary }));
}

/** The shelves in an `audiobookshelf.shelves` value; empty when there are none or it can't be read */
export function parseStoredShelves(raw: string | null | undefined): Shelf[] {
  return withOnePrimary(parseList(raw).map(normalizeShelf).filter((s): s is Shelf => s !== null));
}

/** Library ids of a config from before shelves: `library_ids` (JSON), else `library_id` */
export function parseLegacyLibraryIds(listRaw: string | null | undefined, single: string | null | undefined): string[] {
  const ids = parseList(listRaw).filter((x): x is string => typeof x === 'string' && x.length > 0);
  return ids.length > 0 ? ids : single ? [single] : [];
}

/** One adult shelf per library id, each inheriting the configured Audible region and media_dir */
export function legacyShelves(ids: string[], region: string | null | undefined, mediaDir: string | null | undefined): Shelf[] {
  return withOnePrimary(ids.map((libraryId) => normalizeShelf({
    libraryId,
    region: normalizeShelfRegions([region])[0] ?? DEFAULT_AUDIBLE_REGION,
    mediaPath: mediaDir ?? '',
  })!));
}

/** Two folder settings naming the same folder */
export const sameFolder = (a: string, b: string) => path.resolve(a) === path.resolve(b);

const shelfName = (shelf: Shelf) => `"${shelf.name || shelf.libraryId}"`;

/** Every pair of shelves once */
const pairs = (shelves: Shelf[]) => shelves.flatMap((a, i) => shelves.slice(i + 1).map((b) => [a, b] as const));

/** Why these shelves can't be saved, or null */
export function shelfConfigError(shelves: Shelf[], downloadDir: string | null | undefined): string | null {
  const seen = new Set<string>();
  for (const shelf of shelves) {
    const { libraryId, mediaPath } = shelf;
    const name = shelfName(shelf);
    if (seen.has(libraryId)) return `Library ${name} is listed more than once`;
    seen.add(libraryId);
    if (!mediaPath) return `Library ${name} needs a media output path`;
    if (!path.isAbsolute(mediaPath)) return `The media output path of library ${name} must be absolute (${mediaPath})`;
    if (path.resolve(mediaPath) === path.parse(path.resolve(mediaPath)).root) {
      return `The media output path of library ${name} must not be the filesystem root`;
    }
    if (downloadDir && sameFolder(mediaPath, downloadDir)) {
      return `The media output path of library ${name} must differ from the download directory`;
    }
  }
  for (const [a, b] of pairs(shelves)) {
    if (a.audience !== b.audience && sameFolder(a.mediaPath, b.mediaPath)) {
      return `Libraries ${shelfName(a)} and ${shelfName(b)} are for different audiences and need different media output paths`;
    }
  }
  return null;
}

/** Settings that can be saved but probably are a mistake: shared or nested folders, two shelves for the same books */
export function shelfConfigWarnings(shelves: Shelf[]): string[] {
  const inside = (inner: string, outer: string) => path.resolve(inner).startsWith(`${path.resolve(outer)}${path.sep}`);
  return pairs(shelves).flatMap(([a, b]) => {
    const warnings: string[] = [];
    if (a.mediaPath && b.mediaPath) {
      if (sameFolder(a.mediaPath, b.mediaPath)) {
        warnings.push(`${shelfName(a)} and ${shelfName(b)} use the same media output path, so both libraries show the same books.`);
      } else if (inside(a.mediaPath, b.mediaPath) || inside(b.mediaPath, a.mediaPath)) {
        const [inner, outer] = inside(a.mediaPath, b.mediaPath) ? [a, b] : [b, a];
        warnings.push(`The folder of ${shelfName(inner)} is inside the folder of ${shelfName(outer)}, so ${shelfName(outer)} may show its books too.`);
      }
    }
    if (a.language && a.language === b.language && a.audience === b.audience) {
      const target = b.isPrimary ? b : a;
      warnings.push(`${shelfName(a)} and ${shelfName(b)} have the same language and audience. New books go to ${shelfName(target)}; check the audience of both.`);
    }
    return warnings;
  });
}
