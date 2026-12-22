import { formatInstant, parseInstant } from '@arkebraid/i18n';
import { validTimezone, type PreferenceDraft } from './preferences.js';

const civilDatePattern = /^(\d{4})-(\d{2})-(\d{2})/;

function daysInMonth(year: number, month: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

/**
 * Parses a stored task instant for arithmetic, rejecting impossible authored
 * calendar days.
 *
 * `parseInstant` keeps the permissive behaviour `formatInstant` has always
 * had, but JavaScript rolls an impossible day such as 2026-02-31 into the next
 * month. The timing views must not show a normalised date for such a value, so
 * they validate the civil date first and fall back when it is not a real day.
 */
export function parseTaskInstant(value: string): number | null {
  const civil = civilDatePattern.exec(value);
  if (civil === null) return null;
  const year = Number(civil[1]);
  const month = Number(civil[2]);
  const day = Number(civil[3]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return parseInstant(value);
}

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
