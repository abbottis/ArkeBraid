import { z } from 'zod';
import { authoredTextSchema } from './core.js';
import { criterionDigestSchema } from './evidence.js';

/**
 * WP09 slice 1: optional human review contracts.
 *
 * Review is an opt-in project policy. An absent policy revision is `direct`,
 * which is the unchanged default: ordinary completion keeps working exactly as
 * before. A `review` policy makes a submission a separate, immutable request
 * that a different current active human owner or project maintainer accepts or
 * sends back for changes.
 *
 * These schemas describe three append-only records and one current-state
 * pointer:
 *
 * - `project_review_policies` are immutable policy revisions. The highest
 *   `revision_version` is the current policy; no row means `direct`.
 * - `task_reviews` is an immutable request bound to the exact immutable WP08
 *   submission, task version, criterion identity and claim generation that
 *   produced it. `expected_task_version` is the task version after the
 *   submission transition and is stored separately from the input version.
 * - `task_review_decisions` is at most one immutable decision per request,
 *   carrying the original authenticated reviewer and reason.
 * - `task_review_pending` is the mutable current-state pointer that enforces
 *   one pending request per task; it is not history.
 *
 * The request never carries authority on its own: a decision resolves the
 * current pending pointer under the canonical project lock, so a stale or
 * unconfirmed request cannot be accepted.
 */

const unpairedSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

const supportedText = (value: string): boolean =>
  !value.includes('\0') && !unpairedSurrogate.test(value);

const text = (limit: number) =>
  z
    .string()
    .refine((value) => Array.from(value).length <= limit)
    .refine(supportedText);

const nonblankText = (limit: number) =>
  text(limit).refine((value) => value.trim().length > 0);

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

/** The only acceptance-criterion reference a review request can bind. */
export const reviewCriterionRefSchema = z.literal('acceptance_criteria');

export const projectReviewModeSchema = z.enum(['direct', 'review']);

/**
 * The current policy projection. `revision_id` and `revision_version` are null
 * when no revision exists, which is exactly the unchanged `direct` default.
 */
export const projectReviewPolicySchema = z.strictObject({
  project_id: z.uuid(),
  mode: projectReviewModeSchema,
  revision_id: z.uuid().nullable(),
  revision_version: positiveInteger.nullable(),
  actor_id: z.uuid().nullable(),
  changed_at: z.iso.datetime().nullable(),
});

/** Owner-only activation command. `direct` removes the opt-in. */
export const projectReviewPolicyCommandSchema = z.strictObject({
  mode: projectReviewModeSchema,
});

export const taskReviewRequestSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  task_id: z.uuid(),
  submission_id: z.uuid(),
  /** The frozen completion mode the submission reused. */
  mode: z.enum(['claimed', 'quick', 'grouping']),
  request_version: positiveInteger,
  task_version: positiveInteger,
  expected_task_version: positiveInteger,
  criterion_ref: reviewCriterionRefSchema,
  criterion_version: nonblankText(64),
  criterion_digest: criterionDigestSchema,
  criterion_text: text(20_000),
  criteria_missing: z.boolean(),
  generation: z.uuid().nullable(),
  requested_by_id: z.uuid(),
  requested_at: z.iso.datetime(),
  restored: z.boolean(),
});

export const taskReviewDecisionKindSchema = z.enum([
  'accepted',
  'changes_requested',
]);

export const taskReviewDecisionSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  task_id: z.uuid(),
  request_id: z.uuid(),
  decision: taskReviewDecisionKindSchema,
  reviewer_id: z.uuid(),
  reason: text(1_000),
  decided_at: z.iso.datetime(),
  restored: z.boolean(),
});

export const taskReviewStatusSchema = z.enum([
  'pending',
  'accepted',
  'changes_requested',
]);

/**
 * The bounded review projection: one request plus its at-most-one decision.
 *
 * `status` is null for a restored request that has no decision: a restored
 * request is history, never a live pending pointer, so the frozen projection
 * must not claim pending authority for it.
 */
export const taskReviewSchema = z.strictObject({
  request: taskReviewRequestSchema,
  decision: taskReviewDecisionSchema.nullable(),
  status: taskReviewStatusSchema.nullable(),
});

/**
 * Acceptance carries an optional reason; the reviewer is server-attributed.
 * `request_id` names the request the caller saw: it is never authority by
 * itself, because the kernel re-resolves it against the live pending pointer.
 */
export const taskReviewAcceptanceSchema = z.strictObject({
  request_id: z.uuid(),
  reason: authoredTextSchema(1_000).optional(),
});

/**
 * The explicit review-submit command. It reuses the existing completion
 * eligibility of its mode: `claimed` needs the current holder and generation,
 * `quick` is the human claim-free path and `grouping` needs finished children.
 */
export const taskReviewSubmitSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('claimed'),
    generation: z.uuid(),
    result: text(20_000),
  }),
  z.strictObject({
    mode: z.literal('quick'),
    result: text(20_000),
  }),
  z.strictObject({
    mode: z.literal('grouping'),
    result: text(20_000),
  }),
]);

/** A change request requires a nonblank reason. */
export const taskReviewChangeRequestSchema = z.strictObject({
  request_id: z.uuid(),
  reason: authoredTextSchema(1_000)
    .min(1)
    .refine((value) => /\S/u.test(value)),
});

