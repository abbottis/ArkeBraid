import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  taskIdSchema,
} from './core.js';
import { questionHistoryQuerySchema, questionIdSchema } from './questions.js';

const maxVersion = 2_147_483_647;
const count = z.number().int().min(0).max(maxVersion);
const nonblank = (limit: number) =>
  authoredTextSchema(limit)
    .min(1)
    .refine((value) => /\S/u.test(value));

/**
 * Payload captured when a delivery is created. Templates render this exact
 * snapshot on every retry, so later project/task edits cannot change an
 * already-queued email.
 */
export const notificationDeliveryPayloadSchema = z.strictObject({
  projectName: authoredNameSchema,
  actorName: authoredNameSchema,
  taskId: taskIdSchema.nullable(),
  taskNumber: z.number().int().positive().max(maxVersion).nullable(),
  taskTitle: authoredNameSchema.nullable(),
  questionId: questionIdSchema.nullable(),
});
export type NotificationDeliveryPayload = z.infer<
  typeof notificationDeliveryPayloadSchema
>;

export const notificationIdSchema = z.uuid();
export const notificationChannelSchema = z.enum(['email', 'telegram']);
export const notificationVerificationStartSchema = z.strictObject({
  destination: nonblank(254),
});
export const notificationVerificationConfirmSchema = z.strictObject({
  code: z.string().trim().min(4).max(32),
});
export const notificationVerificationStartResponseSchema = z.strictObject({
  channel: notificationChannelSchema,
  expires_at: z.iso.datetime(),
});
export const notificationPreferenceSchema = z.strictObject({
  enabled: z.boolean(),
  verified: z.boolean(),
  version: count,
});
export const notificationPreferencesResponseSchema = z.strictObject({
  channels: z.strictObject({
    email: notificationPreferenceSchema,
    telegram: notificationPreferenceSchema,
  }),
});
export const notificationPreferencePatchSchema = z.strictObject({
  enabled: z.boolean(),
});
export const notificationPreferenceResponseSchema = z.strictObject({
  channel: notificationChannelSchema,
  preference: notificationPreferenceSchema,
});

export const notificationInboxQuerySchema = questionHistoryQuerySchema.extend({
  state: z.enum(['all', 'unread']).default('all'),
  /**
   * Opt-in projection: the legacy default inbox never contains the review
   * events, so an existing parser keeps seeing exactly the items it saw
   * before. Only the human inbox opts in explicitly.
   */
  review: z.boolean().default(false),
  /**
   * A separate opt-in for the reminder item shape. It is independent of
   * `review`, and an omitted selector leaves the legacy inbox unchanged.
   */
  reminders: z.boolean().default(false),
});

/**
 * HTTP query values are strings. An omitted `review` selector keeps the legacy
 * inbox result byte-for-byte; only an explicit `review=true` projects the two
 * review events, which share the physical table but not the default shape.
 */
