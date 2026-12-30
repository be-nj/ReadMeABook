/**
 * Component: Occupied Book Folder (does the target folder already hold another recording?)
 * Documentation: documentation/phase3/file-organization.md
 *
 * Two recordings of one book get the same folder when the path template names neither {asin} nor
 * {narrator}, and Audiobookshelf then shows their files as one mixed book. Before anything is copied,
 * the audio in the target folder is compared with what this import places there. Audio that is not this
 * import's stops it, or (Import Anyway) sends it to a folder of its own beside the first one.
 * Only reads: no existing file is changed or removed.
 */

import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { filesEqual, isSameFile, sameLeadingBytes } from './copy-file';
import { parseDiscFolderName } from './disc-layout';
import { isAudioFile, type PlacementRecord } from './import-inventory';
import { capFilenameBytes } from './path-component';

const AUDIO_HASH_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_FOLDERS_BESIDE = 50;

export interface PlannedAudio {
  /** File name in the library folder */
  name: string;
  source: string;
  /** Tagged copy of the source that is placed instead of it */
  derivative?: string;
}

export interface FolderCheck {
  targetPath: string;
  template: string;
  planned: PlannedAudio[];
  /** Every audio file of the source: an import in place finds its own files in the target folder */
  sourceFiles: string[];
  /** Import Anyway: use a free folder beside an occupied one */
  beside?: { asin?: string };
}

export type FolderVerdict =
  /** `sameAudio`: existing files with this import's audio but other tags (paths resolved) */
  | { kind: 'free'; targetPath: string; sameAudio: Set<string> }
  /** Audio of something else, relative to the target folder */
  | { kind: 'occupied'; files: string[] };

/** One import at a time per target folder: two recordings started together would both find it empty */
const folderLocks = new Map<string, Promise<void>>();

export async function lockTargetFolder(targetPath: string): Promise<() => void> {
  const key = path.resolve(targetPath).toLowerCase();
  const previous = folderLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => mine);
  folderLocks.set(key, tail);
  await previous;
  return () => {
    release();
    if (folderLocks.get(key) === tail) folderLocks.delete(key);
  };
}

/** A template without these puts several books into one folder on purpose: only equal names matter there */
function isPerBookTemplate(template: string): boolean {
  return /\b(title|asin|seriesPart)\b/.test(template);
}

/** Checksum of the first audio stream's packets: equal for one recording whatever its tags; null when it cannot be read */
function audioChecksum(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-c', 'copy', '-f', 'md5', '-']);
    let out = '';
    const timer = setTimeout(() => child.kill(), AUDIO_HASH_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => { out += String(chunk); });
    child.stderr.resume();
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? /MD5=([0-9a-f]{32})/i.exec(out)?.[1] ?? null : null);
    });
  });
}

async function hasSameAudio(a: string, b: string): Promise<boolean> {
  const first = await audioChecksum(a);
  return first !== null && first === (await audioChecksum(b));
}

/** Audio in the folder and directly in its disc folders (`CD1/`), relative; a missing folder holds none */
async function listAudio(folder: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      if (isAudioFile(entry.name)) found.push(entry.name);
    } else if (parseDiscFolderName(entry.name)) {
      const children = await fs.readdir(path.join(folder, entry.name), { withFileTypes: true });
      found.push(...children.filter((c) => !c.isDirectory() && isAudioFile(c.name)).map((c) => path.join(entry.name, c.name)));
    }
  }
  return found.sort();
}

/** `bytes`: this import's file or an interrupted copy of it; `audio`: its audio with other tags; null: something else */
async function compareWithPlan(existing: string, planned: PlannedAudio): Promise<'bytes' | 'audio' | null> {
  const stat = await fs.lstat(existing);
  if (!stat.isFile()) return null;
  for (const candidate of [planned.derivative, planned.source]) {
    if (!candidate) continue;
    const { size } = await fs.stat(candidate);
    if (stat.size === size && await filesEqual(existing, candidate)) return 'bytes';
    if (stat.size < size && await sameLeadingBytes(existing, candidate, stat.size)) return 'bytes';
  }
  return (await hasSameAudio(existing, planned.source)) ? 'audio' : null;
}

/** The path and the inode of a file (an inode of 0 means the filesystem reports none) */
async function identityKeys(file: string): Promise<string[]> {
  const keys = [path.resolve(file)];
  const stat = await fs.stat(file, { bigint: true }).catch(() => null);
  if (stat && stat.ino !== BigInt(0)) keys.push(`${stat.dev}:${stat.ino}`);
  return keys;
}

async function inspectFolder(folder: string, check: FolderCheck): Promise<{ foreign: string[]; sameAudio: Set<string> }> {
  const sameAudio = new Set<string>();
  const foreign: string[] = [];
  const existing = await listAudio(folder);
  if (existing.length === 0) return { foreign, sameAudio };

  const sources = new Set((await Promise.all(check.sourceFiles.map(identityKeys))).flat());
  const plannedByName = new Map<string, PlannedAudio>();
  for (const planned of check.planned) {
    plannedByName.set(planned.name, planned);
    const ext = path.extname(planned.name);
    // The name Plex format coercion gave an earlier import of this file
    if (['.mp4', '.m4a'].includes(ext.toLowerCase())) plannedByName.set(`${path.basename(planned.name, ext)}.m4b`, planned);
  }
  const perBook = isPerBookTemplate(check.template);

  for (const name of existing) {
    const file = path.join(folder, name);
    if ((await identityKeys(file)).some((key) => sources.has(key))) continue;
    const planned = plannedByName.get(name);
    if (!planned) {
      if (perBook) foreign.push(name);
      continue;
    }
    const match = await compareWithPlan(file, planned);
    if (match === 'audio') sameAudio.add(path.resolve(file));
    else if (match === null) foreign.push(name);
  }
  return { foreign, sameAudio };
}

/** The folder this import may write to, or the audio that is in the way */
export async function checkTargetFolder(check: FolderCheck): Promise<FolderVerdict> {
  const first = await inspectFolder(check.targetPath, check);
  if (first.foreign.length === 0) return { kind: 'free', targetPath: check.targetPath, sameAudio: first.sameAudio };
  if (check.beside) {
    const parent = path.dirname(check.targetPath);
    const base = path.basename(check.targetPath);
    const { asin } = check.beside;
    const suffixes = Array.from({ length: MAX_FOLDERS_BESIDE }, (_, i) => ` (${i + 2})`);
    if (asin && !base.includes(asin)) suffixes.unshift(` [${asin}]`);
    for (const suffix of suffixes) {
      // A retry finds the folder its first attempt began: only its own audio is in there
      const targetPath = path.join(parent, capFilenameBytes(base, suffix));
      const { foreign, sameAudio } = await inspectFolder(targetPath, check);
      if (foreign.length === 0) return { kind: 'free', targetPath, sameAudio };
    }
  }
  return { kind: 'occupied', files: first.foreign };
}

/**
 * After placing: an existing file with this import's audio but other tags counts as `present` (delivered,
 * but no evidence for deleting the source). Returns the names in the way when no file was placed at all.
 */
export async function settleRecords(records: PlacementRecord[], sameAudio: ReadonlySet<string>): Promise<string[]> {
  const taken = new Set<string>();
  let inLibrary = false;
  for (const record of records) {
    if (record.status === 'differs' && sameAudio.has(path.resolve(record.target))) record.status = 'present';
    // A library symlink to the source is the source, only not a copy of it
    if (record.status === 'differs' && !(await isSameFile(record.source, record.target))) taken.add(path.basename(record.target));
    else inLibrary = true;
  }
  return inLibrary ? [] : [...taken];
}