/**
 * Bounded, append-only review history for one task. Oldest/newest ordering is
 * explicit so a caller can page deterministically in either direction.
 */
export const reviewHistoryQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['oldest', 'newest']).default('newest'),
});

export const taskReviewHistorySchema = z.strictObject({
  items: z.array(taskReviewSchema),
  next_cursor: z.string().nullable(),
  has_more: z.boolean(),
});

/**
 * The immutable detail of one request: the exact frozen submission result and
 * criterion text a reviewer must decide on. It is read from the append-only
 * submission row, so a later task edit can never change what was reviewed.
 */
export const taskReviewRequestDetailSchema = taskReviewRequestSchema.extend({
  result: text(20_000),
  submitter_id: z.uuid(),
  submitted_at: z.iso.datetime(),
});

export const taskReviewBindingSchema = z.enum(['direct', 'review']);

/**
 * Task-scoped review eligibility for the calling principal.
 *
 * `binding` is the server's decision for this task: a client never infers a
 * pinned claim from the project policy or from an unrelated submission list.
 * `can_decide` is the authority half only; the kernel still re-checks every
 * mutable precondition under the canonical project lock before it accepts a
 * decision.
 */
export const taskReviewEligibilitySchema = z.strictObject({
  binding: taskReviewBindingSchema,
  pinned: z.boolean(),
  review_policy_revision_id: z.uuid().nullable(),
  can_submit: z.boolean(),
  can_decide: z.boolean(),
  project_role: z.enum(['owner', 'maintainer']).nullable(),
  decision_blocked_reason: z
    .enum([
      'submitter',
      'not_human',
      'not_pending',
      'not_reviewer',
      // The task state itself (paused/archived/trashed/blocked) currently
      // refuses a decision, independently of the caller's authority.
      'unavailable',
    ])
    .nullable(),
});

/**
 * The additive task-scoped review read used by the human UI. It combines the
 * current binding, the pending request (with its immutable result), the latest
 * decision and the caller's own eligibility in one response so no client has
 * to reconstruct a pinned state from another projection.
 */
export const taskReviewStatusViewSchema = z.strictObject({
  task_id: z.uuid(),
  task_version: positiveInteger,
  request: taskReviewRequestDetailSchema.nullable(),
  decision: taskReviewDecisionSchema.nullable(),
  status: taskReviewStatusSchema.nullable(),
  eligibility: taskReviewEligibilitySchema,
});

/**
 * One reviewable request in the caller's principal-scoped queue. It carries
 * the project identity and the caller's effective review role so a reviewer
 * can disclose where the request came from without a second lookup.
 */
export const reviewQueueItemSchema = z.strictObject({
  request_id: z.uuid(),
  submission_id: z.uuid(),
  task_id: z.uuid(),
  project_id: z.uuid(),
  project_name: z.string().min(1),
  project_role: z.enum(['owner', 'maintainer']),
  mode: z.enum(['claimed', 'quick', 'grouping']),
  task_version: z.number().int().positive(),
  expected_task_version: z.number().int().positive(),
  criterion_ref: z.string().min(1),
  criterion_version: z.string().min(1),
  criterion_digest: criterionDigestSchema,
  criteria_missing: z.boolean(),
  generation: z.uuid().nullable(),
  requested_by_id: z.uuid(),
  requested_at: z.iso.datetime(),
});

export const reviewQueueQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['oldest', 'newest']).default('newest'),
});

export const reviewQueueSchema = z.strictObject({
  items: z.array(reviewQueueItemSchema),
  next_cursor: z.string().nullable(),
  has_more: z.boolean(),
});

export type ProjectReviewMode = z.infer<typeof projectReviewModeSchema>;
export type ProjectReviewPolicy = z.infer<typeof projectReviewPolicySchema>;
export type ProjectReviewPolicyCommand = z.input<
  typeof projectReviewPolicyCommandSchema
>;
export type TaskReviewRequest = z.infer<typeof taskReviewRequestSchema>;
export type TaskReviewDecisionKind = z.infer<
  typeof taskReviewDecisionKindSchema
>;
export type TaskReviewDecision = z.infer<typeof taskReviewDecisionSchema>;
export type TaskReviewStatus = z.infer<typeof taskReviewStatusSchema>;
export type TaskReview = z.infer<typeof taskReviewSchema>;
export type TaskReviewAcceptance = z.input<typeof taskReviewAcceptanceSchema>;
export type TaskReviewSubmit = z.input<typeof taskReviewSubmitSchema>;
export type TaskReviewChangeRequest = z.input<
  typeof taskReviewChangeRequestSchema
>;
export type ReviewHistoryQuery = z.input<typeof reviewHistoryQuerySchema>;
export type TaskReviewHistory = z.infer<typeof taskReviewHistorySchema>;
export type TaskReviewRequestDetail = z.infer<
  typeof taskReviewRequestDetailSchema
>;
export type TaskReviewBinding = z.infer<typeof taskReviewBindingSchema>;
export type TaskReviewEligibility = z.infer<typeof taskReviewEligibilitySchema>;
export type TaskReviewStatusView = z.infer<typeof taskReviewStatusViewSchema>;
export type ReviewQueueItem = z.infer<typeof reviewQueueItemSchema>;
export type ReviewQueueQuery = z.input<typeof reviewQueueQuerySchema>;
export type ReviewQueue = z.infer<typeof reviewQueueSchema>;
