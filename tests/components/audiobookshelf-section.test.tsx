/**
 * Component: Admin Settings — AudiobookshelfSection (shelves UI)
 * Documentation: documentation/settings-pages.md
 *
 * Verifies the per-library shelf rows: enabling a library adds a shelf, the
 * region/audience/media-path fields edit that shelf, region selection derives
 * the routing language, and the primary radio keeps exactly one primary.
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AudiobookshelfSection } from '@/app/admin/settings/tabs/LibraryTab/AudiobookshelfSection';
import { AUDIBLE_REGIONS } from '@/lib/types/audible';
import type { Settings, Shelf, ABSLibrary } from '@/app/admin/settings/lib/types';

const LIBRARIES: ABSLibrary[] = [
  { id: 'de-lib', name: 'Hörbücher', type: 'book', itemCount: 100 },
  { id: 'en-lib', name: 'Audiobooks', type: 'book', itemCount: 50 },
  { id: 'kids-lib', name: 'Kinder', type: 'book', itemCount: 20 },
];

// Minimal Settings — the component only reads settings.audiobookshelf + audibleRegion.
function makeSettings(shelves: Shelf[]): Settings {
  return {
    audibleRegion: 'us',
    audiobookshelf: {
      serverUrl: 'http://abs',
      apiToken: 'token',
      shelves,
      libraryIds: shelves.map((s) => s.libraryId),
      libraryId: shelves.find((s) => s.isPrimary)?.libraryId || shelves[0]?.libraryId || '',
      triggerScanAfterImport: false,
    },
  } as unknown as Settings;
}

function renderSection(shelves: Shelf[]) {
  const onChange = vi.fn();
  const onValidationChange = vi.fn();
  render(
    <AudiobookshelfSection
      settings={makeSettings(shelves)}
      onChange={onChange}
      onValidationChange={onValidationChange}
      libraries={LIBRARIES}
      testing={false}
      testResult={null}
      onTestConnection={vi.fn()}
    />
  );
  // The shelves that onChange was last called with.
  const lastShelves = (): Shelf[] => {
    const last = onChange.mock.calls.at(-1)?.[0] as Settings | undefined;
    return last?.audiobookshelf.shelves ?? [];
  };
  return { onChange, onValidationChange, lastShelves };
}

// The row container for a given library, located by its name.
function rowFor(libName: string): HTMLElement {
  const label = screen.getByText(libName);
  return label.closest('div.rounded-lg') as HTMLElement;
}

describe('AudiobookshelfSection — shelves', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders a row per library and only enabled shelves expand their fields', () => {
    renderSection([
      { libraryId: 'de-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m/de', isPrimary: true },
    ]);

    // Three library checkboxes, one checked.
    const checkboxes = screen.getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).type === 'checkbox');
    // 3 library checkboxes + one store checkbox per Audible region of the enabled shelf +
    // "trigger scan", the Audible language filter and the requester tags
    expect(checkboxes).toHaveLength(3 + Object.keys(AUDIBLE_REGIONS).length + 3);

    // The enabled de-lib row shows its fields; en-lib (disabled) does not.
    const deRow = rowFor('Hörbücher');
    expect(within(deRow).getByText('Media output path')).toBeInTheDocument();
    expect((within(deRow).getByDisplayValue('/m/de') as HTMLInputElement)).toBeInTheDocument();

    const enRow = rowFor('Audiobooks');
    expect(within(enRow).queryByText('Media output path')).not.toBeInTheDocument();
  });

  it('enabling a library adds a shelf with the global audible region and no audience', () => {
    const { onChange, lastShelves } = renderSection([]);

    const enRow = rowFor('Audiobooks');
    const checkbox = within(enRow).getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(checkbox);

    expect(onChange).toHaveBeenCalled();
    const shelves = lastShelves();
    expect(shelves).toHaveLength(1);
    expect(shelves[0]).toMatchObject({
      libraryId: 'en-lib',
      region: 'us', // global audibleRegion
      regions: ['us'],
      language: 'en', // derived from the home store
      audience: '', // the admin chooses it: a kids library must not pass as an adult one
      isPrimary: true, // first shelf becomes primary
    });
  });

  it('asks for the audience of a new library', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'kids-lib', region: 'us', regions: ['us'], language: 'en', audience: '', mediaPath: '/m', isPrimary: true },
    ]);
    const row = within(rowFor('Kinder'));
    expect(row.getByText(/Needed to save/)).toBeInTheDocument();
    fireEvent.change(row.getByDisplayValue('Select an audience…'), { target: { value: 'kids' } });
    expect(lastShelves()[0].audience).toBe('kids');
  });

  it('adding a store listed after the home store keeps it', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'us', regions: ['us'], language: 'en', audience: 'adult', mediaPath: '/m', isPrimary: true },
    ]);

    fireEvent.click(within(rowFor('Hörbücher')).getByLabelText(/^Germany store/));
    const shelf = lastShelves().find((s) => s.libraryId === 'de-lib')!;
    expect(shelf.regions).toEqual(['us', 'de']);
    expect(shelf.region).toBe('us');
    expect(shelf.language).toBe('en');
  });

  it.each([
    ['de', 'United States store', ['de', 'us'], 'de'],
    ['uk', 'United States store', ['uk', 'us'], 'en'],
  ])('ticking a store listed before the home store %s does not replace it', (home, store, regions, language) => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: home, regions: [home], language, audience: 'adult', mediaPath: '/m', isPrimary: true },
    ]);
    fireEvent.click(within(rowFor('Hörbücher')).getByLabelText(new RegExp(`^${store}`)));
    expect(lastShelves()[0]).toMatchObject({ regions, region: home, language });
  });

  it('the home store can be chosen among the ticked ones and sets the language', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'us', regions: ['us', 'uk', 'de'], language: 'en', audience: 'adult', mediaPath: '/m', isPrimary: true },
    ]);
    const select = within(rowFor('Hörbücher')).getByLabelText(/^Home store/) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['us', 'uk', 'de']);
    fireEvent.change(select, { target: { value: 'de' } });
    expect(lastShelves()[0]).toMatchObject({ regions: ['de', 'us', 'uk'], region: 'de', language: 'de' });
  });

  it('a shelf with one store has no home store to choose', () => {
    renderSection([{ libraryId: 'de-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m', isPrimary: true }]);
    expect(screen.queryByLabelText(/^Home store/)).not.toBeInTheDocument();
  });

  it('removing the home store promotes the next one and derives the routing language', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'us', regions: ['us', 'de'], language: 'en', audience: 'adult', mediaPath: '/m', isPrimary: true },
    ]);

    fireEvent.click(within(rowFor('Hörbücher')).getByLabelText(/^United States store/));
    const shelf = lastShelves().find((s) => s.libraryId === 'de-lib')!;
    expect(shelf.regions).toEqual(['de']);
    expect(shelf.region).toBe('de');
    expect(shelf.language).toBe('de');
  });

  it('adding a second store of the same language keeps the home store', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'en-lib', region: 'us', regions: ['us'], language: 'en', audience: 'adult', mediaPath: '/m', isPrimary: true },
    ]);

    const enRow = rowFor('Audiobooks');
    fireEvent.click(within(enRow).getByLabelText('United Kingdom store'));
    const shelf = lastShelves().find((s) => s.libraryId === 'en-lib')!;
    expect(shelf.regions).toEqual(['us', 'uk']);
    expect(shelf.region).toBe('us');
    expect(shelf.language).toBe('en');
  });

  it('editing the media path updates only that shelf', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'de', language: 'de', audience: 'adult', mediaPath: '', isPrimary: true },
    ]);

    const deRow = rowFor('Hörbücher');
    const pathInput = within(deRow).getByPlaceholderText('/data/media/audio/audiobooks') as HTMLInputElement;
    fireEvent.change(pathInput, { target: { value: '/data/media/audio/audiobooks' } });

    expect(lastShelves().find((s) => s.libraryId === 'de-lib')!.mediaPath).toBe('/data/media/audio/audiobooks');
  });

  it('selecting primary on one shelf clears it on the others', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'de', language: 'de', audience: 'adult', mediaPath: '/m/de', isPrimary: true },
      { libraryId: 'en-lib', region: 'us', language: 'en', audience: 'adult', mediaPath: '/m/en', isPrimary: false },
    ]);

    const enRow = rowFor('Audiobooks');
    const radio = within(enRow).getByRole('radio') as HTMLInputElement;
    fireEvent.click(radio);

    const shelves = lastShelves();
    expect(shelves.filter((s) => s.isPrimary)).toHaveLength(1);
    expect(shelves.find((s) => s.libraryId === 'en-lib')!.isPrimary).toBe(true);
    expect(shelves.find((s) => s.libraryId === 'de-lib')!.isPrimary).toBe(false);
  });

  it('audience and path are labelled, and a store of another language says so in the text', () => {
    renderSection([{ libraryId: 'de-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m', isPrimary: true }]);
    const row = within(rowFor('Hörbücher'));
    expect(row.getByLabelText('Audience')).toHaveValue('adult');
    expect(row.getByLabelText('Media output path')).toHaveValue('/m');
    expect(row.getByText('United States (en)')).toBeInTheDocument();
    expect(row.getByRole('checkbox', { name: 'United States store, other language (en)' })).not.toBeChecked();
    expect(row.getByText('Germany')).toBeInTheDocument();
  });

  it('speaks of libraries; "shelf" stays for reading lists (shelf sync)', () => {
    renderSection([{ libraryId: 'de-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m', isPrimary: true }]);
    expect(document.body.textContent).not.toMatch(/\bshel(f|ves)\b(?! sync)/i);
    expect(document.querySelector('[title*="shelf"]')).toBeNull();
  });

  it('editing a shelf does not touch the connection test result', () => {
    const { onValidationChange } = renderSection([
      { libraryId: 'de-lib', region: 'de', language: 'de', audience: 'adult', mediaPath: '', isPrimary: true },
    ]);
    fireEvent.change(within(rowFor('Hörbücher')).getByDisplayValue('Adult'), { target: { value: 'kids' } });
    expect(onValidationChange).not.toHaveBeenCalled();
  });

  it('stores the library names with any edit, and keeps the one of a missing library', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m/de', isPrimary: true, name: 'Old name' },
      { libraryId: 'gone-lib', region: 'de', regions: ['de'], language: 'de', audience: 'adult', mediaPath: '/m/gone', isPrimary: false, name: 'Attic' },
    ]);
    expect(rowFor('Attic (not on this server)')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Trigger library scan/));
    expect(lastShelves().map((s) => s.name)).toEqual(['Hörbücher', 'Attic']);
  });

  it('shows a shelf whose library is not in the loaded list, so it can be unticked', () => {
    const { lastShelves } = renderSection([
      { libraryId: 'de-lib', region: 'de', language: 'de', audience: 'adult', mediaPath: '/m/de', isPrimary: true },
      { libraryId: 'gone-lib', region: 'de', language: 'de', audience: 'adult', mediaPath: '/m/gone', isPrimary: false },
    ]);
    const row = rowFor('Unknown library (gone-lib)');
    fireEvent.click(within(row).getAllByRole('checkbox')[0]);
    expect(lastShelves().map((s) => s.libraryId)).toEqual(['de-lib']);
  });
});
