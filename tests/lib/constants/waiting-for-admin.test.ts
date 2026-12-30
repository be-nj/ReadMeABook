/**
 * Component: Waiting-for-Admin Texts Tests
 * Documentation: documentation/phase3/file-organization.md
 */

import { describe, expect, it } from 'vitest';
import { EDITION_HELD_PREFIX, FOLDER_HELD_PREFIX } from '@/lib/constants/edition-check';
import { waitingForAdminText } from '@/lib/constants/waiting-for-admin';

describe('waitingForAdminText', () => {
  it('tells a taken folder from a doubtful recording', () => {
    expect(waitingForAdminText(`${FOLDER_HELD_PREFIX} "Author/Book" already holds audio`)).toContain('already has another recording');
    expect(waitingForAdminText(`${EDITION_HELD_PREFIX} the running time differs`)).toContain('may be another recording');
  });

  it('leaves other messages alone', () => {
    expect(waitingForAdminText('Download failed')).toBeNull();
    expect(waitingForAdminText(null)).toBeNull();
  });
});
