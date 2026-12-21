/**
 * Component: Cover of an import's own files Tests
 * Documentation: documentation/phase3/file-organization.md
 */

import { describe, expect, it } from 'vitest';
import { coverOfSelection } from '@/lib/utils/selection-cover';

describe('coverOfSelection', () => {
  it('a selection of every audio file keeps the cover', () => {
    expect(coverOfSelection(['cover.jpg'], ['a.mp3', 'b.mp3'], ['a.mp3', 'b.mp3'])).toBe('cover.jpg');
    expect(coverOfSelection(['Scans/cover.jpg'], ['a.mp3'], ['a.mp3'])).toBe('Scans/cover.jpg');
  });

  it('never takes the cover of a neighbouring book', () => {
    const audio = ['Loose.m4b', 'Other Book/Other.m4b'];
    expect(coverOfSelection(['Other Book/cover.jpg'], audio, ['Loose.m4b'])).toBeUndefined();
    expect(coverOfSelection(['cover.jpg', 'Scans/cover.jpg'], audio, ['Loose.m4b'])).toBeUndefined();
  });

  it('finds the own cover among several, whatever their order', () => {
    const audio = ['Mine/CD1/1.mp3', 'Mine/CD2/2.mp3', 'Other/Other.m4b'];
    expect(coverOfSelection(['Mine/cover.jpg', 'Other/cover.jpg'], audio, ['Mine/CD1/1.mp3', 'Mine/CD2/2.mp3'])).toBe('Mine/cover.jpg');
  });
});
