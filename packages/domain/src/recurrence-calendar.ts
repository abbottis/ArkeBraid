import type {
  RecurrenceLocalDate,
  RecurrenceRevision,
} from '@arkebraid/contracts';

/**
 * The inclusive supported local-date window. PostgreSQL `DATE` has no year
 * zero, and the four-digit window keeps every computed date representable by
 * the contract and the database without a timezone ever entering the math.
 */
export const RECURRENCE_MIN_LOCAL_DATE: RecurrenceLocalDate = '0001-01-01';
export const RECURRENCE_MAX_LOCAL_DATE: RecurrenceLocalDate = '9999-12-31';

/**
 * The schedule fields a pure computation needs, taken verbatim from an
 * immutable revision row. No database, actor or clock is involved.
 */
export type RecurrenceSchedule = Pick<
  RecurrenceRevision,
  | 'cadence'
  | 'interval'
  | 'weekday'
  | 'month_day'
  | 'start_local_date'
  | 'end_local_date'
  | 'due_date_offset_days'
>;

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
}

const localDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Days since 1970-01-01 for a proleptic Gregorian date, using exact integer
 * arithmetic. This deliberately avoids `Date.UTC`, whose two-digit year offset
 * would map years 0001-0099 onto 1901-1999.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const shiftedYear = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(shiftedYear / 400);
  const yearOfEra = shiftedYear - era * 400;
  const dayOfYear =
    Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

function civilFromDays(days: number): LocalDateParts {
  const shifted = days + 719468;
  const era = Math.floor(shifted / 146097);
  const dayOfEra = shifted - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  );
  const year = yearOfEra + era * 400;
  const dayOfYear =
    dayOfEra -
    (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPosition = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPosition + 2) / 5) + 1;
  const month = monthPosition + (monthPosition < 10 ? 3 : -9);
  return { year: year + (month <= 2 ? 1 : 0), month, day };
}

function parseLocalDate(value: string): LocalDateParts | null {
  const match = localDatePattern.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    return null;
  }
  return { year, month, day };
}

function formatLocalDate(parts: LocalDateParts): RecurrenceLocalDate {
  const year = String(parts.year).padStart(4, '0');
  const month = String(parts.month).padStart(2, '0');
  const day = String(parts.day).padStart(2, '0');
  return `${year}-${month}-${day}` as RecurrenceLocalDate;
}

function fromDay(days: number): RecurrenceLocalDate | null {
  const parts = civilFromDays(days);
  if (parts.year < 1 || parts.year > 9999) return null;
  return formatLocalDate(parts);
}

function toDay(value: RecurrenceLocalDate): number | null {
  const parts = parseLocalDate(value);
  return parts === null
    ? null
    : daysFromCivil(parts.year, parts.month, parts.day);
}

/** ISO weekday (Monday = 1 … Sunday = 7); 1970-01-01 was a Thursday. */
function isoWeekday(days: number): number {
  return ((((days + 3) % 7) + 7) % 7) + 1;
}

/**
 * The raw k-th cadence slot, before any start or end filter. Weekly slots are
 * anchored on the Monday of the start date's ISO week, so the phase is stable
 * across weeks and the start filter alone decides the first eligible slot.
 */
function slotDate(
  schedule: RecurrenceSchedule,
  index: number,
): RecurrenceLocalDate | null {
  if (!Number.isInteger(index) || index < 0) return null;
  if (!Number.isInteger(schedule.interval) || schedule.interval < 1)
    return null;
  const start = parseLocalDate(schedule.start_local_date);
  if (start === null) return null;

  if (schedule.cadence === 'daily') {
    return fromDay(
      daysFromCivil(start.year, start.month, start.day) +
        index * schedule.interval,
    );
  }
  if (schedule.cadence === 'weekly') {
    if (schedule.weekday === null) return null;
    const startDay = daysFromCivil(start.year, start.month, start.day);
    const anchorMonday = startDay - (isoWeekday(startDay) - 1);
    return fromDay(
      anchorMonday + (schedule.weekday - 1) + index * schedule.interval * 7,
    );
  }
  if (schedule.month_day === null) return null;
  const totalMonths =
    start.year * 12 + (start.month - 1) + index * schedule.interval;
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  if (year < 1 || year > 9999) return null;
  // The anchor month never drifts: the day is always recomputed from the
  // anchor, so a clamped short month does not shift later occurrences.
  const day = Math.min(schedule.month_day, daysInMonth(year, month));
  return formatLocalDate({ year, month, day });
}

/** The first slot on or after the start date; 0 or 1 for every cadence. */
function firstEligibleIndex(schedule: RecurrenceSchedule): number {
  const first = slotDate(schedule, 0);
  if (first !== null && first >= schedule.start_local_date) return 0;
  return 1;
}

