import { describe, expect, it } from 'vitest';
import { createI18n } from './index.js';
import {
  catalogueKeyPaths,
  collectPlaceholders,
  validateCatalogues,
} from './catalogue.js';
import { locales } from './locale.js';
import { resources } from './locales/index.js';

describe('catalogue helpers', () => {
  it('collects leaf paths and placeholder contracts', () => {
    expect(catalogueKeyPaths({ a: 'x', b: { c: '{{v}}' } })).toEqual([
      'a',
      'b.c',
    ]);
    expect(collectPlaceholders({ b: { c: '{{v}}' } })).toEqual({
      'b.c': ['v'],
    });
    expect(collectPlaceholders({ a: '{{count, number}}' })).toEqual({
      a: ['count, number'],
    });
  });
});

describe('validateCatalogues', () => {
  it('accepts the full bundled catalogues', () => {
    expect(validateCatalogues(resources, locales)).toEqual([]);
  });

  it('derives plural categories from Intl.PluralRules per locale', () => {
    const categories = (locale: string): string[] =>
      [
        ...new Intl.PluralRules(locale).resolvedOptions().pluralCategories,
      ].sort();

    expect(categories('en')).toEqual(['one', 'other']);
    expect(categories('de')).toEqual(['one', 'other']);
    expect(categories('es')).toEqual(['many', 'one', 'other']);
    expect(categories('fr')).toEqual(['many', 'one', 'other']);
  });

  it('accepts locale-specific many without raw key parity', () => {
    const catalogues = {
      en: {
        common: {
          items_one: '{{count}} item',
          items_other: '{{count}} items',
        },
      },
      es: {
        common: {
          items_one: '{{count}} elemento',
          items_many: '{{count}} elementos',
          items_other: '{{count}} elementos',
        },
      },
    };

    expect(validateCatalogues(catalogues, ['en', 'es'])).toEqual([]);
  });

  it('rejects a missing base key', () => {
    const catalogues = {
      en: { common: { label: 'Label' } },
      de: { common: {} },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common is missing base key label',
    );
  });

  it('rejects an unexpected base key', () => {
    const catalogues = {
      en: { common: { label: 'Label' } },
      de: { common: { label: 'Label', extra: 'Extra' } },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common has unexpected base key extra',
    );
  });

  it('rejects a non-string leaf', () => {
    const catalogues = {
      en: { common: { label: 'Label' } },
      de: { common: { label: 42 } },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common.label is not a string',
    );
  });

  it('rejects a whitespace-only leaf', () => {
    const catalogues = {
      en: { common: { label: 'Label' } },
      de: { common: { label: '   ' } },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common.label is blank',
    );
  });

  it('rejects a placeholder change', () => {
    const catalogues = {
      en: { common: { greeting: 'Hello {{name}}' } },
      de: { common: { greeting: 'Hallo {{user}}' } },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common has placeholder mismatch for greeting: expected name, got user',
    );
  });

  it('rejects a placeholder missing from one plural variant', () => {
    const catalogues = {
      en: {
        common: {
          items_one: '{{count}} item',
          items_other: '{{count}} items',
        },
      },
      fr: {
        common: {
          items_one: '{{count}} élément',
          items_many: 'éléments',
          items_other: '{{count}} éléments',
        },
      },
    };

    const errors = validateCatalogues(catalogues, ['en', 'fr']);
    expect(errors).toContain(
      'fr.common has placeholder mismatch for items_many: expected count, got none',
    );
  });

  it('rejects an unsuffixed replacement of a plural family', () => {
    const catalogues = {
      en: {
        common: {
          items_one: '{{count}} item',
          items_other: '{{count}} items',
        },
      },
      de: { common: { items: '{{count}} Dinge' } },
    };

    const errors = validateCatalogues(catalogues, ['en', 'de']);
    expect(errors).toContain(
      'de.common mixes unsuffixed items with a plural family',
    );
    expect(errors).toContain(
      'de.common is missing plural variant items_one for de',
    );
  });

  it('rejects plural variants for a non-plural reference key', () => {
    const catalogues = {
      en: { common: { label: 'Label' } },
      de: { common: { label_one: 'Label', label_other: 'Labels' } },
    };

    expect(validateCatalogues(catalogues, ['en', 'de'])).toContain(
      'de.common has unexpected plural variant label_one for non-plural label',
    );
  });
});

describe('bundled plural rendering', () => {
  it('renders the agreed counts with locale-aware numbers for every locale', async () => {
    const forms: Record<string, Record<string, string>> = {
      en: { one: 'project', other: 'projects', many: 'projects' },
      de: { one: 'Projekt', other: 'Projekte', many: 'Projekte' },
      es: { one: 'proyecto', other: 'proyectos', many: 'proyectos' },
      fr: { one: 'projet', other: 'projets', many: 'projets' },
    };

    for (const locale of locales) {
      const instance = await createI18n(locale);
      for (const count of [0, 1, 2, 1000000]) {
        const category = new Intl.PluralRules(locale).select(count);
        const number = new Intl.NumberFormat(locale).format(count);
        expect(instance.t('projects:projectCount', { count })).toBe(
          `${number} ${forms[locale]![category] ?? forms[locale]!.other}`,
        );
      }
    }
  });

  it('uses identical language autonyms in every locale', () => {
    const autonyms = [
      'languageEnglish',
      'languageGerman',
      'languageSpanish',
      'languageFrench',
    ] as const;

    for (const key of autonyms) {
      const values = locales.map((locale) => resources[locale].common[key]);
      expect(new Set(values).size).toBe(1);
    }
  });
});
