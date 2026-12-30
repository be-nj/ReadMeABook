# PRD: Multi-Library Support

> Proposal for upstream ReadMeABook. Naming note: this document introduces the
> term **Shelf** for the new routing concept for clarity; the final name is open
> and should follow maintainer preference (it may stay "library").

## Problem

RMAB binds to a **single** Audiobookshelf library via the scalar config
`audiobookshelf.library_id`, and to a single Audible store via the scalar
`audible.region`. Users who organise their collection across several libraries
(e.g. English, German, Children's) hit two problems:

1. **False "not owned"**: ownership/dedup (BookDate, browse "hide owned",
   watched-list skips) only sees the one synced library, so books owned in the
   other libraries are suggested as if missing.
2. **No place to put a request**: a download imports to one `media_dir`, so a
   request can't be filed into the correct library, and non-English content
   can't even be found because `region` (which drives search language,
   scraping, ranking and ebook language) is global.

## Goals

- Sync **multiple** ABS libraries into the owned cache; ownership becomes the
  **union** across them.
- Route a request to the **correct** library by language and audience, with a
  manual override.
- Support multiple Audible **regions** so non-English content is findable.
- **Zero-friction backward compatibility**: existing single-library installs
  keep working with no user action.

## Non-goals

- Arbitrary rule-based routing engine (see ADR-0001 — a typed two-axis model is
  deliberate).
- Fanning every search across all Shelves and merging (see ADR-0002 and its
  amendment — search is one Shelf per query, over that Shelf's region set).
- Changing how the matcher compares books: it is already ASIN-global. It only
  leaves out rows of libraries that are no longer enabled.

## Concept

A **Shelf** is a request destination + owned-source, defined by a **Language**
and an ordered **Audience** tier (`kids` < `teen` < `adult`, extensible), bound
to one ABS library and one media output path. The occupied (Language × Audience)
cells form a sparse matrix.

- **Owned** = union of all Shelves. `plex_library` rows of a library that was
  turned off stay (delivered requests keep their link, turning it on again
  restores everything) but do not count: `ownedRows()` in
  `src/lib/services/owned-libraries.ts`. Plex, or no library set up = every row counts.
- **Search** is scoped to **one Shelf** per query and fans out over that
  Shelf's Audible **region set** (`regions`, home store first — e.g. en:
  `us`+`uk`, de: `de`); defaults to the **Primary Shelf** until the user picks
  one (ADR-0002 amendment, 2026-10-16). Results carry their `region`.
  (BookDate may cover all languages by rotating regions over time.)
- **Saved shelf of a book:** `audiobooks.shelf_library_id` decides;
  `shelf_media_path` identifies the shelf only when no id was saved. Imports use the shelf's current media path (`importShelfOf`,
  `src/lib/services/request-shelf.ts`). The shelf is written only once a request
  is accepted.
- **Release searches** take runtime and language (stop words, Anna's Archive) from
  the book's own shelf or store (`src/lib/services/book-search-context.ts`).
- **Region set helpers:** `src/lib/utils/shelf-regions.ts`; shelf list for
  the UI: `GET /api/shelves` (`src/lib/services/shelf-labels.ts`).
- **Routing** of a request: auto-*suggest* from `language` (reliable) +
  audience (best-guess); always overridable in the request dialog.
  Audience comes from Audible's **top-level categories** only (`primaryGenres`,
  exact names per store language in `shelf-router.ts`): sub-categories such as
  "Children's Health" hold adult books about children. Top-level categories that
  disagree take the oldest tier; an unknown name counts as adult.
  Audience falls back **upward** to the next more-adult tier when its exact tier
  has no Shelf (never younger — the safe direction); Language has **no**
  fallback.
- **No Shelf matches** (several Shelves; other language, only younger Shelves, or
  the lookup failed): the dialog asks for a Shelf. A request without the dialog
  (API token, Discord, shelf sync, watched lists, BookDate) waits in
  `awaiting_approval`, also for auto-approved users, until an admin approves it
  with a library ([request-approval.md](../admin-features/request-approval.md)).
  Bulk Import refuses the row, Manual Import asks. One Shelf: every book goes there.
- **Saved Shelf and new requests:** a kids or teen Shelf saved on a book is used for a
  new request only when it suits the book's audience (`recheckSaved`); an open
  request keeps its Shelf.
- **Open request without a Shelf** (made before the Shelves were set up): routed at
  import; none matches = the import stops with `No library chosen: …`. Picking a
  release for one waits for an admin when none matches.
- **Ebook of a book without a saved Shelf:** goes to the library that holds the
  audiobook (`holding-shelf.ts`), else by language, else to `media_dir`.
- **Settings can't be read:** `getShelves()` throws. A request reports the error, an
  import is retried; nothing is filed into `media_dir` by default.
- **Audience unknown** (Audible unreachable or no categories): a kids or teen Shelf
  needs an admin's Force; the message says the audience is unknown.
  Wording (`lib/constants/audience.ts`): who the book and the library are for,
  then what to do (another library, or an admin confirms "File it here anyway").
- **Shelf removed while a request is open:** the import stops with
  `Library not set up any more: …` instead of filing into the old folder
  ([file-organization.md](../phase3/file-organization.md)); ebooks still go beside
  their audiobook.

See `CONTEXT.md` for the full glossary and `docs/adr/` for the two load-bearing
decisions.

## Backward compatibility

- `audiobookshelf.library_id` (scalar) + `audible.region` (scalar) + `media_dir`
  are migrated transparently into a single **Shelf** marked primary. One Shelf ==
  today's behaviour exactly.
- No migration seeds that first Shelf: `ConfigurationService.getShelves()` derives
  it when the settings are read (`src/lib/utils/shelf-config.ts`), and the first
  save of the Library settings stores it in `audiobookshelf.shelves`. No user
  action required; existing tests stay green.

## Delivery (stacked, independently mergeable PRs)

1. **Multi-library owned sync (read-side).** `library_id` → list; sync all;
   rows tagged with `plex_library_id`; ownership union. Small, additive, fixes
   the false-"not owned" bug for any multi-library user. No region change.
2. **Region per Language / multi-region search (ADR-0002).** Every Shelf has
   its own Audible stores (`regions`, home store first; it sets the language). A
   search asks the stores of one Shelf in parallel; `audible.region` is the fallback.
3. **Shelf routing for requests (write-side).** Routing as a pure function;
   request-dialog override; per-Shelf media path + ABS scan trigger.

## Open questions

- Final naming (Shelf vs library vs other) — maintainer's call.
- BookDate region-rotation cadence.
