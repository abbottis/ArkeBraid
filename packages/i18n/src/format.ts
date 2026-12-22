import type { Locale } from './locale.js';

const dateOnlyPattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const explicitInstantPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * The time zone actually used for rendering: the requested one when it is a
 * valid IANA zone, otherwise UTC.
 */
export function resolveTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

function utcEpoch(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

/**
 * Parses a stored instant into epoch milliseconds.
 *
 * The accepted shape is exactly the one `formatInstant` renders: an explicit
 * UTC or numeric-offset timestamp. Naive, date-only and free-text values are
 * rejected so callers can fall back instead of deriving a misleading instant.
 * Fractional seconds and numeric offsets are preserved. Callers that need to
 * reject an impossible authored calendar day use `parseTaskInstant`.
 * Microseconds beyond millisecond precision are truncated, matching
 * `formatInstant`.
 */
export function parseInstant(iso: string): number | null {
  if (explicitInstantPattern.exec(iso) === null) return null;
  // The API can preserve PostgreSQL microseconds. Date needs milliseconds for
  // arithmetic, so drop anything beyond the first three fractional digits.
  const instant = new Date(iso.replace(/(\.\d{3})\d+/, '$1'));
  const millis = instant.getTime();
  return Number.isNaN(millis) ? null : millis;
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
  const instant = parseInstant(iso);
  if (instant === null) {
    throw new RangeError('Invalid instant');
  }

  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: resolveTimezone(timezone),
  }).format(instant);
}

/**
 * Numeric UTC offset for one instant in a time zone, for example `UTC+01:00`.
 *
 * The offset belongs to the instant, not the time zone, so the two local
 * times of a daylight-saving fall-back hour stay distinguishable.
 */
export function formatUtcOffset(instant: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveTimezone(timezone),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const value = (type: string): number => {
    const part = parts.find((candidate) => candidate.type === type);
    return part === undefined ? 0 : Number(part.value);
  };
  const local = utcEpoch(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  const minutes = Math.round((local - instant) / 60_000);
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `UTC${sign}${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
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
