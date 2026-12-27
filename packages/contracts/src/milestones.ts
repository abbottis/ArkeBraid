import { z } from 'zod';

/**
 * WP13: optional project-scoped milestone planning contracts.
 *
 * A milestone is a pure planning group with an optional authored calendar-day
 * target. It carries no lifecycle, claim, readiness, dependency or review
 * semantics and never changes task state. One optional link associates a task
 * with at most one milestone; the association lives in its own scoped table,
 * so the existing task table and every existing task wire shape stay
 * byte-identical.
 *
 * These schemas are additive and transport-neutral: the domain validates the
 * same objects before any SQL, and a later route slice can reuse them without
 * changing an existing contract.
 */

export const milestoneStateSchema = z.enum(['active', 'archived']);
export const milestoneVersionSchema = z
  .number()
  .int()
  .min(1)
  .max(2_147_483_647);

/**
 * An authored calendar day: no year zero, no BC, no infinity and never beyond
 * 9999-12-31. It is a date, never an instant, so it is invariant across
 * time zones.
 */
export const milestoneTargetDateSchema = z.iso
  .date()
  .regex(
    /^(?!0000-)/,
    'A milestone target is a calendar date with no year zero and no time.',
  )
  .refine(
    (value) => value <= '9999-12-31',
    'A milestone target is at most 9999-12-31.',
  );

// The shared authored-text rule (no NUL, no unpaired surrogate) is re-applied
// here because those helpers are not exported and the existing core contracts
// must stay byte-identical. Milestone limits are Unicode code points, so the
// unit ceiling is doubled: an astral code point is two UTF-16 units and the
// code-point refine is the real bound.
const invalidSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const supportedText = (value: string) =>
  !value.includes('\0') && !invalidSurrogate.test(value);

const milestoneText = (limit: number) =>
  z
    .string()
    .max(limit * 2, `At most ${limit} Unicode code points.`)
    .refine(supportedText, 'Text must not contain NUL or unpaired surrogates.')
    .refine(
      (value) => Array.from(value).length <= limit,
      `At most ${limit} Unicode code points.`,
    );

/** Authored name and description use the shared Unicode/bounds policy. */
export const milestoneNameSchema = milestoneText(200).refine(
  (value) => /\S/u.test(value),
  'A name is required.',
);
export const milestoneDescriptionSchema = milestoneText(2_000);

const milestoneLimitSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .refine((value) => !/\s/u.test(value))
  .transform(Number)
  .pipe(z.number().int().min(1).max(50))
  .default(20);

const milestoneCursorSchema = z
  .string()
  .max(1_024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

const milestoneFlagSchema = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((value) => value === 'true'),
]);

export const milestoneCreateInputSchema = z.strictObject({
  name: milestoneNameSchema,
  description: milestoneDescriptionSchema.default(''),
  target_date: milestoneTargetDateSchema.nullable().default(null),
});

export const milestonePatchInputSchema = z
  .strictObject({
    expected_version: milestoneVersionSchema,
    name: milestoneNameSchema.optional(),
    description: milestoneDescriptionSchema.optional(),
    // `null` clears a previously authored target; omitting the key leaves it.
    target_date: milestoneTargetDateSchema.nullable().optional(),
  })
  .refine(
    (patch) =>
      patch.name !== undefined ||
      patch.description !== undefined ||
      patch.target_date !== undefined,
    'At least one of name, description or target_date is required.',
  );

export const milestoneArchiveInputSchema = z.strictObject({
  expected_version: milestoneVersionSchema,
  archived: z.boolean(),
});

export const milestoneListQuerySchema = z.strictObject({
  limit: milestoneLimitSchema,
  cursor: milestoneCursorSchema.optional(),
  /** Archived rows are strictly opt-in; the default list is active only. */
  archived: milestoneFlagSchema.optional(),
});

