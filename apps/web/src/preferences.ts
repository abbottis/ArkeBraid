import {
  supportedLocales,
  supportedThemes,
  preferencesSchema,
  canonicalTimezone,
  type PreferencePatch,
} from '@arkebraid/contracts';

export type Locale = (typeof supportedLocales)[number];
export type Theme = (typeof supportedThemes)[number];
export type Preferences = ReturnType<typeof preferencesSchema.parse>;
export interface PreferenceDraft {
  locale: Locale;
  theme: Theme;
  timezone: string;
}

export function readDisplayPreferences(): PreferenceDraft {
  let locale: Locale = 'en';
  let theme: Theme = 'system';
  try {
    const storedLocale = localStorage.getItem('arkebraid.locale');
    const storedTheme = localStorage.getItem('arkebraid.theme');
    if (supportedLocales.some((item) => item === storedLocale))
      locale = storedLocale as Locale;
    if (supportedThemes.some((item) => item === storedTheme))
      theme = storedTheme as Theme;
  } catch {
    // Browser storage is optional; neither credentials nor project data are stored.
  }
  return { locale, theme, timezone: 'UTC' };
}

export function applyDisplay(draft: PreferenceDraft): void {
  document.documentElement.lang = draft.locale;
  document.documentElement.dataset.themePreference = draft.theme;
  document.documentElement.dataset.theme =
    draft.theme === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : draft.theme;
  try {
    localStorage.setItem('arkebraid.locale', draft.locale);
    localStorage.setItem('arkebraid.theme', draft.theme);
  } catch {
    // The current request still has usable display preferences without persistence.
  }
}

export function toDraft(preferences: Preferences): PreferenceDraft {
  return {
    locale: preferences.locale,
    theme: preferences.theme,
    timezone: preferences.timezone,
  };
}

export function equalDraft(a: PreferenceDraft, b: PreferenceDraft): boolean {
  return (
    a.locale === b.locale && a.theme === b.theme && a.timezone === b.timezone
  );
}

/** A fallback display value never becomes a timezone write without explicit input. */
export function preferenceChanges(
  draft: PreferenceDraft,
  saved: Preferences,
  timezoneTouched: boolean,
): PreferencePatch {
  const patch: PreferencePatch = {};
  if (draft.locale !== saved.locale) patch.locale = draft.locale;
  if (draft.theme !== saved.theme) patch.theme = draft.theme;
  if (
    timezoneTouched &&
    (draft.timezone !== saved.timezone || saved.timezone_fallback)
  )
    patch.timezone = draft.timezone;
  return patch;
}

export function validTimezone(value: string): boolean {
  if (!value.trim() || value.length > 100) return false;
  try {
    const canonical = canonicalTimezone(value);
    return typeof canonical === 'string' && canonical.length > 0;
  } catch {
    return false;
  }
}
