import { z } from 'zod';

export const supportedLocales = ['en', 'de', 'es', 'fr'] as const;
export const supportedThemes = ['system', 'light', 'dark'] as const;
export const localeSchema = z.enum(supportedLocales);
export const themeSchema = z.enum(supportedThemes);

/** Resolve supported IANA names/aliases without inferring a zone from a locale. */
export function canonicalTimezone(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    value !== value.trim()
  )
    return null;
  try {
    const timezone = new Intl.DateTimeFormat('en', {
      timeZone: value,
    }).resolvedOptions().timeZone;
    // Modern Intl also accepts numeric offsets; the profile contract requires IANA/UTC.
    return timezone === 'UTC' ||
      /^[A-Za-z]+(?:\/[A-Za-z0-9._+-]+)+$/.test(timezone)
      ? timezone
      : null;
  } catch {
    return null;
  }
}

export const timezoneSchema = z
  .string()
  .max(128)
  .transform((value, context) => {
    const timezone = canonicalTimezone(value);
    if (timezone === null) {
      context.addIssue({
        code: 'custom',
        message: 'A supported IANA time zone is required.',
      });
      return z.NEVER;
    }
    return timezone;
  });

export const preferencePatchSchema = z
  .strictObject({
    locale: localeSchema.optional(),
    theme: themeSchema.optional(),
    timezone: timezoneSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export const preferencesSchema = z.strictObject({
  locale: localeSchema,
  theme: themeSchema,
  timezone: timezoneSchema,
  version: z.number().int().min(1).max(2_147_483_647),
  timezone_fallback: z.boolean(),
});

export const preferencesResponseSchema = z.strictObject({
  preferences: preferencesSchema,
});
export type PreferencePatch = z.infer<typeof preferencePatchSchema>;
export type Preferences = z.infer<typeof preferencesSchema>;
export type PreferencesResponse = z.infer<typeof preferencesResponseSchema>;
