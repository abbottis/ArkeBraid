const placeholderPattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
const pluralSuffixPattern = /_(zero|one|two|few|many|other)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface CatalogueLeaf {
  path: string;
  value: unknown;
}

/**
 * Collects every leaf of a catalogue namespace. Strings are valid leaves; a
 * non-string, non-record value is still returned so validators can reject it.
 * Empty records produce no leaves.
 */
export function collectLeaves(value: unknown, prefix = ''): CatalogueLeaf[] {
  if (typeof value === 'string') {
    return prefix === '' ? [] : [{ path: prefix, value }];
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return [];
    return entries.flatMap(([key, child]) =>
      collectLeaves(child, prefix === '' ? key : `${prefix}.${key}`),
    );
  }
  return prefix === '' ? [] : [{ path: prefix, value }];
}

/** Returns every leaf key path of a catalogue namespace in dot notation. */
export function catalogueKeyPaths(value: unknown, prefix = ''): string[] {
  return collectLeaves(value, prefix).map((leaf) => leaf.path);
}

/**
 * Maps each leaf key path to the sorted placeholder names used by its string.
 * Placeholders are compared across locales to keep interpolation contracts
 * consistent.
 */
export function collectPlaceholders(
  value: unknown,
  prefix = '',
): Record<string, string[]> {
  const result: Record<string, string[]> = {};

  for (const leaf of collectLeaves(value, prefix)) {
    if (typeof leaf.value !== 'string') continue;
    result[leaf.path] = [...leaf.value.matchAll(placeholderPattern)]
      .map((match) => match[1]!.trim())
      .sort();
  }

  return result;
}

function baseKey(path: string): string {
  return path.replace(pluralSuffixPattern, '');
}

function pluralCategory(path: string): string | null {
  return pluralSuffixPattern.exec(path)?.[1] ?? null;
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

/**
 * Validates catalogue structure across locales.
 *
 * - English is the reference for namespaces and base keys.
 * - Plural variants are locale-specific: each locale must provide exactly the
 *   categories reported by `Intl.PluralRules` for its language, so `many` is
 *   accepted for es/fr and not required for en/de.
 * - All leaves must be strings and placeholder names must match per base key.
 */
export function validateCatalogues(
  catalogues: unknown,
  locales: readonly string[],
): string[] {
  if (!isRecord(catalogues)) return ['catalogues must be an object'];
  if (locales.length === 0) return ['at least one locale is required'];

  const referenceLocale = locales[0];
  if (referenceLocale === undefined) return ['at least one locale is required'];
  const referenceCatalogue = catalogues[referenceLocale];
  if (!isRecord(referenceCatalogue)) {
    return [`reference locale ${referenceLocale} must be an object`];
  }

  const errors: string[] = [];
  const referenceNamespaces = Object.keys(referenceCatalogue).sort();

  for (const locale of locales) {
    const catalogue = catalogues[locale];
    if (!isRecord(catalogue)) {
      errors.push(`locale ${locale} must be an object`);
      continue;
    }

    const namespaces = Object.keys(catalogue).sort();
    for (const namespace of referenceNamespaces) {
      if (!namespaces.includes(namespace)) {
        errors.push(`locale ${locale} is missing namespace ${namespace}`);
      }
    }
    for (const namespace of namespaces) {
      if (!referenceNamespaces.includes(namespace)) {
        errors.push(`locale ${locale} has unexpected namespace ${namespace}`);
      }
    }

    for (const namespace of referenceNamespaces) {
      const namespaceValue = catalogue[namespace];
      const prefix = `${locale}.${namespace}`;
      const leaves = collectLeaves(namespaceValue);

      for (const leaf of leaves) {
        if (typeof leaf.value !== 'string') {
          errors.push(`${prefix}.${leaf.path} is not a string`);
        } else if (leaf.value.trim().length === 0) {
          errors.push(`${prefix}.${leaf.path} is blank`);
        }
      }

      const referenceLeaves = collectLeaves(referenceCatalogue[namespace]);
      const referenceBaseKeys = new Set(
        referenceLeaves.map((leaf) => baseKey(leaf.path)),
      );
      const localeBaseKeys = new Set(leaves.map((leaf) => baseKey(leaf.path)));

      for (const key of referenceBaseKeys) {
        if (!localeBaseKeys.has(key)) {
          errors.push(`${prefix} is missing base key ${key}`);
        }
      }
      for (const key of localeBaseKeys) {
        if (!referenceBaseKeys.has(key)) {
          errors.push(`${prefix} has unexpected base key ${key}`);
        }
      }

      const referencePlaceholders = collectPlaceholders(
        referenceCatalogue[namespace],
      );
      const localePlaceholders = collectPlaceholders(namespaceValue);

      const referenceVariant = (
        base: string,
        category: string | null,
      ): string[] => {
        const direct = category === null ? base : `${base}_${category}`;
        const names = referencePlaceholders[direct];
        if (names !== undefined) return names;
        if (category !== null)
          return referencePlaceholders[`${base}_other`] ?? [];
        return [];
      };

      for (const key of referenceBaseKeys) {
        for (const [path, names] of Object.entries(localePlaceholders)) {
          if (baseKey(path) !== key) continue;
          const category = pluralCategory(path);
          const expected = sorted(referenceVariant(key, category));
          const actual = sorted(names);
          if (expected.join('\u0000') !== actual.join('\u0000')) {
            errors.push(
              `${prefix} has placeholder mismatch for ${path}: expected ${expected.join(', ') || 'none'}, got ${actual.join(', ') || 'none'}`,
            );
          }
        }
      }

      for (const key of referenceBaseKeys) {
        const referenceVariants = referenceLeaves.filter(
          (leaf) => baseKey(leaf.path) === key,
        );
        const referenceCategories = new Set(
          referenceVariants
            .map((leaf) => pluralCategory(leaf.path))
            .filter((category): category is string => category !== null),
        );
        const variants = leaves.filter((leaf) => baseKey(leaf.path) === key);
        const categories = new Set(
          variants
            .map((leaf) => pluralCategory(leaf.path))
            .filter((category): category is string => category !== null),
        );

        if (referenceCategories.size === 0) {
          for (const category of categories) {
            errors.push(
              `${prefix} has unexpected plural variant ${key}_${category} for non-plural ${key}`,
            );
          }
          continue;
        }

        if (variants.some((leaf) => pluralCategory(leaf.path) === null)) {
          errors.push(`${prefix} mixes unsuffixed ${key} with a plural family`);
        }

        const required = new Set<string>(
          new Intl.PluralRules(locale).resolvedOptions().pluralCategories,
        );
        for (const category of required) {
          if (!categories.has(category)) {
            errors.push(
              `${prefix} is missing plural variant ${key}_${category} for ${locale}`,
            );
          }
        }
        for (const category of categories) {
          if (!required.has(category)) {
            errors.push(
              `${prefix} has unexpected plural variant ${key}_${category} for ${locale}`,
            );
          }
        }
      }
    }
  }

  return errors;
}
