/**
 * Component: Library Editor (the shelves of the Audiobookshelf settings)
 * Documentation: documentation/settings-pages.md
 *
 * One card per Audiobookshelf library: enabled or not, its Audible stores, audience and media path.
 */

import { Input } from '@/components/ui/Input';
import { Settings, ABSLibrary, Shelf, ShelfAudience } from '../../lib/types';
import { AUDIBLE_REGIONS } from '@/lib/types/audible';
import { languageForRegions, normalizeShelfRegions } from '@/lib/utils/shelf-regions';

interface ShelfEditorProps {
  settings: Settings;
  onChange: (settings: Settings) => void;
  /** The server's libraries; empty until the connection test passed */
  libraries: ABSLibrary[];
}

const SHELF_AUDIENCES: { value: ShelfAudience; label: string }[] = [
  { value: 'adult', label: 'Adult' },
  { value: 'teen', label: 'Teen' },
  { value: 'kids', label: 'Kids' },
];

/** The settings with each library's current name, which messages show while the server doesn't answer */
export function withLibraryNames(settings: Settings, libraries: ABSLibrary[]): Settings {
  const { shelves } = settings.audiobookshelf;
  if (!shelves || libraries.length === 0) return settings;
  return {
    ...settings,
    audiobookshelf: {
      ...settings.audiobookshelf,
      shelves: shelves.map((s) => {
        const name = libraries.find((lib) => lib.id === s.libraryId)?.name;
        return name ? { ...s, name } : s;
      }),
    },
  };
}

