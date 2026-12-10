import type { Locale } from './locale.js';

const dateOnlyPattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const explicitInstantPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function resolveTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

/**
 * Formats a UTC instant for a locale and IANA time zone. An invalid time zone
 * falls back to UTC rather than throwing, so a bad preference never breaks
 * rendering.
 */
export function formatInstant(
  iso: string,
  locale: Locale,
  timezone: string,
): string {
  if (explicitInstantPattern.exec(iso) === null) {
    throw new RangeError('Invalid instant');
  }

  // The API can preserve PostgreSQL microseconds. Date needs milliseconds for display.
  const instant = new Date(iso.replace(/(\.\d{3})\d+/, '$1'));
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('Invalid instant');
  }

  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: resolveTimezone(timezone),
  }).format(instant);
}

/**
 * Formats a persisted calendar date (`YYYY-MM-DD`) without converting it
 * through midnight UTC. The date is validated as a real calendar day and is
 * always rendered in UTC so the calendar day survives every time zone.
 */
export function formatDateOnly(value: string, locale: Locale): string {
  const match = dateOnlyPattern.exec(value);
  if (match === null) {
    throw new RangeError('Invalid date-only value');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new RangeError('Invalid calendar date');
  }

  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(date);
}
