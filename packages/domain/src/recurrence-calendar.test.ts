import { describe, expect, it } from 'vitest';
import type { RecurrenceSchedule } from './recurrence-calendar.js';
import {
  latestRecurrenceOccurrenceOnOrBefore,
  nextRecurrenceOccurrence,
  previousRecurrenceOccurrence,
  recurrenceDueDate,
  recurrenceOccurrenceAt,
} from './recurrence-calendar.js';
import { reminderLocalDate } from './reminders.js';

const daily: RecurrenceSchedule = {
  cadence: 'daily',
  interval: 1,
  weekday: null,
  month_day: null,
  start_local_date: '2024-01-01',
  end_local_date: null,
  due_date_offset_days: 0,
};

const monthly: RecurrenceSchedule = {
  cadence: 'monthly',
  interval: 1,
  weekday: null,
  month_day: 15,
  start_local_date: '2024-01-31',
  end_local_date: null,
  due_date_offset_days: 0,
};

describe('WP12 monthly anchor and start filter', () => {
  it('never emits a slot before the start date', () => {
    // month_day 15 with a Jan 31 start: Jan 15 precedes the start, so the
    // first actual slot is Feb 15.
    expect(recurrenceOccurrenceAt(monthly, 0)).toBe('2024-02-15');
    expect(recurrenceOccurrenceAt(monthly, 1)).toBe('2024-03-15');
    // A month_day that is on or after the start day keeps the anchor month.
    expect(recurrenceOccurrenceAt({ ...monthly, month_day: 31 }, 0)).toBe(
      '2024-01-31',
    );
  });

  it('returns the next strictly-after slot, not the next month', () => {
    expect(nextRecurrenceOccurrence(monthly, '2024-02-01')).toBe('2024-02-15');
    expect(nextRecurrenceOccurrence(monthly, '2024-02-15')).toBe('2024-03-15');
    expect(nextRecurrenceOccurrence(monthly, '2024-01-31')).toBe('2024-02-15');
  });

  it('clamps a missing day without drifting the anchor', () => {
    const anchored = {
      ...monthly,
      month_day: 31,
      start_local_date: '2023-01-31',
    };
    expect(recurrenceOccurrenceAt(anchored, 0)).toBe('2023-01-31');
    expect(recurrenceOccurrenceAt(anchored, 1)).toBe('2023-02-28');
    expect(recurrenceOccurrenceAt(anchored, 2)).toBe('2023-03-31');
    const leap = { ...monthly, month_day: 31 };
    expect(recurrenceOccurrenceAt(leap, 0)).toBe('2024-01-31');
    expect(recurrenceOccurrenceAt(leap, 1)).toBe('2024-02-29');
    expect(recurrenceOccurrenceAt(leap, 2)).toBe('2024-03-31');
  });
});

describe('WP12 weekly ISO anchor', () => {
  it('anchors on the Monday of the start week and keeps the interval phase', () => {
    // Sun 2024-01-07 is in the ISO week whose Monday is 2024-01-01. That
    // Monday slot precedes the start, so interval 2 starts on 2024-01-15.
    const weekly: RecurrenceSchedule = {
      cadence: 'weekly',
      interval: 2,
      weekday: 1,
      month_day: null,
      start_local_date: '2024-01-07',
      end_local_date: null,
      due_date_offset_days: 0,
    };
    expect(recurrenceOccurrenceAt(weekly, 0)).toBe('2024-01-15');
    expect(recurrenceOccurrenceAt(weekly, 1)).toBe('2024-01-29');
    expect(recurrenceOccurrenceAt({ ...weekly, interval: 1 }, 0)).toBe(
      '2024-01-08',
    );
  });
});

describe('WP12 inclusive end and bounded catch-up', () => {
  it('returns the last valid slot for a query after the inclusive end', () => {
    const ended: RecurrenceSchedule = {
      ...daily,
      end_local_date: '2024-02-10',
    };
    expect(latestRecurrenceOccurrenceOnOrBefore(ended, '2024-03-01')).toBe(
      '2024-02-10',
    );
    expect(nextRecurrenceOccurrence(ended, '2024-02-09')).toBe('2024-02-10');
    expect(nextRecurrenceOccurrence(ended, '2024-02-10')).toBe(null);
    expect(recurrenceOccurrenceAt(ended, 41)).toBe(null);
  });

  it('computes a ten-year outage in constant time without skipped rows', () => {
    const longOutage: RecurrenceSchedule = {
      ...daily,
      start_local_date: '2000-01-01',
    };
    expect(latestRecurrenceOccurrenceOnOrBefore(longOutage, '2015-01-01')).toBe(
      '2015-01-01',
    );
    const monthlyOutage: RecurrenceSchedule = {
      ...monthly,
      month_day: 31,
      start_local_date: '2000-01-31',
    };
    expect(
      latestRecurrenceOccurrenceOnOrBefore(monthlyOutage, '2020-06-15'),
    ).toBe('2020-05-31');
  });
});

