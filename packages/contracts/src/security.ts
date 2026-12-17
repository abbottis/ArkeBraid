import { z } from 'zod';

// TOTP codes and `XXXXX-XXXXX` recovery codes share one bounded alphabet.
export const mfaCodeSchema = z
  .string()
  .trim()
  .min(6)
  .max(32)
  .regex(/^[A-Za-z0-9-]+$/);

export const mfaStatusResponseSchema = z.strictObject({
  enabled: z.boolean(),
  verified_at: z.iso.datetime().nullable(),
  remaining_recovery_codes: z.number().int().nonnegative(),
  oidc_linked: z.boolean(),
  oidc_configured: z.boolean(),
});

export const mfaEnrollResponseSchema = z.strictObject({
  secret: z.string().min(16).max(128),
  otpauth_uri: z.string().startsWith('otpauth://totp/'),
});

export const mfaCodeRequestSchema = z.strictObject({
  code: mfaCodeSchema,
});

export const mfaConfirmResponseSchema = z.strictObject({
  enabled: z.literal(true),
  recovery_codes: z.array(z.string().min(8).max(32)).min(1).max(16),
});

export const mfaDisableResponseSchema = z.strictObject({
  enabled: z.literal(false),
});

export const oidcConfigResponseSchema = z.strictObject({
  enabled: z.boolean(),
});

export const oidcStartResponseSchema = z.strictObject({
  authorization_url: z.string().url(),
});

export const oidcCallbackRequestSchema = z.strictObject({
  code: z.string().trim().min(1).max(2048),
  state: z.string().trim().min(16).max(256),
});

export const oidcUnlinkResponseSchema = z.strictObject({
  oidc_linked: z.literal(false),
});

export type MfaCode = z.infer<typeof mfaCodeSchema>;
export type MfaStatusResponse = z.infer<typeof mfaStatusResponseSchema>;
export type MfaEnrollResponse = z.infer<typeof mfaEnrollResponseSchema>;
export type MfaCodeRequest = z.infer<typeof mfaCodeRequestSchema>;
export type MfaConfirmResponse = z.infer<typeof mfaConfirmResponseSchema>;
export type MfaDisableResponse = z.infer<typeof mfaDisableResponseSchema>;
export type OidcConfigResponse = z.infer<typeof oidcConfigResponseSchema>;
export type OidcStartResponse = z.infer<typeof oidcStartResponseSchema>;
export type OidcCallbackRequest = z.infer<typeof oidcCallbackRequestSchema>;
export type OidcUnlinkResponse = z.infer<typeof oidcUnlinkResponseSchema>;
