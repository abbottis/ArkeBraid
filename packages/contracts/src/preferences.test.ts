import { describe, expect, it } from 'vitest';
import {
  canonicalTimezone,
  preferencePatchSchema,
  preferencesResponseSchema,
} from './preferences.js';

describe('preference input and presentation contract', () => {
  it.each(['en', 'de', 'es', 'fr'])(
    'accepts %s without inferring a timezone',
    (locale) => {
      expect(preferencePatchSchema.parse({ locale })).toEqual({ locale });
    },
  );
  it.each(['system', 'light', 'dark'])(
    'accepts %s without changing the locale',
    (theme) => {
      expect(preferencePatchSchema.parse({ theme })).toEqual({ theme });
    },
  );
  it('canonicalizes supported IANA aliases and UTC aliases', () => {
    expect(preferencePatchSchema.parse({ timezone: 'US/Eastern' })).toEqual({
      timezone: 'America/New_York',
    });
    expect(preferencePatchSchema.parse({ timezone: 'Etc/UTC' })).toEqual({
      timezone: 'UTC',
    });
    expect(canonicalTimezone('Europe/Berlin')).toBe('Europe/Berlin');
  });
  it.each(['', 'Not/A_Zone', ' Europe/Berlin', 'UTC+2', '+02:00', '-05:00'])(
    'rejects unsupported or non-IANA zone %j',
    (timezone) => {
      expect(preferencePatchSchema.safeParse({ timezone }).success).toBe(false);
      expect(canonicalTimezone(timezone)).toBeNull();
    },
  );
  it.each([
    {},
    { locale: undefined },
    { locale: 'it' },
    { theme: 'auto' },
    { timezone: null },
    { locale: 'de', principal_id: 'other' },
    { theme: 'dark', workspace_id: 'other' },
    { locale: 'de', version: 5 },
    { locale: 'de', timezone_fallback: false },
    { locale: ['de'] },
  ])('rejects empty, invalid or administrative patch fields %j', (patch) => {
    expect(preferencePatchSchema.safeParse(patch).success).toBe(false);
  });
  it('validates the fallback flag separately from the effective UTC timezone', () => {
    const response = {
      preferences: {
        locale: 'de',
        theme: 'system',
        timezone: 'UTC',
        version: 3,
        timezone_fallback: true,
      },
    };
    expect(preferencesResponseSchema.parse(response)).toEqual(response);
    expect(
      preferencesResponseSchema.safeParse({
        preferences: { ...response.preferences, version: 0 },
      }).success,
    ).toBe(false);
    expect(
      preferencesResponseSchema.safeParse({
        preferences: { ...response.preferences, version: 2_147_483_648 },
      }).success,
    ).toBe(false);
  });
});
