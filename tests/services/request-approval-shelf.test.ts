/**
 * Component: Request Approval Library Tests (approving a request no shelf matched)
 * Documentation: documentation/admin-features/request-approval.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';

const prismaMock = createPrismaMock();
const getShelves = vi.hoisted(() => vi.fn());
const lookUp = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: prismaMock }));
vi.mock('@/lib/services/config.service', () => ({ getConfigService: () => ({ getShelves }) }));
vi.mock('@/lib/services/request-book-details', () => ({ lookUpBookDetails: lookUp }));

const { awaitsShelfChoice, resolveApprovalShelf } = await import('@/lib/services/request-approval-shelf');

const shelf = (libraryId: string, language: string, audience: string) =>
  ({ libraryId, language, audience, region: language, regions: [language], mediaPath: `/m/${libraryId}`, isPrimary: libraryId === 'en-lib' }) as never;
const SHELVES = [shelf('en-lib', 'en', 'adult'), shelf('kids-lib', 'de', 'kids')];
const request = (over: object = {}, book: object = {}) => ({
  type: 'audiobook', ...over,
  audiobook: { id: 'ab-1', title: 'Livre', audibleAsin: 'B0APPROVE1', shelfLibraryId: null, shelfMediaPath: null, ...book },
});

beforeEach(() => {
  vi.clearAllMocks();
  getShelves.mockResolvedValue(SHELVES);
  lookUp.mockResolvedValue({ language: 'french', primaryGenres: [] });
});

describe('awaitsShelfChoice', () => {
  it('only for an audiobook without a configured library, with several of them', () => {
    expect(awaitsShelfChoice(request(), SHELVES)).toBe(true);
    expect(awaitsShelfChoice(request({}, { shelfLibraryId: 'gone' }), SHELVES)).toBe(true);
    expect(awaitsShelfChoice(request({}, { shelfLibraryId: 'en-lib' }), SHELVES)).toBe(false);
    expect(awaitsShelfChoice(request({ type: 'ebook' }), SHELVES)).toBe(false);
    expect(awaitsShelfChoice(request({ accessRequest: true }), SHELVES)).toBe(false);
    expect(awaitsShelfChoice(request(), [SHELVES[0]])).toBe(false);
    expect(awaitsShelfChoice(request(), [])).toBe(false);
  });
});

describe('resolveApprovalShelf', () => {
  it('refuses without a choice while no library matches, and writes nothing', async () => {
    expect(await resolveApprovalShelf(request(), {})).toMatchObject({ ok: false, code: 'shelf_required' });
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
  });

  it('saves the chosen library only when asked to', async () => {
    const result = await resolveApprovalShelf(request(), { shelfLibraryId: 'en-lib' });
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
    if (!result.ok) throw new Error('refused');
    await result.save();
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith({ where: { id: 'ab-1' }, data: { shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en-lib' } });
  });

  it('takes the matching library when the lookup works this time', async () => {
    lookUp.mockResolvedValue({ language: 'english', primaryGenres: [] });
    const result = await resolveApprovalShelf(request(), {});
    if (!result.ok) throw new Error('refused');
    await result.save();
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ shelfLibraryId: 'en-lib' }) }));
  });

  it('a kids library needs the force', async () => {
    expect(await resolveApprovalShelf(request(), { shelfLibraryId: 'kids-lib' })).toMatchObject({ ok: false, code: 'unsafe_shelf' });
    expect(await resolveApprovalShelf(request(), { shelfLibraryId: 'kids-lib', forceShelfOverride: true })).toMatchObject({ ok: true });
  });

  it('changes the library of a book that has one, with the same audience check', async () => {
    const saved = request({}, { shelfLibraryId: 'kids-lib' });
    const result = await resolveApprovalShelf(saved, { shelfLibraryId: 'en-lib' });
    if (!result.ok) throw new Error('refused');
    await result.save();
    expect(prismaMock.audiobook.update).toHaveBeenCalledWith({ where: { id: 'ab-1' }, data: { shelfLibraryId: 'en-lib', shelfMediaPath: '/m/en-lib' } });
    expect(await resolveApprovalShelf(request({}, { shelfLibraryId: 'en-lib' }), { shelfLibraryId: 'kids-lib' })).toMatchObject({ ok: false, code: 'unsafe_shelf' });
  });

  it.each([[{}], [{ shelfLibraryId: 'en-lib' }], [{ shelfLibraryId: 'gone' }]])('leaves the saved library alone without a change (%j), without a lookup', async (choice) => {
    const result = await resolveApprovalShelf(request({}, { shelfLibraryId: 'en-lib' }), choice);
    if (!result.ok) throw new Error('refused');
    await result.save();
    expect(lookUp).not.toHaveBeenCalled();
    expect(prismaMock.audiobook.update).not.toHaveBeenCalled();
  });
});