export const notificationInboxHttpQuerySchema = z.strictObject({
  // Paging values stay textual here; the domain re-validates them with the
  // shared strict limit contract.
  limit: z.string().optional(),
  cursor: z.string().optional(),
  state: z.enum(['all', 'unread']).default('all'),
  review: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  reminders: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export const notificationReviewEventSchema = z.enum([
  'task_review_requested',
  'task_review_decided',
]);

/**
 * WP10 reminder events carry explicit system provenance instead of an actor.
 * They are deliberately kept out of `notificationItemSchema`, so the legacy
 * item parser, the default inbox response and the read marker stay exactly as
 * before; the reminder projection opts in explicitly (see reminders.ts).
 */
export const notificationReminderEventSchema = z.enum([
  'task_due_reminder',
  'question_unanswered_reminder',
  'task_review_pending_reminder',
  'task_progress_stale_reminder',
]);

/**
 * The read marker uses the same explicit selector: a review row is only
 * reachable, and only returned, when the caller opts in. A legacy parser can
 * therefore never receive a review event from the unchanged default command.
 */
export const notificationReadHttpQuerySchema = z.strictObject({
  review: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  reminders: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
const fields = {
  id: notificationIdSchema,
  project_id: z.uuid(),
  project_name: authoredNameSchema,
  created_at: z.iso.datetime(),
  read_at: z.iso.datetime().nullable(),
};
export const notificationItemSchema = z.discriminatedUnion('event', [
  z.strictObject({
    ...fields,
    event: z.literal('task_assigned'),
    task_id: taskIdSchema,
    question_id: z.null(),
  }),
  z.strictObject({
    ...fields,
    event: notificationReviewEventSchema,
    task_id: taskIdSchema,
    question_id: z.null(),
  }),
  z.strictObject({
    ...fields,
    event: z.enum([
      'question_created',
      'question_reopened',
      'question_reassigned',
      'question_answered',
    ]),
    task_id: taskIdSchema.nullable(),
    question_id: questionIdSchema,
  }),
]);
/**
 * A reminder row has the same envelope but a distinct item shape. It is kept
 * separate from `notificationItemSchema` so the unchanged legacy parser still
 * rejects reminder events even if a row were ever misrouted.
 */
export const notificationReminderItemSchema = z.discriminatedUnion('event', [
  z.strictObject({
    ...fields,
    event: z.enum([
      'task_due_reminder',
      'task_review_pending_reminder',
      'task_progress_stale_reminder',
    ]),
    task_id: taskIdSchema,
    question_id: z.null(),
  }),
  z.strictObject({
    ...fields,
    event: z.literal('question_unanswered_reminder'),
    task_id: z.null(),
    question_id: questionIdSchema,
  }),
]);
/** The union is used only by the explicit reminder and combined projections. */
export const notificationProjectionItemSchema = z.union([
  notificationItemSchema,
  notificationReminderItemSchema,
]);
export const notificationListResponseSchema = z.strictObject({
  notifications: z.array(notificationItemSchema).max(100),
  returned: count,
  next_cursor: questionHistoryQuerySchema.shape.cursor.unwrap().nullable(),
});
export const notificationReadResponseSchema = z.strictObject({
  notification: notificationItemSchema,
});

/**
 * The reminder selector is a separate projection: only an explicit opt-in
 * parses the reminder item shape. The unchanged legacy schemas above still
 * reject a reminder event even if a row were ever misrouted.
 */
export const notificationReminderListResponseSchema = z.strictObject({
  notifications: z.array(notificationProjectionItemSchema).max(100),
  returned: count,
  next_cursor: questionHistoryQuerySchema.shape.cursor.unwrap().nullable(),
});
export const notificationReminderReadResponseSchema = z.strictObject({
  notification: notificationProjectionItemSchema,
});

export const notificationDeliveryStateSchema = z.enum([
  'pending',
  'processing',
  'sent',
  'failed',
  'dead_letter',
]);
// HTTP query values are strings. Reuse the strict decimal-text limit contract
// and convert it to the numeric domain value.
export const notificationDeliveryListQuerySchema = z.strictObject({
  limit: questionHistoryQuerySchema.shape.limit.default(100),
  state: z
    .enum(['all', 'pending', 'processing', 'sent', 'failed', 'dead_letter'])
    .default('all'),
});
const deliveryFields = {
  id: notificationIdSchema,
  notification_id: notificationIdSchema,
  channel: notificationChannelSchema,
  state: notificationDeliveryStateSchema,
  locale: z.enum(['en', 'de', 'es', 'fr']),
  template_version: count,
  attempts: count,
  created_at: z.iso.datetime(),
  last_attempt_at: z.iso.datetime().nullable(),
  next_attempt_at: z.iso.datetime().nullable(),
  sent_at: z.iso.datetime().nullable(),
  last_error_code: z.string().max(64).nullable(),
};
export const notificationDeliveryItemSchema = z.strictObject(deliveryFields);
export const notificationDeliveryListResponseSchema = z.strictObject({
  deliveries: z.array(notificationDeliveryItemSchema).max(100),
  returned: count,
});
export const notificationDeliveryRetryResponseSchema = z.strictObject({
  delivery: notificationDeliveryItemSchema,
});

export type NotificationChannel = z.infer<typeof notificationChannelSchema>;
export type NotificationVerificationStart = z.infer<
  typeof notificationVerificationStartSchema
>;
export type NotificationVerificationConfirm = z.infer<
  typeof notificationVerificationConfirmSchema
>;
export type NotificationVerificationStartResponse = z.infer<
  typeof notificationVerificationStartResponseSchema
>;
export type NotificationPreference = z.infer<
  typeof notificationPreferenceSchema
>;
export type NotificationPreferencesResponse = z.infer<
  typeof notificationPreferencesResponseSchema
>;
export type NotificationPreferencePatch = z.infer<
  typeof notificationPreferencePatchSchema
>;
export type NotificationPreferenceResponse = z.infer<
  typeof notificationPreferenceResponseSchema
>;
export type NotificationInboxQuery = z.infer<
  typeof notificationInboxQuerySchema
>;
export type NotificationInboxHttpQuery = z.input<
  typeof notificationInboxHttpQuerySchema
>;
export type NotificationReviewEvent = z.infer<
  typeof notificationReviewEventSchema
>;
export type NotificationReminderEvent = z.infer<
  typeof notificationReminderEventSchema
>;
export type NotificationReadHttpQuery = z.input<
  typeof notificationReadHttpQuerySchema
>;
export type NotificationItem = z.infer<typeof notificationItemSchema>;
export type NotificationReminderItem = z.infer<
  typeof notificationReminderItemSchema
>;
export type NotificationProjectionItem = z.infer<
  typeof notificationProjectionItemSchema
>;
export type NotificationListResponse = z.infer<
  typeof notificationListResponseSchema
>;
export type NotificationReadResponse = z.infer<
  typeof notificationReadResponseSchema
>;
export type NotificationDeliveryState = z.infer<
  typeof notificationDeliveryStateSchema
>;
export type NotificationDeliveryListQuery = z.infer<
  typeof notificationDeliveryListQuerySchema
>;
export type NotificationDeliveryItem = z.infer<
  typeof notificationDeliveryItemSchema
>;
export type NotificationDeliveryListResponse = z.infer<
  typeof notificationDeliveryListResponseSchema
>;
export type NotificationDeliveryRetryResponse = z.infer<
  typeof notificationDeliveryRetryResponseSchema
>;
