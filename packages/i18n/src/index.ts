import i18next from 'i18next';
import type { i18n } from 'i18next';
import { resources } from './locales/index.js';
import type { Locale } from './locale.js';

export { locales } from './locale.js';
export type { Locale } from './locale.js';
export {
  formatDateOnly,
  formatInstant,
  formatUtcOffset,
  parseInstant,
  resolveTimezone,
} from './format.js';

const namespaces = [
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
] as const;

/**
 * Creates an isolated i18next instance with the bundled ArkeBraid catalogues.
 * There is no browser language detection: the caller supplies the locale.
 */
export async function createI18n(locale: Locale = 'en'): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance.init({
    resources: structuredClone(resources),
    lng: locale,
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: [...namespaces],
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return instance;
}
