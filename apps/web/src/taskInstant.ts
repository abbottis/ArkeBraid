import { formatInstant } from '@arkebraid/i18n';
import { validTimezone, type PreferenceDraft } from './preferences.js';

/**
 * Format a stored task instant for the user's locale and stored timezone.
 *
 * The raw ISO string is never shown: `formatInstant` requires an explicit
 * zone and never consults the host clock or `Date.parse`, so a later session
 * cannot reinterpret the instant. An unknown/invalid stored timezone falls
 * back to UTC rather than silently rendering nothing or using a machine-local
 * zone. If the value is not an instant we understand, fall back to the raw
 * text so the row still renders.
 */
export function formatTaskInstant(
  value: string,
  preferences: Pick<PreferenceDraft, 'locale' | 'timezone'>,
): string {
  const timezone = validTimezone(preferences.timezone)
    ? preferences.timezone
    : 'UTC';
  try {
    return formatInstant(value, preferences.locale, timezone);
  } catch {
    // A malformed stored value must not break the detail panel; show it raw.
    return value;
  }
}