const milestoneSummaryObjectSchema = z.strictObject({
  id: z.uuid(),
  project_id: z.uuid(),
  state: milestoneStateSchema,
  name: milestoneNameSchema,
  description: milestoneDescriptionSchema,
  target_date: milestoneTargetDateSchema.nullable(),
  version: milestoneVersionSchema,
  created_by_id: z.uuid(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  archived_at: z.iso.datetime().nullable(),
  archived_by_id: z.uuid().nullable(),
});

/**
 * Mirrors the database `project_milestones_archived_shape` check: an active
 * row carries no archive pair and an archived row carries both halves.
 */
const archivedShape = (row: {
  state: MilestoneState;
  archived_at: string | null;
  archived_by_id: string | null;
}) =>
  (row.state === 'active' &&
    row.archived_at === null &&
    row.archived_by_id === null) ||
  (row.state === 'archived' &&
    row.archived_at !== null &&
    row.archived_by_id !== null);

export const milestoneSummarySchema = milestoneSummaryObjectSchema.refine(
  archivedShape,
  'An active milestone has no archive pair; an archived one has both.',
);

/**
 * Derived, scoped progress over the tasks assigned to a milestone. `total` is
 * the denominator: it excludes trashed tasks and excludes cancelled tasks,
 * which are reported separately. A reopened task returns to `open` and stays
 * in the denominator. An empty denominator is not the same as complete.
 */
export const milestoneProgressSchema = z
  .strictObject({
    total: z.number().int().min(0),
    open: z.number().int().min(0),
    in_progress: z.number().int().min(0),
    done: z.number().int().min(0),
    cancelled: z.number().int().min(0),
    complete: z.boolean(),
  })
  .refine(
    (progress) =>
      progress.total === progress.open + progress.in_progress + progress.done,
    'total is the open, in-progress and done counts only.',
  )
  .refine(
    (progress) =>
      progress.complete ===
      (progress.total > 0 && progress.done === progress.total),
    'complete requires a non-empty denominator with every task done.',
  );

export const milestoneRecordSchema = milestoneSummaryObjectSchema
  .extend({ progress: milestoneProgressSchema })
  .refine(
    archivedShape,
    'An active milestone has no archive pair; an archived one has both.',
  );

export const milestoneListResponseSchema = z.strictObject({
  milestones: z.array(milestoneSummarySchema).max(50),
  returned: z.number().int().min(0).max(50),
  next_cursor: milestoneCursorSchema.nullable(),
});

/**
 * The explicit one-task membership command payload. The task is the command
 * selector, so it is not repeated here. `null` removes the association; a UUID
 * assigns or moves the task. This is deliberately not a task PATCH field: the
 * existing task table and every old task wire shape stay byte-identical.
 */
export const milestoneMembershipInputSchema = z.strictObject({
  milestone_id: z.uuid().nullable(),
});

/**
 * The read-back of one task's optional association. `milestone_id: null` means
 * unassigned. `task_version` is the task's optimistic version from the same
 * locked snapshot, so an HTTP layer can emit the task ETag without an
 * unlocked reread. The association is read normally even when its milestone
 * is archived, because archived planning history stays readable.
 */
export const milestoneMembershipSchema = z.strictObject({
  task_id: z.uuid(),
  project_id: z.uuid(),
  milestone_id: z.uuid().nullable(),
  // Same inclusive bounds as every other optimistic version in the API.
  task_version: milestoneVersionSchema,
});

export type MilestoneState = z.infer<typeof milestoneStateSchema>;
export type MilestoneCreateInput = z.infer<typeof milestoneCreateInputSchema>;
export type MilestonePatchInput = z.infer<typeof milestonePatchInputSchema>;
export type MilestoneArchiveInput = z.infer<typeof milestoneArchiveInputSchema>;
export type MilestoneListQuery = z.infer<typeof milestoneListQuerySchema>;
export type MilestoneSummary = z.infer<typeof milestoneSummarySchema>;
export type MilestoneProgress = z.infer<typeof milestoneProgressSchema>;
export type MilestoneRecord = z.infer<typeof milestoneRecordSchema>;
export type MilestoneListResponse = z.infer<typeof milestoneListResponseSchema>;
export type MilestoneMembershipInput = z.infer<
  typeof milestoneMembershipInputSchema
>;
export type MilestoneMembership = z.infer<typeof milestoneMembershipSchema>;
