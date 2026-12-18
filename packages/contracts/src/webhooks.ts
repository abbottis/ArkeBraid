import { z } from 'zod';
import { authoredTextSchema } from './core.js';

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

// HTTP query values are strings. Reuse the strict decimal-text limit contract
// and convert it to the numeric domain value.
const limitQuery = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .refine((value) => !/\s/u.test(value))
  .transform(Number)
  .pipe(z.number().int().min(1).max(100))
  .default(50);

export const webhookIdSchema = z.uuid();

export const webhookEventTypeSchema = z.enum([
  'task.created',
  'task.ready',
  'task.claimed',
  'task.released',
  'task.handed_off',
  'task.completed',
  'question.created',
  'question.answered',
  'question.reopened',
  'idea.converted',
  'webhook.ping',
]);

// Outgoing delivery targets are absolute HTTPS URLs without userinfo, query
// credentials, fragments, whitespace, control characters or backslashes.
export const webhookUrlSchema = authoredTextSchema(2_048)
  .regex(/^https:\/\/[^/@\s]+(?:\/[^\s]*)?$/iu)
  .refine((value) => {
    if (/[\s\p{Cc}\\#]/u.test(value)) return false;
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        Boolean(url.hostname)
      );
    } catch {
      return false;
    }
  });

export const webhookNameSchema = authoredTextSchema(100)
  .min(1)
  .refine((value) => /\S/u.test(value));

export const webhookEndpointSchema = z.strictObject({
  id: webhookIdSchema,
  workspace_id: z.uuid(),
  project_id: z.uuid().nullable(),
  name: webhookNameSchema,
  url: webhookUrlSchema,
  secret_prefix: z.string().min(1).max(16),
  event_types: z.array(webhookEventTypeSchema).min(1).max(32),
  enabled: z.boolean(),
  version: positiveInteger,
  created_by_id: z.uuid(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const webhookEndpointCreateSchema = z.strictObject({
  project_id: z.uuid().nullable().default(null),
  name: webhookNameSchema,
  url: webhookUrlSchema,
  event_types: z
    .array(webhookEventTypeSchema)
    .min(1)
    .max(32)
    .refine((value) => new Set(value).size === value.length),
});

export const webhookEndpointPatchSchema = z
  .strictObject({
    name: webhookNameSchema.optional(),
    url: webhookUrlSchema.optional(),
    event_types: z
      .array(webhookEventTypeSchema)
      .min(1)
      .max(32)
      .refine((value) => new Set(value).size === value.length)
      .optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export const webhookSecretResponseSchema = z.strictObject({
  endpoint: webhookEndpointSchema,
  secret: z.string().min(16).max(200),
});

export const webhookListResponseSchema = z.strictObject({
  configured: z.boolean(),
  endpoints: z.array(webhookEndpointSchema),
  returned: integer,
});

export const webhookDeliveryStateSchema = z.enum([
  'pending',
  'processing',
  'sent',
  'failed',
  'dead_letter',
]);

export const webhookDeliverySchema = z.strictObject({
  id: webhookIdSchema,
  workspace_id: z.uuid(),
  project_id: z.uuid().nullable(),
  endpoint_id: webhookIdSchema,
  event_id: z.uuid(),
  event_type: webhookEventTypeSchema,
  idempotency_key: z.uuid(),
  state: webhookDeliveryStateSchema,
  attempts: integer,
  last_http_status: z.number().int().min(100).max(599).nullable(),
  last_error_code: z.string().max(64).nullable(),
  last_error_message: z.string().max(500).nullable(),
  created_at: z.iso.datetime(),
  last_attempt_at: z.iso.datetime().nullable(),
  next_attempt_at: z.iso.datetime().nullable(),
  sent_at: z.iso.datetime().nullable(),
});

export const webhookDeliveryListQuerySchema = z.strictObject({
  endpoint_id: webhookIdSchema.optional(),
  state: z
    .enum(['all', 'pending', 'processing', 'sent', 'failed', 'dead_letter'])
    .default('all'),
  event_type: webhookEventTypeSchema.optional(),
  limit: limitQuery,
});

export const webhookDeliveryListResponseSchema = z.strictObject({
  configured: z.boolean(),
  deliveries: z.array(webhookDeliverySchema).max(100),
  returned: integer,
});

export const webhookDeliveryRetryResponseSchema = z.strictObject({
  delivery: webhookDeliverySchema,
});

export const webhookPingResponseSchema = z.strictObject({
  delivery: webhookDeliverySchema,
});

export type WebhookId = z.infer<typeof webhookIdSchema>;
export type WebhookEventType = z.infer<typeof webhookEventTypeSchema>;
export type WebhookEndpoint = z.infer<typeof webhookEndpointSchema>;
export type WebhookEndpointCreate = z.infer<typeof webhookEndpointCreateSchema>;
export type WebhookEndpointPatch = z.infer<typeof webhookEndpointPatchSchema>;
export type WebhookSecretResponse = z.infer<typeof webhookSecretResponseSchema>;
export type WebhookListResponse = z.infer<typeof webhookListResponseSchema>;
export type WebhookDeliveryState = z.infer<typeof webhookDeliveryStateSchema>;
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;
export type WebhookDeliveryListQuery = z.infer<
  typeof webhookDeliveryListQuerySchema
>;
export type WebhookDeliveryListResponse = z.infer<
  typeof webhookDeliveryListResponseSchema
>;
export type WebhookDeliveryRetryResponse = z.infer<
  typeof webhookDeliveryRetryResponseSchema
>;
export type WebhookPingResponse = z.infer<typeof webhookPingResponseSchema>;