export function ShelfEditor({ settings, onChange, libraries }: ShelfEditorProps) {
  const shelves = settings.audiobookshelf.shelves || [];

  // A shelf searches a set of Audible stores; its home store (the first one)
  // implies the routing language (1:1), so the store set also sets the language.
  const withRegions = (shelf: Shelf, regions: string[]): Shelf => {
    const normalized = normalizeShelfRegions(regions);
    return { ...shelf, regions: normalized, region: normalized[0] ?? '', language: languageForRegions(normalized) };
  };

  // Persist a new shelf set, keeping exactly one primary and the legacy mirrors in
  // sync. The connection flag (onValidationChange) belongs to the URL, the token and the
  // test; whether every shelf is complete is read from the settings (shelvesIncomplete).
  const applyShelves = (next: Shelf[]) => {
    let primarySeen = false;
    const normalized = next.map((s) => {
      const isPrimary = !!s.isPrimary && !primarySeen;
      if (isPrimary) primarySeen = true;
      return { ...s, isPrimary };
    });
    if (!primarySeen && normalized.length > 0) normalized[0].isPrimary = true;

    const primary = normalized.find((s) => s.isPrimary) || normalized[0];
    onChange({
      ...settings,
      audiobookshelf: {
        ...settings.audiobookshelf,
        shelves: normalized,
        libraryIds: normalized.map((s) => s.libraryId),
        libraryId: primary?.libraryId || '',
      },
    });
  };

  const handleLibraryToggle = (libraryId: string, checked: boolean) => {
    if (checked) {
      if (shelves.some((s) => s.libraryId === libraryId)) return;
      const region = settings.audibleRegion || 'us';
      applyShelves([
        ...shelves,
        withRegions(
          { libraryId, region, regions: [], language: '', audience: '', mediaPath: '', isPrimary: shelves.length === 0 },
          [region],
        ),
      ]);
    } else {
      applyShelves(shelves.filter((s) => s.libraryId !== libraryId));
    }
  };

  const handleShelfField = (libraryId: string, patch: Partial<Shelf>) => {
    applyShelves(shelves.map((s) => (s.libraryId === libraryId ? { ...s, ...patch } : s)));
  };

  // Toggle one store in a shelf's set. A new store goes to the end, so the home store (the first) and
  // with it the shelf's language stay as they are; handleHomeStore changes them.
  const handleRegionToggle = (libraryId: string, region: string, enabled: boolean) => {
    applyShelves(
      shelves.map((s) => {
        if (s.libraryId !== libraryId) return s;
        const current = normalizeShelfRegions(s.regions, s.region);
        const others = current.filter((r) => r !== region);
        return withRegions(s, enabled ? [...others, region] : others);
      }),
    );
  };

  const handleHomeStore = (libraryId: string, region: string) => {
    applyShelves(
      shelves.map((s) => {
        if (s.libraryId !== libraryId) return s;
        const others = normalizeShelfRegions(s.regions, s.region).filter((r) => r !== region);
        return withRegions(s, [region, ...others]);
      }),
    );
  };

  const handleSetPrimary = (libraryId: string) => {
    applyShelves(shelves.map((s) => ({ ...s, isPrimary: s.libraryId === libraryId })));
  };

  // A shelf whose library is missing from the loaded list (deleted, or another server) stays visible,
  // so it can be unticked
  const listedLibraries = [
    ...libraries,
    ...shelves
      .filter((s) => !libraries.some((lib) => lib.id === s.libraryId))
      .map((s) => ({ id: s.libraryId, name: s.name ? `${s.name} (not on this server)` : `Unknown library (${s.libraryId})` })),
  ];

  const fieldClass =
    'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500';
  const subLabelClass = 'block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1';

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
        Audiobook Libraries
      </label>
      {libraries.length > 0 ? (
        <div className="space-y-3">
          {listedLibraries.map((lib) => {
            const shelf = shelves.find((s) => s.libraryId === lib.id);
            return (
              <div
                key={lib.id}
                className="rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 p-3"
              >
                <label className="flex items-center gap-2 cursor-pointer text-gray-900 dark:text-gray-100">
                  <input
                    type="checkbox"
                    checked={!!shelf}
                    onChange={(e) => handleLibraryToggle(lib.id, e.target.checked)}
                    className="rounded border-gray-300 dark:border-gray-600"
                  />
                  <span className="font-medium">{lib.name}</span>
                </label>

                {shelf && (
                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
                    <div className="sm:col-span-2">
                      <span className={subLabelClass}>Audible stores</span>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {Object.values(AUDIBLE_REGIONS).map((r) => {
                          const regions = normalizeShelfRegions(shelf.regions, shelf.region);
                          const checked = regions.includes(r.code);
                          const foreign = !!shelf.language && r.language !== shelf.language && !checked;
                          return (
                            <label
                              key={r.code}
                              className={`flex items-center gap-1 text-sm cursor-pointer ${foreign ? 'text-gray-600 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}
                            >
                              <input
                                type="checkbox"
                                aria-label={`${r.name} store${foreign ? `, other language (${r.language})` : ''}`}
                                checked={checked}
                                onChange={(e) => handleRegionToggle(lib.id, r.code, e.target.checked)}
                                className="rounded border-gray-300 dark:border-gray-600"
                              />
                              <span>{r.name}{foreign && ` (${r.language})`}</span>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                        Language: <span className="font-medium">{shelf.language || '—'}</span>
                        {shelf.language && normalizeShelfRegions(shelf.regions, shelf.region).some((c) => AUDIBLE_REGIONS[c].language !== shelf.language)
                          ? ' · mixed languages: search results from other-language stores will not route here'
                          : ''}
                      </p>
                    </div>
                    {normalizeShelfRegions(shelf.regions, shelf.region).length > 1 && (
                      <div>
                        <label htmlFor={`home-store-${lib.id}`} className={subLabelClass}>
                          Home store (searched first, sets the language)
                        </label>
                        <select
                          id={`home-store-${lib.id}`}
                          value={normalizeShelfRegions(shelf.regions, shelf.region)[0]}
                          onChange={(e) => handleHomeStore(lib.id, e.target.value)}
                          className={fieldClass}
                        >
                          {normalizeShelfRegions(shelf.regions, shelf.region).map((code) => (
                            <option key={code} value={code}>
                              {AUDIBLE_REGIONS[code].name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label htmlFor={`audience-${lib.id}`} className={subLabelClass}>Audience</label>
                      <select
                        id={`audience-${lib.id}`}
                        value={shelf.audience}
                        onChange={(e) =>
                          handleShelfField(lib.id, { audience: e.target.value as ShelfAudience })
                        }
                        className={fieldClass}
                      >
                        {!shelf.audience && <option value="" disabled>Select an audience…</option>}
                        {SHELF_AUDIENCES.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                      {!shelf.audience && (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                          Needed to save. It decides which books may be filed here.
                        </p>
                      )}
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor={`media-path-${lib.id}`} className={subLabelClass}>Media output path</label>
                      <Input
                        id={`media-path-${lib.id}`}
                        type="text"
                        value={shelf.mediaPath}
                        onChange={(e) => handleShelfField(lib.id, { mediaPath: e.target.value })}
                        placeholder="/data/media/audio/audiobooks"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="flex items-center gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
                        <input
                          type="radio"
                          name="abs-primary-shelf"
                          checked={!!shelf.isPrimary}
                          onChange={() => handleSetPrimary(lib.id)}
                        />
                        <span>Primary (search default until a library is picked)</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-sm text-gray-500 dark:text-gray-400 py-2">
          Test your connection to load libraries.
        </div>
      )}
      <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
        Enable each library you use and choose its Audible stores, its audience and where downloads are filed.
        The home store sets its language.
        Ownership is detected across all enabled libraries.
      </p>
    </div>
  );
}
