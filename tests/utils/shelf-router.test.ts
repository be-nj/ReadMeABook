/**
 * Component: Shelf Router Tests
 * Documentation: documentation/features/multi-library-prd.md
 */

import { describe, it, expect } from 'vitest';
import { selectShelf, normalizeLanguage, guessAudience, isAudienceDowngrade } from '@/lib/utils/shelf-router';
import type { Shelf, ShelfAudience } from '@/lib/services/config.service';

const shelf = (
  libraryId: string,
  language: string,
  audience: ShelfAudience,
  isPrimary = false
): Shelf => ({ libraryId, language, audience, region: '', mediaPath: `/data/${libraryId}`, isPrimary });

describe('shelf-router', () => {
  describe('normalizeLanguage', () => {
    it.each([
      ['English', 'en'],
      ['english', 'en'],
      ['en', 'en'],
      ['Deutsch', 'de'],
      ['German', 'de'],
      ['de', 'de'],
      ['de-DE', 'de'],
      ['en_US', 'en'],
      ['Español', 'es'],
      ['français', 'fr'],
      ['', ''],
      ['Klingon', ''],
      [null, ''],
    ])('normalises %s -> %s', (input, expected) => {
      expect(normalizeLanguage(input as string)).toBe(expected);
    });
  });

  describe('guessAudience', () => {
    it('detects kids from a children genre', () => {
      expect(guessAudience(["Children's Audiobooks"])).toBe('kids');
    });
    it('detects teen from young adult', () => {
      expect(guessAudience(['Teen & Young Adult'])).toBe('teen');
    });
    it('defaults to adult for other genres', () => {
      expect(guessAudience(['Thriller'])).toBe('adult');
    });
    // Audible's own category names; the first name of each list is the top-level category
    it.each([
      ['Kinder-Hörbücher', 'kids'],
      ['Jugendliche & Heranwachsende', 'teen'],
      ['Teen & Young Adult', 'teen'],
      ['Jeunesse', 'kids'],
      ['Adolescents et jeunes adultes', 'teen'],
      ['Audiolibros infantiles', 'kids'],
      ['Adolescentes', 'teen'],
      ['Audiolibri per bambini', 'kids'],
      ['Adolescenti e Ragazzi', 'teen'],
      ['Children\u2019s  Audiobooks', 'kids'],
      ['Kinder-Ho\u0308rbu\u0308cher', 'kids'],
    ])('knows the top-level category %s', (name, tier) => {
      expect(guessAudience([name])).toBe(tier);
    });

    it.each([
      'Eltern & erwachsene Kinder', 'Kinder im Schulalter', 'Säuglinge & Kleinkinder', 'Gesundheit von Kindern',
      'Kinderforschung', "Children's Health", "Children's Studies", 'Parents & Adult Children', 'Teenagers',
      'Beziehungen, Elternschaft & persönliche Entwicklung', 'Relationships, Parenting & Personal Development',
    ])('a book about children is no children\'s book: %s', (name) => {
      expect(guessAudience([name])).toBe('adult');
    });

    it('takes the oldest tier when the top-level categories disagree', () => {
      expect(guessAudience(["Children's Audiobooks", 'Teen & Young Adult'])).toBe('teen');
      expect(guessAudience(["Children's Audiobooks", 'Science Fiction & Fantasy'])).toBe('adult');
    });

    it('defaults to adult when no genres', () => {
      expect(guessAudience([])).toBe('adult');
      expect(guessAudience(null)).toBe('adult');
    });
  });

  describe('selectShelf', () => {
    const deAdult = shelf('de', 'de', 'adult');
    const deKids = shelf('de-kids', 'de', 'kids');
    const enAdult = shelf('en', 'en', 'adult', true);

    it('routes to the exact language + audience shelf', () => {
      const r = selectShelf({ language: 'Deutsch', primaryGenres: ['Literatur & Belletristik'] }, [deAdult, deKids, enAdult]);
      expect(r.shelf).toBe(deAdult);
      expect(r.language).toBe('de');
      expect(r.audience).toBe('adult');
    });

    it('routes a kids book to the kids shelf of its language', () => {
      const r = selectShelf({ language: 'de', primaryGenres: ["Children's Audiobooks"] }, [deAdult, deKids, enAdult]);
      expect(r.shelf).toBe(deKids);
    });

    it('falls back upward when the exact audience tier has no shelf', () => {
      // kids book, but only a de/adult shelf exists -> de/adult (never younger)
      const r = selectShelf({ language: 'de', primaryGenres: ["Children's Audiobooks"] }, [deAdult, enAdult]);
      expect(r.shelf).toBe(deAdult);
    });

    it('returns null (manual) when only a younger shelf exists for the language', () => {
      // adult book, only a de/kids shelf -> unsafe to place -> null
      const r = selectShelf({ language: 'de', primaryGenres: ['Literatur & Belletristik'] }, [deKids]);
      expect(r.shelf).toBeNull();
      expect(r.reason).toBe('no-safe-audience');
    });

    it('returns null (manual) when the language has no shelf', () => {
      const r = selectShelf({ language: 'fr', primaryGenres: [] }, [deAdult, enAdult]);
      expect(r.shelf).toBeNull();
      expect(r.reason).toBe('no-language-match');
    });

    it('prefers the primary shelf among equal candidates', () => {
      const a = shelf('a', 'en', 'adult');
      const b = shelf('b', 'en', 'adult', true);
      const r = selectShelf({ language: 'en', primaryGenres: [] }, [a, b]);
      expect(r.shelf).toBe(b);
    });
  });

  describe('isAudienceDowngrade', () => {
    it('flags filing a book into a younger-audience shelf', () => {
      expect(isAudienceDowngrade('adult', 'kids')).toBe(true);
      expect(isAudienceDowngrade('adult', 'teen')).toBe(true);
      expect(isAudienceDowngrade('teen', 'kids')).toBe(true);
    });
    it('allows same-tier and upward placement', () => {
      expect(isAudienceDowngrade('adult', 'adult')).toBe(false);
      expect(isAudienceDowngrade('kids', 'adult')).toBe(false);
      expect(isAudienceDowngrade('kids', 'teen')).toBe(false);
      expect(isAudienceDowngrade('teen', 'teen')).toBe(false);
    });
  });

  describe('selectShelf — language derived from region', () => {
    // A shelf configured by region only (language left empty, e.g. an older
    // config) must still route books of that region's language.
    const regionShelf = (
      libraryId: string,
      region: string,
      audience: ShelfAudience,
      isPrimary = false
    ): Shelf => ({ libraryId, language: '', audience, region, mediaPath: `/data/${libraryId}`, isPrimary });

    it('routes a German book to a de-region shelf with empty language (the Känguru bug)', () => {
      const deAdult = regionShelf('de-lib', 'de', 'adult');
      const enPrimary = regionShelf('en-lib', 'us', 'adult', true);
      const kids = regionShelf('kids-lib', 'de', 'kids');
      const r = selectShelf({ language: 'German', primaryGenres: ['Literatur & Belletristik'] }, [enPrimary, deAdult, kids]);
      expect(r.shelf).toBe(deAdult);
      expect(r.shelf?.mediaPath).toBe('/data/de-lib');
    });

    it('routes an English book to the us-region primary shelf', () => {
      const deAdult = regionShelf('de-lib', 'de', 'adult');
      const enPrimary = regionShelf('en-lib', 'us', 'adult', true);
      const r = selectShelf({ language: 'en', primaryGenres: [] }, [deAdult, enPrimary]);
      expect(r.shelf).toBe(enPrimary);
    });

    it('prefers an explicit language over the region-derived one', () => {
      // Explicit language 'en' on a 'de'-region shelf wins (explicit beats derived).
      const weird: Shelf = { libraryId: 'x', language: 'en', audience: 'adult', region: 'de', mediaPath: '/data/x', isPrimary: true };
      const r = selectShelf({ language: 'en', primaryGenres: [] }, [weird]);
      expect(r.shelf).toBe(weird);
      const r2 = selectShelf({ language: 'de', primaryGenres: [] }, [weird]);
      expect(r2.shelf).toBeNull(); // explicit 'en' shelf does not match a German book
    });
  });
});
