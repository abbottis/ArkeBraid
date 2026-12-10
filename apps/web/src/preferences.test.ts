import { describe, expect, it } from 'vitest';
import { preferenceChanges, validTimezone } from './preferences.js';

const fallback = {
  locale: 'en',
  theme: 'system',
  timezone: 'UTC',
  version: 4,
  timezone_fallback: true,
} as const;

describe('preference intent', () => {
  it('preserves an unrecognized stored timezone when changing language or theme', () => {
    expect(
      preferenceChanges(
        { locale: 'fr', theme: 'dark', timezone: 'UTC' },
        fallback,
        false,
      ),
    ).toEqual({ locale: 'fr', theme: 'dark' });
  });
  it('permits an explicit repair to the same displayed UTC fallback', () => {
    expect(
      preferenceChanges(
        { locale: 'en', theme: 'system', timezone: 'UTC' },
        fallback,
        true,
      ),
    ).toEqual({ timezone: 'UTC' });
  });
  it('does not overwrite a newly saved timezone when the retained draft never edited it', () => {
    expect(
      preferenceChanges(
        { locale: 'de', theme: 'system', timezone: 'UTC' },
        { ...fallback, timezone: 'Europe/Paris', timezone_fallback: false },
        false,
      ),
    ).toEqual({ locale: 'de' });
  });
  it('uses the same IANA boundary as the server', () => {
    expect(validTimezone('+01:00')).toBe(false);
    expect(validTimezone('Europe/Berlin')).toBe(true);
    expect(validTimezone('Unknown/Place')).toBe(false);
  });
});
