/**
 * Component: Shelf Router
 * Documentation: documentation/features/multi-library-prd.md
 *
 * Pure routing logic: given a book's metadata and the configured shelves, decide
 * which shelf a request should be filed into. No I/O — easy to unit-test; the
 * caller loads shelves and applies the result.
 *
 * Rules (see ADR-0001 / CONTEXT.md):
 *  - Language must match a shelf. No cross-language fallback — a book whose
 *    language matches no shelf returns null (the dialog asks for a shelf; without one the request waits for an admin).
 *  - Audience falls back *upward* only (kids < teen < adult): a book is never
 *    placed into a shelf for a younger audience than its own tier. If only
 *    younger shelves exist for the language, returns null (unsafe → manual).
 *  - Among equally-good candidates, the primary shelf wins, else the first. The primary shelf is no fallback.
 */

import type { Shelf, ShelfAudience } from '@/lib/services/config.service';
import { AUDIBLE_REGIONS, type AudibleRegion } from '@/lib/types/audible';

const AUDIENCE_ORDER: Record<ShelfAudience, number> = { kids: 0, teen: 1, adult: 2 };

/**
 * Whether filing a book of `bookAudience` into a shelf of `shelfAudience` is a
 * downgrade — i.e. the shelf targets a *younger* audience than the book (e.g. an
 * adult title into a kids shelf). Used to gate manual overrides (admin-only with
 * a forced confirm). Same-tier or upward (kids book → adult shelf) is fine.
 */
export function isAudienceDowngrade(bookAudience: ShelfAudience, shelfAudience: ShelfAudience): boolean {
  return AUDIENCE_ORDER[shelfAudience] < AUDIENCE_ORDER[bookAudience];
}

/**
 * The language a shelf routes for. Prefer its explicit language, but fall back
 * to the language implied by its Audible region (region → language is 1:1), so a
 * shelf configured by region alone (e.g. an older config where `language` was
 * never populated) still matches books in that language.
 */
function shelfLanguage(shelf: Shelf): string {
  if (shelf.language) return normalizeLanguage(shelf.language);
  const regionLang = AUDIBLE_REGIONS[shelf.region as AudibleRegion]?.language;
  return regionLang ? normalizeLanguage(regionLang) : '';
}

export interface RoutableBook {
  language?: string | null;
  /** Top-level Audible categories (AudibleAudiobook.primaryGenres), never the sub-categories */
  primaryGenres?: string[] | null;
}

/**
 * Normalise a free-form language value (e.g. 'English', 'deutsch', 'de') to a
 * lowercase language code, or '' if unknown.
 */
export function normalizeLanguage(raw?: string | null): string {
  if (!raw) return '';
  // 'de-DE', 'en_US': the region part does not matter
  const v = raw.trim().toLowerCase().split(/[-_]/)[0].trim();
  if (!v) return '';
  if (v === 'en' || v.startsWith('eng')) return 'en';
  if (v === 'de' || v.startsWith('deu') || v.startsWith('ger')) return 'de';
  if (v === 'es' || v.startsWith('spa') || v.startsWith('esp')) return 'es';
  if (v === 'fr' || v.startsWith('fre') || v.startsWith('fra')) return 'fr';
  if (v === 'it' || v.startsWith('ita')) return 'it';
  // Already a 2-letter code we don't special-case: keep it.
  if (/^[a-z]{2}$/.test(v)) return v;
  return '';
}

/**
 * Audible's top-level categories for young listeners, per store language (public category lists of the
 * stores). Only these names count: sub-categories such as "Children's Health" or "Eltern & erwachsene
 * Kinder" hold adult books about children.
 */
const YOUNG_CATEGORIES: Record<string, ShelfAudience> = {
  "children's audiobooks": 'kids',
  'kinder-hörbücher': 'kids',
  'jeunesse': 'kids',
  'audiolibros infantiles': 'kids',
  'audiolibri per bambini': 'kids',
  'teen & young adult': 'teen',
  'jugendliche & heranwachsende': 'teen',
  'adolescents et jeunes adultes': 'teen',
  'adolescentes': 'teen',
  'adolescenti e ragazzi': 'teen',
};

const categoryKey = (name: string) => name.normalize('NFC').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Audience tier from a book's top-level Audible categories. The oldest tier wins when they disagree,
 * and anything unknown is 'adult': mis-guessing older is safe (the never-younger rule and the
 * request-dialog override catch the rest).
 */
export function guessAudience(primaryGenres?: string[] | null): ShelfAudience {
  const tiers = (primaryGenres || []).map((name) => YOUNG_CATEGORIES[categoryKey(name)] ?? 'adult');
  if (tiers.length === 0) return 'adult';
  return tiers.reduce((oldest, tier) => (AUDIENCE_ORDER[tier] > AUDIENCE_ORDER[oldest] ? tier : oldest));
}

export interface ShelfRouteResult {
  shelf: Shelf | null;
  language: string;
  audience: ShelfAudience;
  /** Why no shelf was chosen (for UI messaging), when shelf is null. */
  reason?: 'no-language-match' | 'no-safe-audience';
}

/**
 * Choose the target shelf for a book. Returns the chosen shelf plus the derived
 * language/audience (so the caller can pre-fill an overridable dialog), or a null
 * shelf with a reason when no safe automatic choice exists.
 */
export function selectShelf(book: RoutableBook, shelves: Shelf[]): ShelfRouteResult {
  const language = normalizeLanguage(book.language);
  const audience = guessAudience(book.primaryGenres);

  const langShelves = shelves.filter((s) => {
    const shelfLang = shelfLanguage(s);
    return shelfLang && language && shelfLang === language;
  });
  if (langShelves.length === 0) {
    return { shelf: null, language, audience, reason: 'no-language-match' };
  }

  const tier = AUDIENCE_ORDER[audience];
  // Never place a book into a shelf for a younger audience than its own tier.
  const eligible = langShelves.filter((s) => AUDIENCE_ORDER[s.audience] >= tier);
  if (eligible.length === 0) {
    return { shelf: null, language, audience, reason: 'no-safe-audience' };
  }

  // Closest upward match wins; tie-break on primary, then declaration order.
  eligible.sort((a, b) => {
    const byTier = AUDIENCE_ORDER[a.audience] - AUDIENCE_ORDER[b.audience];
    if (byTier !== 0) return byTier;
    return (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0);
  });

  return { shelf: eligible[0], language, audience };
}