describe('WP12 strict-before predecessor', () => {
  it('returns the latest slot before an in-between query date', () => {
    // month_day 15 with a Jan 31 start: the slots are Feb 15 and Mar 15.
    // A Mar 1 query is not a slot, so the predecessor is Feb 15, not Jan 15.
    expect(previousRecurrenceOccurrence(monthly, '2024-03-01')).toBe(
      '2024-02-15',
    );
  });

  it('returns the last slot within a finite end for a query past the end', () => {
    const ended: RecurrenceSchedule = {
      ...daily,
      end_local_date: '2024-02-10',
    };
    expect(previousRecurrenceOccurrence(ended, '2024-03-01')).toBe(
      '2024-02-10',
    );
  });

  it('steps back when the query date is exactly a slot', () => {
    expect(previousRecurrenceOccurrence(daily, '2024-02-10')).toBe(
      '2024-02-09',
    );
  });

  it('returns null before the first eligible slot', () => {
    expect(previousRecurrenceOccurrence(monthly, '2024-01-31')).toBe(null);
  });
});

describe('WP12 supported calendar bounds', () => {
  it('handles years 0001-0099 without the Date.UTC two-digit-year trap', () => {
    const early: RecurrenceSchedule = {
      ...daily,
      start_local_date: '0001-01-01',
    };
    expect(recurrenceOccurrenceAt(early, 0)).toBe('0001-01-01');
    expect(latestRecurrenceOccurrenceOnOrBefore(early, '0099-12-31')).toBe(
      '0099-12-31',
    );
    const earlyMonthly: RecurrenceSchedule = {
      ...monthly,
      month_day: 31,
      start_local_date: '0099-01-31',
    };
    expect(recurrenceOccurrenceAt(earlyMonthly, 1)).toBe('0099-02-28');
  });

  it('returns null instead of inventing a date past the upper boundary', () => {
    const lastDays: RecurrenceSchedule = {
      ...daily,
      start_local_date: '9999-12-30',
    };
    expect(recurrenceOccurrenceAt(lastDays, 0)).toBe('9999-12-30');
    expect(recurrenceOccurrenceAt(lastDays, 1)).toBe('9999-12-31');
    expect(recurrenceOccurrenceAt(lastDays, 2)).toBe(null);
    expect(nextRecurrenceOccurrence(lastDays, '9999-12-31')).toBe(null);
    expect(recurrenceDueDate('9999-12-25', 10)).toBe(null);
    expect(recurrenceDueDate('2024-05-01', 0)).toBe('2024-05-01');
  });
});

describe('WP12 zones and negative cases', () => {
  it('keeps authored dates independent of DST and separate zones', () => {
    // The same instant is a different local day in each zone, but the authored
    // occurrence dates never change: the calendar works on local date strings.
    const instant = new Date('2024-01-01T04:30:00Z');
    expect(reminderLocalDate(instant, 'America/New_York')).toBe('2023-12-31');
    expect(reminderLocalDate(instant, 'Asia/Tokyo')).toBe('2024-01-01');
    const aroundDst: RecurrenceSchedule = {
      ...daily,
      start_local_date: '2024-03-08',
    };
    expect(recurrenceOccurrenceAt(aroundDst, 0)).toBe('2024-03-08');
    expect(recurrenceOccurrenceAt(aroundDst, 1)).toBe('2024-03-09');
    expect(recurrenceOccurrenceAt(aroundDst, 2)).toBe('2024-03-10');
  });

  it('rejects invalid schedules and impossible dates', () => {
    expect(recurrenceOccurrenceAt({ ...daily, interval: 0 }, 0)).toBe(null);
    expect(recurrenceOccurrenceAt(daily, -1)).toBe(null);
    expect(latestRecurrenceOccurrenceOnOrBefore(daily, 'not-a-date')).toBe(
      null,
    );
    expect(recurrenceDueDate('2024-02-30', 0)).toBe(null);
    expect(recurrenceDueDate('2024-05-01', -1)).toBe(null);
    expect(recurrenceOccurrenceAt({ ...monthly, month_day: null }, 0)).toBe(
      null,
    );
    expect(
      recurrenceOccurrenceAt(
        { ...monthly, cadence: 'weekly', weekday: null },
        0,
      ),
    ).toBe(null);
  });
});
