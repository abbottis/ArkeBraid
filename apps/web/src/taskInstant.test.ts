import { describe, expect, it } from 'vitest';
import { formatInstant } from '@arkebraid/i18n';
import { formatTaskInstant } from './taskInstant.js';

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
