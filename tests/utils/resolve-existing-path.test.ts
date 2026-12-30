/**
 * Component: Resolve Existing Path Tests (real filesystem)
 * Documentation: documentation/phase3/file-organization.md
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveExistingPath } from '@/lib/utils/resolve-existing-path';

let downloads: string;
const at = (name: string) => `${downloads}/${name}`;
const make = (...names: string[]) => names.forEach((name) => fs.mkdirSync(at(name)));

beforeEach(() => {
  downloads = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rmab-resolve-')));
});
afterEach(() => {
  fs.rmSync(downloads, { recursive: true, force: true });
});

describe('resolveExistingPath', () => {
  it('returns a path that exists, also beside a similar name', async () => {
    make('Book ', 'Book');
    expect(await resolveExistingPath(at('Book '))).toBe(at('Book '));
  });

  it.each([
    ['a trailing space', 'Book ', 'Book'],
    ['trailing dots', 'Book...', 'Book'],
    ['only some of them dropped', 'Book. ', 'Book.'],
  ])('finds the entry the filesystem made of a name with %s', async (_label, reported, onDisk) => {
    make('Other', onDisk);
    expect(await resolveExistingPath(at(reported))).toBe(at(onDisk));
  });

  it.each([
    ['a name without a trailing space or dot', 'Example', ['Example.']],
    ['another spelling', 'Example.', ['example']],
    ['several candidates', 'Example. ', ['Example', 'Example.']],
    ['a name of dots only', '...', ['Example']],
    ['nothing similar', 'Example ', ['Other']],
  ])('never takes another download: %s', async (_label, reported, onDisk) => {
    make(...onDisk);
    expect(await resolveExistingPath(at(reported))).toBe(at(reported));
  });
});
