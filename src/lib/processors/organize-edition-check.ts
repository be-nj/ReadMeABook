/**
 * Component: Edition Check (is a finished download the requested recording?)
 * Documentation: documentation/phase3/file-organization.md
 *
 * Releases of different recordings of one book often carry the same name, so the search cannot tell
 * them apart. Before a client download is imported, its running time is compared with the one Audible
 * lists for the requested ASIN. A clear difference holds the request (`failed`, nothing imported) until
 * an admin imports it anyway or picks another release. Anything that cannot be measured is imported as
 * before. Manual and bulk imports are never held, because a person chose the files; Manual Import warns
 * once before it starts (findRuntimeWarning).
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { prisma } from '../db';
import { AUDIO_EXTENSIONS } from '../constants/audio-formats';
import { EDITION_HELD_PREFIX } from '../constants/edition-check';
import { probeStreamDurationMs } from '../utils/audio-duration';
import { probeAudioFile } from '../utils/chapter-merger';
import { walkFiles } from '../utils/import-inventory';
import type { RMABLogger } from '../utils/logger';
import { stopImport } from './organize-stop';
import type { AudibleDetailsLoader } from './organize-tag-details';

/** Allowed difference: this share of Audible's running time, but at least MIN_TOLERANCE_MINUTES */
export const TOLERANCE_SHARE = 0.05;
export const MIN_TOLERANCE_MINUTES = 5;
/** Longest wait for Audible's running time; without an answer the download is imported */
const RUNTIME_LOOKUP_TIMEOUT_MS = 15_000;
const PROBES_AT_ONCE = 4;
/** Formats whose header duration can be an estimate: measured by their packets before a book is held */
const ESTIMATED_DURATION_EXTENSIONS = new Set(['.mp3', '.aac']);

export function isWithinTolerance(actualMinutes: number, listedMinutes: number): boolean {
  return Math.abs(actualMinutes - listedMinutes) <= Math.max(listedMinutes * TOLERANCE_SHARE, MIN_TOLERANCE_MINUTES);
}

function describeMinutes(minutes: number): string {
  const total = Math.round(minutes);
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
}

/** An ASIN in brackets in one of the names, when it is not the requested one */
export function otherAsinInNames(names: string[], asin: string): string | null {
  for (const name of names) {
    for (const [, found] of name.matchAll(/[[({](B0[A-Z0-9]{8})[\])}]/gi)) {
      if (found.toUpperCase() !== asin.toUpperCase()) return found.toUpperCase();
    }
  }
  return null;
}

async function audioFilesOf(downloadPath: string): Promise<string[]> {
  const isAudio = (file: string) => (AUDIO_EXTENSIONS as readonly string[]).includes(path.extname(file).toLowerCase());
  if ((await fs.stat(downloadPath)).isFile()) return isAudio(downloadPath) ? [downloadPath] : [];
  const walk = await walkFiles(downloadPath);
  if (!walk.complete) return [];
  return walk.files.filter(isAudio).map((file) => path.join(downloadPath, file));
}

/** Running time of the files in minutes, as a total and per format; null when a file cannot be measured */
async function measure(files: string[], exact: boolean): Promise<{ total: number; perFormat: number[] } | null> {
  const minutes: number[] = new Array(files.length).fill(0);
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(PROBES_AT_ONCE, files.length) }, async () => {
    while (next < files.length && !failed) {
      const index = next++;
      const file = files[index];
      try {
        const byPackets = exact && ESTIMATED_DURATION_EXTENSIONS.has(path.extname(file).toLowerCase());
        const ms = byPackets ? await probeStreamDurationMs(file) : (await probeAudioFile(file)).duration;
        if (!(ms > 0)) failed = true;
        minutes[index] = ms / 60_000;
      } catch {
        failed = true;
      }
    }
  }));
  if (failed) return null;
  const formats = new Map<string, number>();
  files.forEach((file, i) => {
    const ext = path.extname(file).toLowerCase();
    formats.set(ext, (formats.get(ext) ?? 0) + minutes[i]);
  });
  return { total: minutes.reduce((sum, m) => sum + m, 0), perFormat: [...formats.values()] };
}

/** The running time Audible lists, in minutes; null when unknown, failed or too slow */
async function listedRuntime(loadDetails: AudibleDetailsLoader): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), RUNTIME_LOOKUP_TIMEOUT_MS); });
    const details = await Promise.race([loadDetails(), timedOut]);
    return details?.durationMinutes && details.durationMinutes > 0 ? details.durationMinutes : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** An admin already chose "Import Anyway" for this download; its later import attempts are not held again */
