import { describe, expect, it } from 'vitest';
import {
  formatDateOnly,
  formatInstant,
  formatUtcOffset,
  parseInstant,
  resolveTimezone,
} from './format.js';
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

describe('parseInstant', () => {
  it('returns epoch milliseconds for an explicit instant', () => {
    expect(parseInstant(instant)).toBe(Date.parse(instant));
  });

  it('truncates microseconds beyond millisecond precision', () => {
    expect(parseInstant('2024-06-15T12:34:56.999999Z')).toBe(
      parseInstant('2024-06-15T12:34:56.999Z'),
    );
  });

  it('accepts a numeric offset', () => {
    expect(parseInstant('2024-06-15T12:34:56+02:00')).toBe(
      Date.parse('2024-06-15T12:34:56+02:00'),
    );
  });

  it('keeps the permissive parsing that formatInstant has always used', () => {
    // JavaScript rolls an impossible authored day over; the timing views use
    // `parseTaskInstant` when they need to reject such a value instead of
    // showing a normalised date.
    expect(parseInstant('2026-02-31T12:00:00Z')).toBe(
      Date.parse('2026-02-31T12:00:00Z'),
    );
  });

  it('preserves a numeric offset and fractional seconds', () => {
    expect(parseInstant('2024-02-29T12:00:00.123456+01:00')).not.toBeNull();
    expect(parseInstant('2024-02-29T12:00:00.123456+01:00')).toBe(
      parseInstant('2024-02-29T12:00:00.123+01:00'),
    );
    expect(parseInstant('2024-02-29T12:00:00.123456+01:00')).toBe(
      Date.parse('2024-02-29T12:00:00.123+01:00'),
    );
  });

  it('returns null for values that are not explicit instants', () => {
    for (const value of [
      'not-a-date',
      '2026-11-15',
      '2026-11-15T12:00:00',
      '2026-11-15T12:00',
      '2026-11-15 12:00:00Z',
      '',
    ]) {
      expect(parseInstant(value)).toBeNull();
    }
  });
});

describe('formatUtcOffset', () => {
  it('reports the instant-specific offset across a daylight-saving fall-back', () => {
    expect(
      formatUtcOffset(Date.parse('2024-10-27T00:30:00.000Z'), 'Europe/Berlin'),
    ).toBe('UTC+02:00');
    expect(
      formatUtcOffset(Date.parse('2024-10-27T01:30:00.000Z'), 'Europe/Berlin'),
    ).toBe('UTC+01:00');
  });

  it('reports a fixed offset and falls back to UTC for an invalid zone', () => {
    expect(
      formatUtcOffset(Date.parse('2024-01-01T12:00:00Z'), 'Asia/Tokyo'),
    ).toBe('UTC+09:00');
    expect(formatUtcOffset(Date.parse('2024-01-01T12:00:00Z'), 'UTC')).toBe(
      'UTC+00:00',
    );
    expect(
      formatUtcOffset(Date.parse('2024-01-01T12:00:00Z'), 'Not/AZone'),
    ).toBe('UTC+00:00');
  });
});

describe('resolveTimezone', () => {
  it('keeps a valid IANA zone and falls back to UTC otherwise', () => {
    expect(resolveTimezone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(resolveTimezone('UTC')).toBe('UTC');
    expect(resolveTimezone('Not/AZone')).toBe('UTC');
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
