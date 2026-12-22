import { describe, expect, it } from 'vitest';
import { formatInstant } from '@arkebraid/i18n';
import { formatTaskInstant, parseTaskInstant } from './taskInstant.js';

const instant = '2024-11-25T15:30:00Z';

describe('formatTaskInstant', () => {
  it('formats with the stored locale and explicit zone', () => {
    expect(
      formatTaskInstant(instant, { locale: 'de', timezone: 'Europe/Berlin' }),
    ).toBe(formatInstant(instant, 'de', 'Europe/Berlin'));
  });

  it('uses the stored zone instead of the machine-local zone', () => {
    // 15:30Z is 16:30 in Europe/Berlin (UTC+1 in November).
    expect(
      formatTaskInstant(instant, { locale: 'de', timezone: 'Europe/Berlin' }),
    ).toContain('16:30');
  });

  it('falls back to UTC when the stored timezone is unknown', () => {
    expect(
      formatTaskInstant(instant, {
        locale: 'en',
        timezone: 'Mars/Olympus_Mons',
      }),
    ).toBe(formatInstant(instant, 'en', 'UTC'));
  });

  it('falls back to UTC for an empty stored timezone', () => {
    expect(formatTaskInstant(instant, { locale: 'en', timezone: '' })).toBe(
      formatInstant(instant, 'en', 'UTC'),
    );
  });

  it('returns the raw value when it is not a valid instant', () => {
    expect(
      formatTaskInstant('not-a-date', { locale: 'en', timezone: 'UTC' }),
    ).toBe('not-a-date');
  });
});

describe('parseTaskInstant', () => {
  it('returns epoch milliseconds for a valid explicit instant', () => {
    expect(parseTaskInstant(instant)).toBe(Date.parse(instant));
  });

  it('preserves a numeric offset and fractional seconds', () => {
    expect(parseTaskInstant('2024-02-29T12:00:00.123456+01:00')).toBe(
      Date.parse('2024-02-29T12:00:00.123+01:00'),
    );
  });

  it('accepts a valid leap day', () => {
    expect(parseTaskInstant('2024-02-29T12:00:00Z')).toBe(
      Date.parse('2024-02-29T12:00:00Z'),
    );
  });

  it('returns null for an impossible authored calendar day', () => {
    for (const value of [
      '2026-02-31T12:00:00Z',
      '2024-02-30T12:00:00Z',
      '2026-04-31T12:00:00Z',
      '2026-13-01T12:00:00Z',
    ]) {
      expect(parseTaskInstant(value)).toBeNull();
    }
  });

  it('returns null for values that are not explicit instants', () => {
    for (const value of [
      'not-a-date',
      '2026-11-15',
      '2026-11-15T12:00:00',
      '',
    ]) {
      expect(parseTaskInstant(value)).toBeNull();
    }
  });
});
