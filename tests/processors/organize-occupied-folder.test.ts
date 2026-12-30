/**
 * Component: Imports Into an Occupied Book Folder (real filesystem)
 * Documentation: documentation/phase3/file-organization.md
 *
 * processOrganizeFiles with the REAL organizer on real temp folders: two recordings never end up in
 * one book folder, no existing file is changed, and repeated imports of one recording still pass.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';
import { available, ffmpeg } from '../utils/mp4-tags.helpers';

const prismaMock = createPrismaMock();
const configMock = vi.hoisted(() => ({ getBackendMode: vi.fn(), get: vi.fn(), getShelves: vi.fn(async () => []) }));
const notify = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/library', () => ({ getLibraryService: () => ({ triggerLibraryScan: vi.fn() }) }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => configMock }));
vi.mock('@/lib/services/job-queue.service', () => ({ getJobQueueService: () => ({ addNotificationJob: notify }) }));
vi.mock('@/lib/integrations/audible.service', () => ({ getAudibleService: () => ({ getAudiobookDetails: vi.fn(async () => null) }) }));

const ASIN = 'B0E2E00001';
let root: string;
let media: string;
let download: string;
let bookDir: string;
let template: string;

const write = (file: string, data: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
/** Every file below `dir` with its content */
function tree(dir: string): Record<string, string> {
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .map((file) => [path.relative(dir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

async function run(payload: Record<string, unknown> = {}) {
  const { processOrganizeFiles } = await import('@/lib/processors/organize-files.processor');
  return processOrganizeFiles({ requestId: 'req-1', audiobookId: 'a1', jobId: 'job-1', downloadPath: download, downloadHistoryId: 'dh-1', ...payload } as never);
}
type Write = [{ data: { status?: string; errorMessage?: string | null } }];
const lastStatus = () => {
  const writes = [...prismaMock.request.updateMany.mock.calls, ...prismaMock.request.update.mock.calls] as unknown as Write[];
  return writes.map(([w]) => w.data).filter((d) => d.status && d.status !== 'processing').at(-1);
};

beforeAll(async () => {
  await import('@/lib/processors/organize-files.processor');
}, 60000);

beforeEach(() => {
  vi.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rmab-occupied-')));
  media = path.join(root, 'media');
  download = path.join(root, 'downloads', 'Example Book');
  bookDir = path.join(media, 'Author', 'Book');
  template = '{author}/{title}';
  fs.mkdirSync(media, { recursive: true });
  prismaMock.request.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.request.findUnique.mockResolvedValue({
    id: 'req-1', userId: 'u1', type: 'audiobook', user: { plexUsername: 't' }, audiobook: { title: 'Book', author: 'Author' },
  });
  prismaMock.audiobook.findUnique.mockResolvedValue({
    id: 'a1', title: 'Book', author: 'Author', narrator: 'Reader', series: 'S', coverArtUrl: null, audibleAsin: ASIN, year: 2020,
  });
  prismaMock.configuration.findUnique.mockImplementation(async ({ where }: { where?: { key?: string } }) =>
    where?.key === 'audiobook_path_template' ? { value: template } : where?.key === 'media_dir' ? { value: media } : null);
  prismaMock.downloadHistory.findUnique.mockResolvedValue(null);
  prismaMock.downloadHistory.findFirst.mockResolvedValue(null);
  prismaMock.request.findFirst.mockResolvedValue({ id: 'req-1', importAttempts: 0, maxImportRetries: 3 });
  configMock.getBackendMode.mockResolvedValue('plex');
  configMock.get.mockImplementation(async (key: string) => (key === 'media_dir' ? media : key === 'download_dir' ? path.dirname(download) : null));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('import into a folder that holds another recording', () => {
  it.each([
    ['other file names', 'Old Reading.m4b'],
    ['the same file name', 'New Reading.mp3'],
    ['files in disc folders', 'CD1/01.mp3'],
  ])('is held and changes nothing: %s', async (_label, existing) => {
    write(path.join(bookDir, existing), 'the old recording');
    write(path.join(download, 'New Reading.mp3'), 'the new recording!');

    expect(await run()).toMatchObject({ success: false });

    expect(tree(media)).toEqual({ [`Author/Book/${existing}`]: 'the old recording' });
    expect(tree(download)).toEqual({ 'New Reading.mp3': 'the new recording!' });
    expect(lastStatus()).toMatchObject({ status: 'failed', errorMessage: expect.stringMatching(/^Held before import: the library folder "Author\/Book" already holds audio/) });
    expect(lastStatus()!.errorMessage).toMatch(/Remove the old recording, or add \{asin\} or \{narrator\} to the path template, then use Import Anyway/);
    expect(lastStatus()!.errorMessage).not.toContain(root);
    expect(notify).toHaveBeenCalledTimes(1);
    // The recording is right, only the folder is taken: later searches may pick this release again
    expect(prismaMock.downloadHistory.update).not.toHaveBeenCalled();
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
  });

  it('is held when only some files of a multi-file book collide', async () => {
    write(path.join(bookDir, '01.mp3'), 'old one');
    write(path.join(download, '01.mp3'), 'new one!');
    write(path.join(download, '02.mp3'), 'new two!');
    await run();
    expect(tree(bookDir)).toEqual({ '01.mp3': 'old one' });
  });

  it('fails a manual import with the same advice, without Import Anyway', async () => {
    write(path.join(bookDir, 'Old.m4b'), 'old');
    write(path.join(download, 'New.m4b'), 'new');
    await run({ downloadHistoryId: undefined, cleanupSource: true });
    expect(tree(download)).toEqual({ 'New.m4b': 'new' });
    expect(lastStatus()).toMatchObject({ status: 'failed', errorMessage: expect.stringMatching(/^Not imported: the library folder .* then run the import again\.$/) });
  });

  it('two recordings imported at the same moment do not mix', async () => {
    const second = path.join(root, 'downloads', 'Second');
    write(path.join(download, 'First.mp3'), 'first recording');
    write(path.join(second, 'Second.mp3'), 'second recording');
    const results = await Promise.all([run(), run({ requestId: 'req-2', downloadPath: second })]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(Object.keys(tree(bookDir))).toHaveLength(1);
  });
});

describe('an import that placed nothing', () => {
  it('is not delivered when the library name is taken by something that is no file', async () => {
    fs.mkdirSync(path.join(bookDir, 'Book.mp3'), { recursive: true });
    write(path.join(download, 'Book.mp3'), 'the new recording');

    expect(await run()).toMatchObject({ success: false });

    expect(lastStatus()).toMatchObject({ status: 'failed', errorMessage: expect.stringMatching(/^Held before import: the library folder .*Book\.mp3/) });
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
    expect(tree(bookDir)).toEqual({});
    expect(tree(download)).toEqual({ 'Book.mp3': 'the new recording' });
  });

  it.skipIf(!available)('is delivered when the file there is the same recording with other tags (real ffmpeg)', async () => {
    fs.mkdirSync(download, { recursive: true });
    fs.mkdirSync(bookDir, { recursive: true });
    const source = path.join(download, 'Book.mp3');
    const tone = (hz: number) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=1`, '-c:a', 'libmp3lame'];
    await ffmpeg(['-y', ...tone(440), source]);
    await ffmpeg(['-y', '-i', source, '-c', 'copy', '-metadata', 'title=An older and longer title', path.join(bookDir, 'Book.mp3')]);
    const before = fs.readFileSync(path.join(bookDir, 'Book.mp3'));

    expect(await run()).toMatchObject({ success: true });
    expect(lastStatus()).toMatchObject({ status: 'downloaded' });
    expect(fs.readFileSync(path.join(bookDir, 'Book.mp3')).equals(before)).toBe(true);
    expect(fs.existsSync(source)).toBe(true);
    // The library file is this book's: its name stays the evidence for a later delete
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ filesHash: expect.any(String) }) }));

    // Same length and format, other audio
    await ffmpeg(['-y', ...tone(880), path.join(bookDir, 'Book.mp3')]);
    expect(await run()).toMatchObject({ success: false });
  }, 60_000);
});

describe('Import Anyway on an occupied folder', () => {
  it('files the recording in a folder of its own, and a retry finds that folder again', async () => {
    write(path.join(bookDir, '01.mp3'), 'old one');
    write(path.join(download, '01.mp3'), 'new one!');
    write(path.join(download, '02.mp3'), 'new two!');
    const expected = {
      'Author/Book/01.mp3': 'old one',
      [`Author/Book [${ASIN}]/01.mp3`]: 'new one!',
      [`Author/Book [${ASIN}]/02.mp3`]: 'new two!',
    };

    expect(await run({ separateFolder: true })).toMatchObject({ success: true, targetPath: `${bookDir} [${ASIN}]` });
    expect(tree(media)).toEqual(expected);

    // Interrupted after the first file, then run again
    fs.rmSync(path.join(`${bookDir} [${ASIN}]`, '02.mp3'));
    expect(await run({ separateFolder: true })).toMatchObject({ success: true });
    expect(tree(media)).toEqual(expected);
  });

  it('counts up when the folder with the ASIN is taken too', async () => {
    write(path.join(bookDir, 'Old.mp3'), 'old');
    write(path.join(`${bookDir} [${ASIN}]`, 'Older.mp3'), 'older');
    write(path.join(download, 'New.mp3'), 'new');
    expect(await run({ separateFolder: true })).toMatchObject({ success: true, targetPath: `${bookDir} (2)` });
  });

  it('uses the usual folder once the old recording was removed', async () => {
    write(path.join(bookDir, 'cover.jpg'), 'cover');
    write(path.join(download, 'New.mp3'), 'new');
    expect(await run({ separateFolder: true })).toMatchObject({ success: true, targetPath: bookDir });
  });
});

describe('imports that must keep working', () => {
  it('a retry after an interrupted import: complete, cut-off and missing files', async () => {
    const files = { '01.mp3': 'complete first', '02.mp3': 'complete second', '03.mp3': 'complete third' };
    for (const [name, data] of Object.entries(files)) write(path.join(download, name), data);
    write(path.join(bookDir, '01.mp3'), 'complete first');
    write(path.join(bookDir, '02.mp3'), 'complete se');
    expect(await run()).toMatchObject({ success: true });
    expect(tree(bookDir)).toEqual(files);
  });

  it('the same files again, also after a format rename (.mp4 to .m4b)', async () => {
    write(path.join(download, 'Book.mp4'), 'audio');
    expect(await run()).toMatchObject({ success: true });
    expect(tree(bookDir)).toEqual({ 'Book.m4b': 'audio' });
    expect(await run()).toMatchObject({ success: true });
    expect(tree(bookDir)).toEqual({ 'Book.m4b': 'audio' });
    expect(lastStatus()).toMatchObject({ status: 'downloaded', errorMessage: null });
  });

  it('an import in place, with only some of the files selected', async () => {
    write(path.join(bookDir, '01.mp3'), 'one');
    write(path.join(bookDir, 'bonus.mp3'), 'bonus');
    expect(await run({ downloadPath: bookDir, downloadHistoryId: undefined, cleanupSource: false, selectedFiles: ['01.mp3'] })).toMatchObject({ success: true });
    expect(tree(bookDir)).toEqual({ '01.mp3': 'one', 'bonus.mp3': 'bonus' });
  });

  it('a folder with an ebook, a cover and other non-audio files', async () => {
    write(path.join(bookDir, 'Book.epub'), 'ebook');
    write(path.join(bookDir, 'cover.jpg'), 'cover');
    write(path.join(bookDir, 'metadata.json'), '{}');
    write(path.join(download, 'Book.mp3'), 'audio');
    expect(await run()).toMatchObject({ success: true });
    expect(tree(bookDir)).toEqual({ 'Book.epub': 'ebook', 'Book.mp3': 'audio', 'cover.jpg': 'cover', 'metadata.json': '{}' });
  });

  it('a template that puts several books into one folder on purpose', async () => {
    template = '{author}';
    write(path.join(media, 'Author', 'Another Book.mp3'), 'another book');
    write(path.join(download, 'Book.mp3'), 'audio');
    expect(await run()).toMatchObject({ success: true });
    expect(tree(media)).toEqual({ 'Author/Another Book.mp3': 'another book', 'Author/Book.mp3': 'audio' });
  });
});