/** The last slot on or before `localDate`, ignoring the end date. */
function rawIndexOnOrBefore(
  schedule: RecurrenceSchedule,
  localDate: RecurrenceLocalDate,
): number {
  const day = toDay(localDate);
  if (day === null) return -1;
  if (!Number.isInteger(schedule.interval) || schedule.interval < 1) return -1;
  const start = parseLocalDate(schedule.start_local_date);
  if (start === null) return -1;

  let index: number;
  if (schedule.cadence === 'daily') {
    index = Math.floor(
      (day - daysFromCivil(start.year, start.month, start.day)) /
        schedule.interval,
    );
  } else if (schedule.cadence === 'weekly') {
    if (schedule.weekday === null) return -1;
    const startDay = daysFromCivil(start.year, start.month, start.day);
    const firstSlot =
      startDay - (isoWeekday(startDay) - 1) + (schedule.weekday - 1);
    index = Math.floor((day - firstSlot) / (schedule.interval * 7));
  } else {
    const parts = parseLocalDate(localDate);
    if (parts === null || schedule.month_day === null) return -1;
    const months =
      parts.year * 12 +
      (parts.month - 1) -
      (start.year * 12 + (start.month - 1));
    index = Math.floor(months / schedule.interval);
  }
  if (index < 0) return -1;

  // A clamped or same-month slot can land after the queried date; step back.
  while (index > 0) {
    const candidate = slotDate(schedule, index);
    if (candidate !== null && candidate <= localDate) break;
    index -= 1;
  }
  const candidate = slotDate(schedule, index);
  return candidate !== null && candidate <= localDate ? index : -1;
}

/** The last slot on or before the inclusive end date, or unbounded. */
function lastIndexWithinEnd(schedule: RecurrenceSchedule): number {
  if (schedule.end_local_date === null) return Number.POSITIVE_INFINITY;
  return rawIndexOnOrBefore(schedule, schedule.end_local_date);
}

function latestValidIndexOnOrBefore(
  schedule: RecurrenceSchedule,
  localDate: RecurrenceLocalDate,
): number {
  let index = rawIndexOnOrBefore(schedule, localDate);
  const last = lastIndexWithinEnd(schedule);
  if (index > last) index = last;
  if (index < firstEligibleIndex(schedule)) return -1;
  return index;
}

/**
 * The `index`-th eligible occurrence, or null when the index is invalid, the
 * cadence parameters are missing, or the slot leaves the supported window or
 * the inclusive end date. No date is ever invented.
 */
export function recurrenceOccurrenceAt(
  schedule: RecurrenceSchedule,
  index: number,
): RecurrenceLocalDate | null {
  if (!Number.isInteger(index) || index < 0) return null;
  const slot = firstEligibleIndex(schedule) + index;
  if (slot > lastIndexWithinEnd(schedule)) return null;
  return slotDate(schedule, slot);
}

/**
 * The latest occurrence on or before `localDate`, computed arithmetically in
 * constant time and clamped to the inclusive end date. A ten-year outage
 * therefore never iterates a single date and never needs a row per missed day.
 */
export function latestRecurrenceOccurrenceOnOrBefore(
  schedule: RecurrenceSchedule,
  localDate: RecurrenceLocalDate,
): RecurrenceLocalDate | null {
  const index = latestValidIndexOnOrBefore(schedule, localDate);
  return index < 0 ? null : slotDate(schedule, index);
}

/**
 * The first occurrence strictly after `localDate`, or null when there is no
 * next slot: the series ended, or the next occurrence would leave the
 * supported calendar. No date is ever invented.
 */
export function nextRecurrenceOccurrence(
  schedule: RecurrenceSchedule,
  localDate: RecurrenceLocalDate,
): RecurrenceLocalDate | null {
  if (toDay(localDate) === null) return null;
  let next = rawIndexOnOrBefore(schedule, localDate) + 1;
  const first = firstEligibleIndex(schedule);
  if (next < first) next = first;
  if (next > lastIndexWithinEnd(schedule)) return null;
  return slotDate(schedule, next);
}

/**
 * The last occurrence strictly before `localDate`, or null when there is none.
 *
 * A bounded materialisation advances a compact skip watermark to the last
 * skipped slot so a long outage never stores a row per missed day. Computing
 * that slot from the exported calendar surface is not otherwise possible: the
 * latest-on-or-before helper returns the materialised date itself, so without
 * this predecessor the pass would have to walk backwards date by date. Like
 * the other helpers this is constant-time and never iterates a missed day.
 *
 * The query date need not itself be a slot: an in-between date returns the
 * latest slot before it, and a date past a finite end returns the last slot
 * within the inclusive end. A query date that is exactly a slot returns the
 * slot before it, so the result is always strictly before `localDate`.
 */
export function previousRecurrenceOccurrence(
  schedule: RecurrenceSchedule,
  localDate: RecurrenceLocalDate,
): RecurrenceLocalDate | null {
  let index = rawIndexOnOrBefore(schedule, localDate);
  if (index < 0) return null;
  // An exact-slot query must step back; an in-between date already resolves to
  // the last slot before it.
  if (slotDate(schedule, index) === localDate) index -= 1;
  const last = lastIndexWithinEnd(schedule);
  if (index > last) index = last;
  if (index < firstEligibleIndex(schedule)) return null;
  return slotDate(schedule, index);
}

/**
 * The date-only due date for an occurrence: the occurrence local date plus the
 * authored offset, or null when the result would leave the supported window.
 */
export function recurrenceDueDate(
  occurrenceLocalDate: RecurrenceLocalDate,
  dueDateOffsetDays: number,
): RecurrenceLocalDate | null {
  const day = toDay(occurrenceLocalDate);
  if (day === null) return null;
  if (!Number.isInteger(dueDateOffsetDays) || dueDateOffsetDays < 0)
    return null;
  return fromDay(day + dueDateOffsetDays);
}
