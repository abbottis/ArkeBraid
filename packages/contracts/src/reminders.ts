import { z } from 'zod';

const maxVersion = 2_147_483_647;
const count = z.number().int().min(0).max(maxVersion);

/**
 * The four bounded WP10 reminder kinds. Each is an observation of current
 * state, never a transition, a liveness claim or a forced claim release.
 */
export const reminderKindSchema = z.enum([
  'due_tasks',
  'unanswered_questions',
  'review_pending',
  'stale_progress',
]);
export type ReminderKind = z.infer<typeof reminderKindSchema>;

/**
 * Silent per-human opt-in. An absent `reminder_preferences` row means every
 * flag is false and nothing is ever sent; the flags are independent of the
 * frozen preferences and of the default inbox projection, so an opt-in can be
 * reversed without touching any legacy default.
 */
export const reminderPreferencesSchema = z.strictObject({
  due_tasks: z.boolean(),
  unanswered_questions: z.boolean(),
  review_pending: z.boolean(),
  stale_progress: z.boolean(),
});
export type ReminderPreferences = z.infer<typeof reminderPreferencesSchema>;

export const reminderPreferencesResponseSchema = z.strictObject({
  reminders: reminderPreferencesSchema,
  // An absent row reads as the all-false version zero; the stored row starts
  // at one. Both are accepted so the response is total before any write.
  version: count,
});
export type ReminderPreferencesResponse = z.infer<
  typeof reminderPreferencesResponseSchema
>;

/**
 * A partial update of the silent opt-in. At least one kind must be supplied,
 * and an unknown field is rejected so a typo can never silently enable a kind.
 */
export const reminderPreferencesPatchSchema = reminderPreferencesSchema
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined));
export type ReminderPreferencesPatch = z.infer<
  typeof reminderPreferencesPatchSchema
>;
