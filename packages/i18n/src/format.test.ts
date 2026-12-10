import { describe, expect, it } from 'vitest';
import { formatDateOnly, formatInstant } from './format.js';
import { locales } from './locale.js';

const instant = '2024-06-15T12:34:56.000Z';

describe('formatInstant', () => {
  it('formats a UTC instant for every locale', () => {
    for (const locale of locales) {
      expect(formatInstant(instant, locale, 'UTC')).toBe(
        new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium',
          timeStyle: 'medium',
          timeZone: 'UTC',
        }).format(new Date(instant)),
      );
    }
  });

  it('honours an IANA time zone', () => {
    const expected = new Intl.DateTimeFormat('de', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'America/New_York',
    }).format(new Date(instant));

    expect(formatInstant(instant, 'de', 'America/New_York')).toBe(expected);
  });

  it('formats microsecond-precision API instants without changing the displayed second', () => {
    for (const zone of ['Z', '+02:00']) {
      const second = '2024-06-15T12:34:56';
      expect(
        formatInstant(`${second}.999999${zone}`, 'fr', 'Europe/Paris'),
      ).toBe(formatInstant(`${second}.999${zone}`, 'fr', 'Europe/Paris'));
    }
  });

  it('falls back to UTC for an invalid time zone', () => {
    expect(formatInstant(instant, 'en', 'Not/AZone')).toBe(
      formatInstant(instant, 'en', 'UTC'),
    );
  });

  it('rejects an invalid instant', () => {
    expect(() => formatInstant('not-a-date', 'en', 'UTC')).toThrow(RangeError);
  });

  it('rejects date-only and naive timestamps', () => {
    for (const value of [
      '2026-11-15',
      '2026-11-15T12:00:00',
      '2026-11-15T12:00',
      '2026-11-15 12:00:00Z',
    ]) {
      expect(() => formatInstant(value, 'en', 'UTC')).toThrow(RangeError);
    }
  });

  it('accepts an explicit numeric offset', () => {
    const offsetInstant = '2024-06-15T12:34:56+02:00';
    expect(formatInstant(offsetInstant, 'en', 'UTC')).toBe(
      new Intl.DateTimeFormat('en', {
        dateStyle: 'medium',
        timeStyle: 'medium',
        timeZone: 'UTC',
      }).format(new Date(offsetInstant)),
    );
  });
});

describe('formatDateOnly', () => {
  it('preserves the calendar day for every locale', () => {
    for (const locale of locales) {
      expect(formatDateOnly('2024-06-15', locale)).toBe(
        new Intl.DateTimeFormat(locale, {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(Date.UTC(2024, 5, 15))),
      );
    }
  });

  it('accepts a real leap day', () => {
    expect(() => formatDateOnly('2024-02-29', 'en')).not.toThrow();
  });

  it('rejects non-calendar days', () => {
    for (const value of [
      '2024-02-30',
      '2023-02-29',
      '2024-13-01',
      '2024-00-10',
      '2024-01-00',
    ]) {
      expect(() => formatDateOnly(value, 'en')).toThrow(RangeError);
    }
  });

  it('rejects values that are not YYYY-MM-DD', () => {
    for (const value of [
      '2024-6-15',
      '2024/06/15',
      '15-06-2024',
      '2024-06-15T00:00:00.000Z',
      '',
    ]) {
      expect(() => formatDateOnly(value, 'en')).toThrow(RangeError);
    }
  });
});