export async function isEditionAccepted(downloadHistoryId: string | undefined): Promise<boolean> {
  if (!downloadHistoryId) return false;
  const download = await prisma.downloadHistory.findUnique({ where: { id: downloadHistoryId }, select: { editionAccepted: true } });
  return download?.editionAccepted === true;
}

/** How the files' running time differs from Audible's; null when it fits or cannot be checked. Never throws. */
async function compareRuntime(
  folder: string,
  listFiles: () => Promise<string[]>,
  asin: string | null | undefined,
  loadDetails: AudibleDetailsLoader,
  logger: RMABLogger
): Promise<{ actual: string; listed: string; otherAsin: string | null } | null> {
  if (!asin) return null;
  try {
    const listed = await listedRuntime(loadDetails);
    if (listed === null) {
      logger.info('Edition check skipped: Audible lists no running time for this book');
      return null;
    }
    const files = await listFiles();
    // A download holding the book in two formats fits when one of them does
    const fits = (m: { total: number; perFormat: number[] }) => [m.total, ...m.perFormat].some((value) => isWithinTolerance(value, listed));
    let measured = files.length > 0 ? await measure(files, false) : null;
    if (measured && !fits(measured) && files.some((file) => ESTIMATED_DURATION_EXTENSIONS.has(path.extname(file).toLowerCase()))) {
      measured = await measure(files, true);
    }
    if (!measured) {
      logger.info('Edition check skipped: the running time of the download could not be measured');
      return null;
    }
    if (fits(measured)) {
      logger.info(`Edition check passed: ${describeMinutes(measured.total)}, Audible lists ${describeMinutes(listed)}`);
      return null;
    }
    const otherAsin = otherAsinInNames([path.basename(folder), ...files.map((file) => path.basename(file))], asin);
    return { actual: describeMinutes(measured.total), listed: describeMinutes(listed), otherAsin };
  } catch (error) {
    logger.warn(`Edition check skipped: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** The message for a download that is probably another recording; null when it fits or cannot be checked. Never throws. */
export async function findEditionMismatch(
  downloadPath: string,
  asin: string | null | undefined,
  loadDetails: AudibleDetailsLoader,
  logger: RMABLogger
): Promise<string | null> {
  const difference = await compareRuntime(downloadPath, () => audioFilesOf(downloadPath), asin, loadDetails, logger);
  if (!difference) return null;
  const { actual, listed, otherAsin } = difference;
  return `${EDITION_HELD_PREFIX} the download runs ${actual}, Audible lists ${listed} for ${asin}, so it is probably another recording`
    + `${otherAsin ? ` (its name says ${otherAsin})` : ''}. Nothing was imported. Pick another release with Interactive Search, or use Import Anyway.`;
}

/**
 * The warning before a manual import whose files run clearly shorter or longer than Audible lists: another
 * recording, or files missing or still being copied. `fileNames` are relative to the folder; none means
 * the whole folder. Null when it fits or cannot be checked. Never throws.
 */
export async function findRuntimeWarning(
  folderPath: string,
  fileNames: string[],
  asin: string | null | undefined,
  loadDetails: AudibleDetailsLoader,
  logger: RMABLogger
): Promise<string | null> {
  const listFiles = async () => (fileNames.length > 0 ? fileNames.map((name) => path.join(folderPath, name)) : audioFilesOf(folderPath));
  const difference = await compareRuntime(folderPath, listFiles, asin, loadDetails, logger);
  if (!difference) return null;
  const { actual, listed, otherAsin } = difference;
  return `These files run ${actual}, Audible lists ${listed} for this book. They may be another recording`
    + `${otherAsin ? ` (the name says ${otherAsin})` : ''}, or files are missing or still being copied.`;
}

/**
 * Hold the request: `failed` with the reason, so its searches stay available. The release is not
 * blocked, because the right recording often has the same name. Returned, never thrown, so there is
 * no queue retry; one notification, and only when the request was written.
 */
export async function holdForEdition(
  requestId: string,
  downloadHistoryId: string | undefined,
  message: string,
  logger: RMABLogger
): Promise<{ success: false; message: string; requestId: string }> {
  logger.warn(message);
  if (downloadHistoryId) {
    await prisma.downloadHistory.update({ where: { id: downloadHistoryId }, data: { editionHeld: true } }).catch((error: unknown) => {
      logger.warn(`Held release not noted for later searches: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  return stopImport(requestId, message, true, logger);
}
