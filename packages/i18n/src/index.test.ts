import { describe, expect, it } from 'vitest';
import { createI18n, locales } from './index.js';
import { resources } from './locales/index.js';

describe('locales', () => {
  it('exposes exactly the four initial release locales in order', () => {
    expect(locales).toEqual(['en', 'de', 'es', 'fr']);
  });
});

describe('createI18n', () => {
  it('defaults to en and initializes with the bundled catalogues', async () => {
    const instance = await createI18n();

    expect(instance.language).toBe('en');
    expect(instance.isInitialized).toBe(true);
    expect(instance.options.fallbackLng).toEqual(['en']);
    expect(instance.options.defaultNS).toBe('common');
    expect(instance.options.ns).toEqual([
      'common',
      'auth',
      'projects',
      'settings',
      'agents',
      'errors',
      'tasks',
      'questions',
      'projectSettings',
      'taskPlanning',
      'workspace',
      'collaboration',
      'kanban',
      'taskMovement',
      'viewPreferences',
      'notifications',
      'decisions',
      'recurrence',
      'templates',
    ]);
    expect(instance.options.initAsync).toBe(false);
    expect(instance.options.interpolation?.escapeValue).toBe(false);
    expect(instance.modules.languageDetector).toBeUndefined();
  });

  it('uses the requested locale and its bundled translations', async () => {
    await expect(createI18n('en')).resolves.toMatchObject({
      language: 'en',
    });
    await expect(createI18n('de')).resolves.toMatchObject({
      language: 'de',
    });
    await expect(createI18n('es')).resolves.toMatchObject({
      language: 'es',
    });
    await expect(createI18n('fr')).resolves.toMatchObject({
      language: 'fr',
    });

    const instance = await createI18n('de');
    expect(instance.t('common:projects')).toBe('Projekte');
  });

  it('creates independent instances without shared language state', async () => {
    const english = await createI18n('en');
    const german = await createI18n('de');

    await english.changeLanguage('fr');

    expect(english.language).toBe('fr');
    expect(german.language).toBe('de');
  });

  it('falls back to en for a key missing in the requested locale', async () => {
    const instance = await createI18n('fr');
    instance.addResourceBundle(
      'en',
      'common',
      { fallbackOnly: 'English fallback' },
      true,
      true,
    );

    expect(instance.t('common:fallbackOnly')).toBe('English fallback');
  });

  it('does not escape interpolated values', async () => {
    const instance = await createI18n('en');
    instance.addResourceBundle(
      'en',
      'common',
      { markup: '<b>{{value}}</b>' },
      true,
      true,
    );

    expect(instance.t('common:markup', { value: 'Bold' })).toBe('<b>Bold</b>');
  });

  it('does not leak addResourceBundle changes between instances or into the bundled resources', async () => {
    const instanceA = await createI18n('en');
    const instanceB = await createI18n('en');

    instanceA.addResourceBundle(
      'en',
      'common',
      { isolationProbe: 'added' },
      true,
      true,
    );

    expect(instanceA.t('common:isolationProbe')).toBe('added');
    expect(instanceB.t('common:isolationProbe')).toBe('isolationProbe');
    expect('isolationProbe' in resources.en.common).toBe(false);
  });

  it('interpolates the agreed placeholders', async () => {
    const instance = await createI18n('en');

    expect(instance.t('projects:openProject', { name: 'Apollo' })).toBe(
      'Open Apollo',
    );
    expect(instance.t('projects:updatedAt', { date: '2024-06-15' })).toBe(
      'Updated 2024-06-15',
    );
  });
});
