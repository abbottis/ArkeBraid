import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  repoUrlSchema,
  taskLifecycleSchema,
} from './core.js';
import { handoffReceiptSchema } from './questions.js';
import {
  decisionEventSchema,
  decisionOriginSchema,
  decisionStateSchema,
} from './decisions.js';
import { exportExternalLinkSchema } from './links.js';
import { exportArtifactReferenceSchema } from './artifacts.js';
import {
  evidenceArtifactSnapshotSchema,
  evidenceSourceProvenanceSchema,
  evidenceVerdictSchema,
} from './evidence.js';
import {
  labelColorSchema,
  labelDescriptionSchema,
  labelIdSchema,
  labelNameSchema,
} from './labels.js';
import {
  recurrenceCadenceSchema,
  recurrenceDueOffsetSchema,
  recurrenceIntervalSchema,
  recurrenceLocalDateSchema,
  recurrenceMonthDaySchema,
  recurrencePlannedSchema,
  recurrenceStateSchema,
  recurrenceWeekdaySchema,
} from './recurrence.js';
import { canonicalTimezone } from './preferences.js';
import {
  milestoneDescriptionSchema,
  milestoneNameSchema,
  milestoneStateSchema,
  milestoneTargetDateSchema,
} from './milestones.js';
import { estimateMinutesSchema } from './task-planning.js';

const integer = z.number().int().min(0).max(2_147_483_647);
const nonNegInt = integer;
const positiveInt = integer.min(1);
const uuid = z.uuid();
const instant = z.iso.datetime();
/**
 * UTC instant as the database projects it for V4 evidence matching: at most
 * six fractional digits. PostgreSQL timestamps have microsecond precision, so
 * more precision is unsupported and must be rejected rather than truncated.
 */
const sourceInstant = instant.refine(
  (value) => {
    const fraction = /\.(\d+)Z$/u.exec(value)?.[1];
    return fraction === undefined || fraction.length <= 6;
  },
  { message: 'At most six fractional digits are supported.' },
);
// PostgreSQL DATE has no year zero; calendar strings stay timezone independent.
const calendarDate = z.iso.date().regex(/^(?!0000-)/);

/**
 * Versioned, credential-free project export contract (`schema_version: 1`).
 *
 * Every exported reference uses the target's stable id so a conservative
 * round-trip import can merge records without copying secrets, sessions,
 * tokens or notification bindings. Referential integrity and acyclicity are
 * validated separately by `validateProjectExportBundle`.
 */
export const exportParticipantSchema = z.strictObject({
  id: uuid,
  kind: z.enum(['human', 'agent']),
  display_name: authoredTextSchema(200),
});

export const exportLabelSchema = z.strictObject({
  id: labelIdSchema,
  name: labelNameSchema,
  color: labelColorSchema,
  description: labelDescriptionSchema,
  created_at: instant,
  updated_at: instant,
});

export const exportIdeaSchema = z.strictObject({
  id: uuid,
  title: authoredNameSchema,
  description: authoredTextSchema(20_000),
  created_by_id: uuid,
  label_ids: z.array(labelIdSchema).max(20),
  created_at: instant,
  updated_at: instant,
  converted_at: instant.nullable(),
  converted_by_id: uuid.nullable(),
  trashed_at: instant.nullable(),
  trashed_by_id: uuid.nullable(),
});

export const exportManualBlockerSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  reason: authoredTextSchema(1_000).min(1),
  set_by_id: uuid,
  set_at: instant,
  cleared_by_id: uuid.nullable(),
  cleared_at: instant.nullable(),
});

export const exportTaskCompletionSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  author_id: uuid,
  result: authoredTextSchema(20_000),
  created_at: instant,
});

export const exportTaskSchema = z.strictObject({
  id: uuid,
  number: positiveInt,
  title: authoredNameSchema,
  description: authoredTextSchema(20_000),
  acceptance_criteria: authoredTextSchema(20_000),
  lifecycle: taskLifecycleSchema,
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  position: nonNegInt,
  due_date: calendarDate.nullable(),
  pull_enabled: z.boolean(),
  parent_id: uuid.nullable(),
  origin_idea_id: uuid.nullable(),
  assignee_id: uuid.nullable(),
  created_by_id: uuid,
  label_ids: z.array(labelIdSchema).max(20),
  trashed_at: instant.nullable(),
  trashed_by_id: uuid.nullable(),
  created_at: instant,
  updated_at: instant,
});

export const exportDependencySchema = z.strictObject({
  prerequisite_task_id: uuid,
  dependent_task_id: uuid,
  created_by_id: uuid,
  created_at: instant,
});

// Prepared for external project/task references (block D).
export const exportExternalDependencySchema = z.strictObject({
  direction: z.enum(['prerequisite', 'dependent']),
  local_task_id: uuid,
  external_project_ref: uuid.nullable(),
  external_task_ref: uuid.nullable(),
  satisfied: z.boolean(),
});

export const exportQuestionSchema = z.strictObject({
  id: uuid,
  task_id: uuid.nullable(),
  requester_id: uuid,
  addressee_id: uuid,
  text: authoredTextSchema(20_000).min(1),
  choices: z.array(authoredTextSchema(200).min(1)).max(20),
  blocking: z.boolean(),
  state: z.enum(['open', 'answered', 'withdrawn']),
  version: positiveInt,
  answer_revision: nonNegInt,
  created_at: instant,
  updated_at: instant,
});

export const exportAnswerRevisionSchema = z.strictObject({
  id: uuid,
  question_id: uuid,
  revision: positiveInt,
  question_version: positiveInt,
  author_id: uuid,
  answer: authoredTextSchema(20_000),
  choice: nonNegInt.max(19).nullable(),
  choice_text: authoredTextSchema(200).nullable(),
  created_at: instant,
});

export const exportQuestionEventSchema = z.strictObject({
  id: uuid,
  question_id: uuid,
  question_version: positiveInt,
  event: z.enum([
    'created',
    'answered',
    'revised',
    'withdrawn',
    'reopened',
    'reassigned',
  ]),
  author_id: uuid,
  reason: authoredTextSchema(1_000),
  state: z.enum(['open', 'answered', 'withdrawn']),
  addressee_id: uuid,
  created_at: instant,
});

export const exportTaskProgressSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  generation: uuid,
  author_id: uuid,
  kind: z.enum(['result', 'handoff']),
  note: authoredTextSchema(20_000),
  question_id: uuid.nullable(),
  released: z.boolean(),
  created_at: instant,
  handoff_receipt: handoffReceiptSchema.nullable().default(null),
});

export const exportCommentSchema = z
  .strictObject({
    id: uuid,
    task_id: uuid.nullable(),
    question_id: uuid.nullable(),
    author_id: uuid,
    text: authoredTextSchema(20_000).min(1),
    created_at: instant,
  })
  .refine(
    (comment) => (comment.task_id === null) !== (comment.question_id === null),
  );

export const portabilityExportRequestSchema = z.strictObject({
  /**
   * `v1` (default) keeps the frozen V1 export, including its participant
   * projection. `v2` additionally carries the project decision graph and the
   * participants derived from it. `v3` replaces the legacy link collection with
   * one full-fidelity artifact reference collection. `v4` additionally carries
   * the immutable submission and evidence graph with source attribution. `v5`
   * additionally carries the immutable review policy, request and decision
   * history with its source attribution. `v6` additionally carries the
   * recurrence series, their immutable revisions and their occurrence links.
   * `v7` additionally carries the authored project milestones and their
   * optional task memberships. `v8` additionally carries each task's authored
   * effort estimate, including an explicit `null` for an unknown estimate.
   */
  format: z
    .literal('v1')
    .or(z.literal('v2'))
    .or(z.literal('v3'))
    .or(z.literal('v4'))
    .or(z.literal('v5'))
    .or(z.literal('v6'))
    .or(z.literal('v7'))
    .or(z.literal('v8'))
    .default('v1'),
});

export const projectExportSchema = z.strictObject({
  format: z.literal('arkebraid.project.export'),
  schema_version: z.literal(1),
  exported_at: instant,
  project: z.strictObject({
    id: uuid,
    name: authoredNameSchema,
    description: authoredTextSchema(20_000),
    objective: authoredTextSchema(20_000),
    working_rules: authoredTextSchema(20_000),
    status: z.enum(['active', 'paused', 'archived']),
    repo_url: repoUrlSchema.nullable(),
    repo_default_branch: authoredTextSchema(255).nullable(),
    repo_monorepo_dir: authoredTextSchema(1_024).nullable(),
    created_at: instant,
    updated_at: instant,
  }),
  participants: z.array(exportParticipantSchema).max(500),
  labels: z.array(exportLabelSchema).max(200).default([]),
  ideas: z.array(exportIdeaSchema).max(2_000),
  tasks: z.array(exportTaskSchema).max(2_000),
  dependencies: z.array(exportDependencySchema).max(5_000),
  external_dependencies: z
    .array(exportExternalDependencySchema)
    .max(500)
    .default([]),
  manual_blockers: z.array(exportManualBlockerSchema).max(5_000),
  task_completions: z.array(exportTaskCompletionSchema).max(5_000),
  questions: z.array(exportQuestionSchema).max(2_000),
  answer_revisions: z.array(exportAnswerRevisionSchema).max(5_000),
  question_events: z.array(exportQuestionEventSchema).max(5_000),
  task_progress: z.array(exportTaskProgressSchema).max(5_000),
  comments: z.array(exportCommentSchema).max(5_000),
  external_links: z.array(exportExternalLinkSchema).max(2_000).default([]),
});

export const exportDecisionSchema = z.strictObject({
  id: uuid,
  revision: positiveInt,
  state: decisionStateSchema,
  title: authoredTextSchema(400),
  body: authoredTextSchema(20_000),
  origin: decisionOriginSchema,
  predecessor_id: uuid.nullable(),
  successor_id: uuid.nullable(),
  created_by_id: uuid,
  created_at: instant,
  updated_at: instant,
});

export const exportDecisionRevisionSchema = z.strictObject({
  id: uuid,
  decision_id: uuid,
  revision: positiveInt,
  title: authoredTextSchema(400),
  body: authoredTextSchema(20_000),
  origin: decisionOriginSchema,
  author_id: uuid,
  created_at: instant,
});

export const exportDecisionLinkSchema = z.strictObject({
  decision_id: uuid,
  revision: positiveInt,
  task_id: uuid,
});

export const exportDecisionEventSchema = z.strictObject({
  id: uuid,
  decision_id: uuid,
  event: decisionEventSchema,
  revision: positiveInt,
  state: decisionStateSchema,
  actor_id: uuid,
  reason: authoredTextSchema(1_000),
  metadata: z.record(z.string(), z.unknown()),
  created_at: instant,
});

/**
 * Full-fidelity export (`schema_version: 2`). The V1 collections are reused
 * unchanged; V2 additionally carries decision records, revisions, revision
 * links and the immutable event history.
 */
export const projectExportV2Schema = projectExportSchema.extend({
  schema_version: z.literal(2),
  decisions: z.array(exportDecisionSchema).max(2_000),
  decision_revisions: z.array(exportDecisionRevisionSchema).max(5_000),
  decision_revision_links: z.array(exportDecisionLinkSchema).max(5_000),
  decision_events: z.array(exportDecisionEventSchema).max(5_000),
});

/**
 * Full-fidelity artifact export (`schema_version: 3`). V3 carries exactly one
 * artifact collection: the new `artifact_references` projection replaces the
 * legacy `external_links` collection instead of duplicating it. The V1/V2
 * export shapes stay frozen.
 */
export const projectExportV3Schema = projectExportV2Schema
  .omit({ external_links: true })
  .extend({
    schema_version: z.literal(3),
    artifact_references: z.array(exportArtifactReferenceSchema).max(2_000),
  });

export type ProjectExportV3 = z.infer<typeof projectExportV3Schema>;

/**
 * Immutable submission snapshot carried by a V4 export. `submitter_id` and
 * `created_at` are the source attribution; a restore keeps them as historical
 * data and records the local importing actor separately.
 */
export const exportTaskSubmissionSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  task_version: positiveInt,
  submitter_id: uuid,
  criterion_ref: z.string().min(1).max(120),
  criterion_version: z.string().min(1).max(64),
  criterion_digest: z.string().regex(/^[0-9a-f]{64}$/u),
  criterion_text: authoredTextSchema(20_000),
  criteria_missing: z.boolean(),
  result: authoredTextSchema(20_000),
  created_at: sourceInstant,
  restored: z.boolean(),
});

/**
 * Immutable evidence row carried by a V4 export. `provenance` is the class the
 * row carried at its source (never `restored_verified`), and the artifact
 * snapshot preserves the immutable source facts even when the referenced
 * artifact has since been deleted.
 */
export const exportTaskEvidenceSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  provenance: evidenceSourceProvenanceSchema,
  artifact_id: uuid.nullable(),
  source_artifact_id: uuid.nullable(),
  author_id: uuid.nullable(),
  subject_id: uuid.nullable(),
  evidence_id: uuid.nullable(),
  submission_id: uuid.nullable(),
  progress_id: uuid.nullable(),
  task_version: positiveInt,
  artifact: evidenceArtifactSnapshotSchema.nullable(),
  criterion_ref: z.string().min(1).max(120).nullable(),
  criterion_version: z.string().min(1).max(64).nullable(),
  criterion_digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .nullable(),
  criterion_text: authoredTextSchema(20_000).nullable(),
  criteria_missing: z.boolean().nullable(),
  verdict: evidenceVerdictSchema,
  created_at: sourceInstant,
  restored: z.boolean(),
});

/**
 * Full-fidelity transfer (`schema_version: 4`). V4 keeps every V3 collection
 * and additionally carries the immutable submission and evidence graph, with
 * source attribution preserved separately from local restore attribution.
 */
export const projectExportV4Schema = projectExportV3Schema.extend({
  schema_version: z.literal(4),
  task_submissions: z.array(exportTaskSubmissionSchema).max(5_000),
  task_evidence: z.array(exportTaskEvidenceSchema).max(5_000),
});

export type ProjectExportV4 = z.infer<typeof projectExportV4Schema>;
export type ExportTaskSubmission = z.infer<typeof exportTaskSubmissionSchema>;
export type ExportTaskEvidence = z.infer<typeof exportTaskEvidenceSchema>;

/**
 * One immutable review policy revision carried by a V5 export. `actor_id` and
 * `created_at` are the source attribution of the revision, so a second-hop
 * export still names the principal and instant the policy change came from.
 */
export const exportReviewPolicySchema = z.strictObject({
  id: uuid,
  mode: z.enum(['direct', 'review']),
  revision_version: positiveInt,
  actor_id: uuid,
  created_at: sourceInstant,
  restored: z.boolean(),
});

/**
 * One immutable review request carried by a V5 export. `requested_by_id` and
 * `requested_at` are the source attribution; `criterion_*` is the frozen
 * snapshot the request was raised against and `generation` is historical
 * provenance only, never a live claim.
 */
export const exportTaskReviewRequestSchema = z.strictObject({
  id: uuid,
  task_id: uuid,
  submission_id: uuid,
  mode: z.enum(['claimed', 'quick', 'grouping']),
  request_version: positiveInt,
  task_version: positiveInt,
  expected_task_version: positiveInt,
  criterion_ref: z.literal('acceptance_criteria'),
  criterion_version: z.string().min(1).max(64),
  criterion_digest: z.string().regex(/^[0-9a-f]{64}$/u),
  criterion_text: authoredTextSchema(20_000),
  criteria_missing: z.boolean(),
  generation: uuid.nullable(),
  requested_by_id: uuid,
  requested_at: sourceInstant,
  restored: z.boolean(),
});

/**
 * One immutable review decision carried by a V5 export. A decision belongs to
 * exactly one request and is linked to its task through that request.
 */
export const exportTaskReviewDecisionSchema = z
  .strictObject({
    id: uuid,
    request_id: uuid,
    decision: z.enum(['accepted', 'changes_requested']),
    reviewer_id: uuid,
    reason: authoredTextSchema(1_000),
    decided_at: sourceInstant,
    restored: z.boolean(),
  })
  .refine(
    (entry) =>
      entry.decision !== 'changes_requested' || /\S/u.test(entry.reason),
    { message: 'A change request needs a reason.' },
  );

/**
 * Full-fidelity transfer (`schema_version: 5`). V5 keeps every V4 collection
 * and additionally carries the immutable review policy, request and decision
 * history. Restored rows are historical evidence: they never recreate a live
 * review pointer, claim, policy or verification authority in the target.
 */
export const projectExportV5Schema = projectExportV4Schema.extend({
  schema_version: z.literal(5),
  review_policies: z.array(exportReviewPolicySchema).max(2_000),
  review_requests: z.array(exportTaskReviewRequestSchema).max(5_000),
  review_decisions: z.array(exportTaskReviewDecisionSchema).max(5_000),
});

export type ProjectExportV5 = z.infer<typeof projectExportV5Schema>;
export type ExportReviewPolicy = z.infer<typeof exportReviewPolicySchema>;
export type ExportTaskReviewRequest = z.infer<
  typeof exportTaskReviewRequestSchema
>;
export type ExportTaskReviewDecision = z.infer<
  typeof exportTaskReviewDecisionSchema
>;

/**
 * One recurrence series carried by a V6 export. `state` is the series'
 * lifecycle at the source, `next_local_date` its prospective cursor and
 * `skipped_through_local_date` its compact watermark. `restored` marks a row
 * that was itself restored earlier: `source_state`/`source_created_at` then
 * carry the original lifecycle and creation instant, so a second-hop export
 * still names the true origin rather than the latest bundle.
 */
/**
 * The stored time zone is already canonical, so the export shape validates the
 * canonical form directly. The authoring contract canonicalises through a
 * transform, which cannot be represented in the exported JSON Schema.
 */
const exportTimezoneSchema = z
  .string()
  .max(128)
  .refine(
    (value) => value === value.trim() && canonicalTimezone(value) !== null,
    'A supported IANA time zone is required.',
  );

export const exportRecurrenceSeriesSchema = z
  .strictObject({
    id: uuid,
    state: recurrenceStateSchema,
    current_revision: positiveInt,
    next_local_date: recurrenceLocalDateSchema.nullable(),
    skipped_through_local_date: recurrenceLocalDateSchema.nullable(),
    created_at: sourceInstant,
    restored: z.boolean(),
    source_state: recurrenceStateSchema.nullable(),
    source_created_at: sourceInstant.nullable(),
  })
  .refine(
    (series) =>
      !series.restored ||
      (series.source_state !== null && series.source_created_at !== null),
    { message: 'A restored series needs its source lifecycle and instant.' },
  );

/**
 * One immutable recurrence revision carried by a V6 export. `created_by_id`
 * and `created_at` are the source author and instant (the origin when the row
 * was itself restored), so they survive a second hop unchanged.
 */
export const exportRecurrenceSeriesRevisionSchema = z
  .strictObject({
    series_id: uuid,
    template_revision: positiveInt,
    cadence: recurrenceCadenceSchema,
    interval: recurrenceIntervalSchema,
    weekday: recurrenceWeekdaySchema.nullable(),
    month_day: recurrenceMonthDaySchema.nullable(),
    start_local_date: recurrenceLocalDateSchema,
    end_local_date: recurrenceLocalDateSchema.nullable(),
    timezone: exportTimezoneSchema,
    due_date_offset_days: recurrenceDueOffsetSchema,
    planned: recurrencePlannedSchema,
    created_by_id: uuid,
    created_at: sourceInstant,
    restored: z.boolean(),
  })
  .refine(
    (revision) =>
      (revision.cadence === 'weekly') === (revision.weekday !== null) &&
      (revision.cadence === 'monthly') === (revision.month_day !== null),
    { message: 'A cadence carries exactly its own parameters.' },
  )
  .refine(
    (revision) =>
      revision.end_local_date === null ||
      revision.end_local_date >= revision.start_local_date,
    { message: 'An end date cannot precede the start date.' },
  );

/**
 * One materialised recurrence occurrence carried by a V6 export. It names the
 * exact immutable revision it came from and the source task it was bound to;
 * a restore remaps that task through the resolved import task map.
 */
export const exportRecurrenceOccurrenceSchema = z.strictObject({
  series_id: uuid,
  local_date: recurrenceLocalDateSchema,
  series_revision: positiveInt,
  task_id: uuid,
  created_at: sourceInstant,
});

/**
 * Full-fidelity transfer (`schema_version: 6`). V6 keeps every V5 collection
 * and additionally carries the recurrence series, their immutable revisions
 * and their materialised occurrence links. Restored series are never
 * schedulable by the bundle alone: a non-ended series lands paused and
 * revision-bound parked in the target, and only a separate local
 * reauthorisation followed by a resume can reactivate it.
 */
export const projectExportV6Schema = projectExportV5Schema.extend({
  schema_version: z.literal(6),
  recurrence_series: z.array(exportRecurrenceSeriesSchema).max(500),
  recurrence_series_revisions: z
    .array(exportRecurrenceSeriesRevisionSchema)
    .max(2_000),
  recurrence_occurrences: z.array(exportRecurrenceOccurrenceSchema).max(20_000),
});

export type ProjectExportV6 = z.infer<typeof projectExportV6Schema>;
export type ExportRecurrenceSeries = z.infer<
  typeof exportRecurrenceSeriesSchema
>;
export type ExportRecurrenceSeriesRevision = z.infer<
  typeof exportRecurrenceSeriesRevisionSchema
>;
export type ExportRecurrenceOccurrence = z.infer<
  typeof exportRecurrenceOccurrenceSchema
>;

/**
 * One authored project milestone carried by a V7 export. Only authored
 * planning content crosses the boundary (name, description, date-only target
 * and archived state); the target rebuilds its own local actor and revision
 * metadata, so no source authority or credential is transferred.
 */
export const exportMilestoneSchema = z
  .strictObject({
    id: uuid,
    name: milestoneNameSchema,
    description: milestoneDescriptionSchema,
    target_date: milestoneTargetDateSchema.nullable(),
    state: milestoneStateSchema,
    version: positiveInt,
    created_by_id: uuid,
    created_at: sourceInstant,
    archived_by_id: uuid.nullable(),
    archived_at: sourceInstant.nullable(),
  })
  .refine(
    (milestone) =>
      milestone.state === 'active'
        ? milestone.archived_at === null && milestone.archived_by_id === null
        : milestone.archived_at !== null && milestone.archived_by_id !== null,
    { message: 'An archived milestone carries its archive metadata.' },
  );

/**
 * One optional task-to-milestone membership carried by a V7 export. It names
 * the source task, which a restore resolves through the actual
 * source-task-to-target-task map; a task number alone is never an identity.
 */
export const exportTaskMilestoneLinkSchema = z.strictObject({
  milestone_id: uuid,
  task_id: uuid,
  created_by_id: uuid,
  created_at: sourceInstant,
});

/**
 * Full-fidelity transfer (`schema_version: 7`). V7 keeps every V6 collection
 * and additionally carries the project's authored milestones and their
 * optional task memberships. Restored memberships are ordinary scoped rows:
 * they grant no authority, run no work, and leave task state untouched.
 */
export const projectExportV7Schema = projectExportV6Schema.extend({
  schema_version: z.literal(7),
  milestones: z.array(exportMilestoneSchema).max(500),
  task_milestone_links: z.array(exportTaskMilestoneLinkSchema).max(20_000),
});

export type ProjectExportV7 = z.infer<typeof projectExportV7Schema>;
export type ExportMilestone = z.infer<typeof exportMilestoneSchema>;
export type ExportTaskMilestoneLink = z.infer<
  typeof exportTaskMilestoneLinkSchema
>;

/**
 * One task carried by a V8 export. It is exactly the frozen `exportTaskSchema`
 * plus the task's authored effort estimate, so the V1–V7 task projection stays
 * byte-identical and only an explicit V8 bundle can carry an estimate. The key
 * is required and nullable rather than optional: a V8 export must state
 * `null` for an unknown estimate instead of silently omitting the field, so a
 * round trip cannot turn an unknown estimate into a lost field or vice versa.
 */
export const exportTaskV8Schema = exportTaskSchema.extend({
  estimate_minutes: estimateMinutesSchema,
});

export type ExportTaskV8 = z.infer<typeof exportTaskV8Schema>;

/**
 * Full-fidelity transfer (`schema_version: 8`). V8 keeps every V7 collection
 * and additionally carries each task's authored effort estimate, preserving
 * the distinction between an unknown estimate (`null`) and an authored zero.
 * It is a deliberate opt-in: an estimate is never implied by an older bundle
 * and never attaches to a task a bundle cannot name exactly.
 */
export const projectExportV8Schema = projectExportV7Schema.extend({
  schema_version: z.literal(8),
  tasks: z.array(exportTaskV8Schema).max(2_000),
});

export type ProjectExportV8 = z.infer<typeof projectExportV8Schema>;

export const projectExportBundleSchema = z.discriminatedUnion(
  'schema_version',
  [
    projectExportSchema,
    projectExportV2Schema,
    projectExportV3Schema,
    projectExportV4Schema,
    projectExportV5Schema,
    projectExportV6Schema,
    projectExportV7Schema,
    projectExportV8Schema,
  ],
);

export const projectImportCreateRequestSchema = z.strictObject({
  strategy: z.literal('create_new').default('create_new'),
  dry_run: z.boolean().default(false),
  project_name: authoredNameSchema.optional(),
  /**
   * Explicit consent to restore the V2 decision graph. A V2 bundle cannot be
   * imported without it, and the importing actor must be a human workspace
   * owner (re-checked inside the transaction). Optional so an existing V1
   * request literal without the field keeps its inferred shape.
   */
  restore_decisions: z.boolean().optional(),
  /**
   * Explicit consent to restore the V5 review history in addition to the
   * decision graph. A V5 bundle requires both, so importing review history is
   * always a deliberate act and an unknown scope is rejected outright.
   */
  restore_reviews: z.boolean().optional(),
  /**
   * Explicit consent to restore the V6 recurrence graph in addition to the
   * decision and review history. A V6 bundle requires all three, so importing
   * a series is always a deliberate act and an unknown scope is rejected.
   */
  restore_recurrence: z.boolean().optional(),
  /**
   * Explicit consent to restore the V7 milestone graph in addition to every
   * older scope. A V7 bundle requires all four, so restoring an authored
   * milestone or its task membership is always a deliberate act.
   */
  restore_milestones: z.boolean().optional(),
  /**
   * Explicit consent to restore the V8 task estimates in addition to every
   * older scope. A V8 bundle requires all five, so carrying an authored
   * estimate across a project boundary is always a deliberate act.
   */
  restore_estimates: z.boolean().optional(),
  bundle: projectExportBundleSchema,
});

export const projectImportMergeRequestSchema = z.strictObject({
  strategy: z.literal('merge_append_only').default('merge_append_only'),
  dry_run: z.boolean().default(false),
  restore_decisions: z.boolean().optional(),
  restore_reviews: z.boolean().optional(),
  restore_recurrence: z.boolean().optional(),
  restore_milestones: z.boolean().optional(),
  restore_estimates: z.boolean().optional(),
  bundle: projectExportBundleSchema,
});

export const projectImportCountsSchema = z.strictObject({
  labels: nonNegInt,
  ideas: nonNegInt,
  tasks: nonNegInt,
  dependencies: nonNegInt,
  manual_blockers: nonNegInt,
  task_completions: nonNegInt,
  questions: nonNegInt,
  answer_revisions: nonNegInt,
  question_events: nonNegInt,
  task_progress: nonNegInt,
  comments: nonNegInt,
  external_links: nonNegInt.default(0),
});

export const projectImportResponseSchema = z.strictObject({
  strategy: z.enum(['create_new', 'merge_append_only']),
  dry_run: z.boolean(),
  project_id: uuid.nullable(),
  created: projectImportCountsSchema,
  skipped: projectImportCountsSchema,
  appended_history: z.strictObject({
    answer_revisions: nonNegInt,
    question_events: nonNegInt,
    task_progress: nonNegInt,
    comments: nonNegInt,
  }),
  warnings: z.array(z.string().max(300)).max(200),
});

export const projectImportV2CountsSchema = projectImportCountsSchema.extend({
  decisions: nonNegInt,
  decision_revisions: nonNegInt,
  decision_revision_links: nonNegInt,
  decision_events: nonNegInt,
});

export const projectImportV3CountsSchema = projectImportV2CountsSchema.extend({
  artifact_references: nonNegInt.default(0),
});

export const projectImportV4CountsSchema = projectImportV3CountsSchema.extend({
  task_submissions: nonNegInt.default(0),
  task_evidence: nonNegInt.default(0),
});

export const projectImportV5CountsSchema = projectImportV4CountsSchema.extend({
  review_policies: nonNegInt.default(0),
  review_requests: nonNegInt.default(0),
  review_decisions: nonNegInt.default(0),
});

export const projectImportV6CountsSchema = projectImportV5CountsSchema.extend({
  recurrence_series: nonNegInt.default(0),
  recurrence_series_revisions: nonNegInt.default(0),
  recurrence_occurrences: nonNegInt.default(0),
});

export const projectImportV7CountsSchema = projectImportV6CountsSchema.extend({
  milestones: nonNegInt.default(0),
  task_milestone_links: nonNegInt.default(0),
});

/**
 * V2 import report. The V1 report shape is preserved exactly for V1 bundles.
 */
export const projectImportV2ResponseSchema = projectImportResponseSchema.extend(
  {
    schema_version: z.literal(2),
    created: projectImportV2CountsSchema,
    skipped: projectImportV2CountsSchema,
    appended_history: z.strictObject({
      answer_revisions: nonNegInt,
      question_events: nonNegInt,
      task_progress: nonNegInt,
      comments: nonNegInt,
      decision_revisions: nonNegInt,
      decision_events: nonNegInt,
    }),
  },
);

export const projectImportV3ResponseSchema =
  projectImportV2ResponseSchema.extend({
    schema_version: z.literal(3),
    created: projectImportV3CountsSchema,
    skipped: projectImportV3CountsSchema,
  });

export const projectImportV4ResponseSchema =
  projectImportV3ResponseSchema.extend({
    schema_version: z.literal(4),
    created: projectImportV4CountsSchema,
    skipped: projectImportV4CountsSchema,
  });

export const projectImportV5ResponseSchema =
  projectImportV4ResponseSchema.extend({
    schema_version: z.literal(5),
    created: projectImportV5CountsSchema,
    skipped: projectImportV5CountsSchema,
  });

export const projectImportV6ResponseSchema =
  projectImportV5ResponseSchema.extend({
    schema_version: z.literal(6),
    created: projectImportV6CountsSchema,
    skipped: projectImportV6CountsSchema,
  });

export const projectImportV7ResponseSchema =
  projectImportV6ResponseSchema.extend({
    schema_version: z.literal(7),
    created: projectImportV7CountsSchema,
    skipped: projectImportV7CountsSchema,
  });

/**
 * V8 estimate transfer counters, reported separately from the per-collection
 * `created`/`skipped` counts because an estimate is never a collection of its
 * own: it is one nullable attribute of a task that is already counted under
 * `tasks`. `restored` counts non-null estimates written onto newly created
 * tasks; `unchanged` counts mapped existing tasks whose stored value already
 * equals the source, so nothing was written; `conflicted` counts mapped
 * existing tasks whose stored value differs and was preserved rather than
 * overwritten; and `unmapped` counts non-null source estimates that no exact
 * scoped task mapping could attach, which the import never guesses at. A
 * dry run reports the same counters as the values it would produce, and
 * `dry_run` distinguishes a plan from an applied transfer.
 */
export const projectImportEstimateCountsSchema = z.strictObject({
  restored: nonNegInt.default(0),
  unchanged: nonNegInt.default(0),
  conflicted: nonNegInt.default(0),
  unmapped: nonNegInt.default(0),
});

export type ProjectImportEstimateCounts = z.infer<
  typeof projectImportEstimateCountsSchema
>;

/**
 * V8 import report. The V7 report shape is preserved exactly; V8 additionally
 * reports the estimate transfer counters above.
 */
export const projectImportV8ResponseSchema =
  projectImportV7ResponseSchema.extend({
    schema_version: z.literal(8),
    estimates: projectImportEstimateCountsSchema,
  });

type VisitState = 0 | 1 | 2;

/**
 * Iterative depth-first cycle detection over a directed adjacency map.
 * Returns a node that participates in a cycle, or `undefined` when acyclic.
 */
const findCycle = (
  nodes: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): string | undefined => {
  const state = new Map<string, VisitState>();
  for (const start of nodes) {
    if ((state.get(start) ?? 0) === 2) continue;
    const stack: Array<{ node: string; phase: 0 | 1 }> = [
      { node: start, phase: 0 },
    ];
    while (stack.length > 0) {
      const frame = stack.pop();
      if (frame === undefined) continue;
      if (frame.phase === 1) {
        state.set(frame.node, 2);
        continue;
      }
      const current = state.get(frame.node) ?? 0;
      if (current === 2) continue;
      if (current === 1) return frame.node;
      state.set(frame.node, 1);
      stack.push({ node: frame.node, phase: 1 });
      for (const neighbor of edges.get(frame.node) ?? []) {
        const neighborState = state.get(neighbor) ?? 0;
        if (neighborState === 1) return neighbor;
        if (neighborState === 0) stack.push({ node: neighbor, phase: 0 });
      }
    }
  }
  return undefined;
};

/**
 * Pure graph validation for an already parsed export bundle: unique ids and
 * task numbers, case-insensitive unique label names, referential integrity and
 * acyclicity of both the task parent tree and the dependency graph.
 */
/**
 * Orders two exported instants without losing sub-millisecond precision: the
 * fraction is zero-padded to the six digits the database reports.
 */
function instantKey(value: string): string {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/u.exec(value);
  if (match === null) return value;
  return `${match[1]}.${(match[2] ?? '').padEnd(6, '0')}Z`;
}

export function validateProjectExportBundle(
  bundle: ProjectExportBundle,
): { ok: true } | { ok: false; reason: string } {
  const uniqueIdChecks: Array<readonly [string, ReadonlyArray<string>]> = [
    ['label', bundle.labels.map((item) => item.id)],
    ['idea', bundle.ideas.map((item) => item.id)],
    ['task', bundle.tasks.map((item) => item.id)],
    ['question', bundle.questions.map((item) => item.id)],
    ['manual_blocker', bundle.manual_blockers.map((item) => item.id)],
    ['task_completion', bundle.task_completions.map((item) => item.id)],
    ['answer_revision', bundle.answer_revisions.map((item) => item.id)],
    ['question_event', bundle.question_events.map((item) => item.id)],
    ['task_progress', bundle.task_progress.map((item) => item.id)],
    ['comment', bundle.comments.map((item) => item.id)],
  ];
  if (bundle.schema_version === 1 || bundle.schema_version === 2) {
    uniqueIdChecks.push([
      'external_link',
      bundle.external_links.map((item) => item.id),
    ]);
  } else {
    uniqueIdChecks.push([
      'artifact_reference',
      bundle.artifact_references.map((item) => item.id),
    ]);
  }
  if (
    bundle.schema_version === 4 ||
    bundle.schema_version === 5 ||
    bundle.schema_version === 6 ||
    bundle.schema_version === 7 ||
    bundle.schema_version === 8
  ) {
    uniqueIdChecks.push([
      'task_submission',
      bundle.task_submissions.map((item) => item.id),
    ]);
    uniqueIdChecks.push([
      'task_evidence',
      bundle.task_evidence.map((item) => item.id),
    ]);
  }
  if (
    bundle.schema_version === 5 ||
    bundle.schema_version === 6 ||
    bundle.schema_version === 7 ||
    bundle.schema_version === 8
  ) {
    uniqueIdChecks.push([
      'review_policy',
      bundle.review_policies.map((item) => item.id),
    ]);
    uniqueIdChecks.push([
      'review_request',
      bundle.review_requests.map((item) => item.id),
    ]);
    uniqueIdChecks.push([
      'review_decision',
      bundle.review_decisions.map((item) => item.id),
    ]);
  }
  for (const [collection, ids] of uniqueIdChecks) {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) {
        return { ok: false, reason: `duplicate ${collection} id: ${id}` };
      }
      seen.add(id);
    }
  }

  const labelNames = new Map<string, string>();
  for (const label of bundle.labels) {
    const key = label.name.toLowerCase();
    if (labelNames.has(key)) {
      return { ok: false, reason: `duplicate label name: ${label.name}` };
    }
    labelNames.set(key, label.name);
  }

  const taskNumbers = new Set<number>();
  for (const task of bundle.tasks) {
    if (taskNumbers.has(task.number)) {
      return { ok: false, reason: `duplicate task number: ${task.number}` };
    }
    taskNumbers.add(task.number);
  }

  const taskIds = new Set(bundle.tasks.map((task) => task.id));
  const ideaIds = new Set(bundle.ideas.map((idea) => idea.id));
  const labelIds = new Set(bundle.labels.map((label) => label.id));
  const questionIds = new Set(bundle.questions.map((question) => question.id));
  const progressIds = new Set(bundle.task_progress.map((p) => p.id));

  for (const task of bundle.tasks) {
    if (task.parent_id !== null) {
      if (task.parent_id === task.id) {
        return { ok: false, reason: `task ${task.id} is its own parent` };
      }
      if (!taskIds.has(task.parent_id)) {
        return {
          ok: false,
          reason: `task ${task.id} references unknown parent ${task.parent_id}`,
        };
      }
    }
  }

  const usedOrigins = new Set<string>();
  for (const task of bundle.tasks) {
    if (task.origin_idea_id === null) continue;
    if (!ideaIds.has(task.origin_idea_id)) {
      return {
        ok: false,
        reason: `task ${task.id} references unknown origin idea ${task.origin_idea_id}`,
      };
    }
    if (usedOrigins.has(task.origin_idea_id)) {
      return {
        ok: false,
        reason: `idea ${task.origin_idea_id} is the origin of more than one task`,
      };
    }
    usedOrigins.add(task.origin_idea_id);
  }

  for (const task of bundle.tasks) {
    for (const labelId of task.label_ids) {
      if (!labelIds.has(labelId)) {
        return {
          ok: false,
          reason: `task ${task.id} references unknown label ${labelId}`,
        };
      }
    }
  }
  for (const idea of bundle.ideas) {
    for (const labelId of idea.label_ids) {
      if (!labelIds.has(labelId)) {
        return {
          ok: false,
          reason: `idea ${idea.id} references unknown label ${labelId}`,
        };
      }
    }
  }

  const dependencyKeys = new Set<string>();
  for (const dependency of bundle.dependencies) {
    const key = `${dependency.prerequisite_task_id}->${dependency.dependent_task_id}`;
    if (dependency.prerequisite_task_id === dependency.dependent_task_id) {
      return { ok: false, reason: `self dependency: ${key}` };
    }
    if (!taskIds.has(dependency.prerequisite_task_id)) {
      return {
        ok: false,
        reason: `dependency ${key} references unknown prerequisite task`,
      };
    }
    if (!taskIds.has(dependency.dependent_task_id)) {
      return {
        ok: false,
        reason: `dependency ${key} references unknown dependent task`,
      };
    }
    if (dependencyKeys.has(key)) {
      return { ok: false, reason: `duplicate dependency: ${key}` };
    }
    dependencyKeys.add(key);
  }

  for (const question of bundle.questions) {
    if (question.task_id !== null && !taskIds.has(question.task_id)) {
      return {
        ok: false,
        reason: `question ${question.id} references unknown task ${question.task_id}`,
      };
    }
  }

  for (const progress of bundle.task_progress) {
    if (!taskIds.has(progress.task_id)) {
      return {
        ok: false,
        reason: `task progress ${progress.id} references unknown task ${progress.task_id}`,
      };
    }
    if (
      progress.question_id !== null &&
      !questionIds.has(progress.question_id)
    ) {
      return {
        ok: false,
        reason: `task progress ${progress.id} references unknown question ${progress.question_id}`,
      };
    }
  }

  for (const comment of bundle.comments) {
    if (comment.task_id !== null && !taskIds.has(comment.task_id)) {
      return {
        ok: false,
        reason: `comment ${comment.id} references unknown task ${comment.task_id}`,
      };
    }
    if (comment.question_id !== null && !questionIds.has(comment.question_id)) {
      return {
        ok: false,
        reason: `comment ${comment.id} references unknown question ${comment.question_id}`,
      };
    }
  }

  for (const revision of bundle.answer_revisions) {
    if (!questionIds.has(revision.question_id)) {
      return {
        ok: false,
        reason: `answer revision ${revision.id} references unknown question ${revision.question_id}`,
      };
    }
  }

  for (const event of bundle.question_events) {
    if (!questionIds.has(event.question_id)) {
      return {
        ok: false,
        reason: `question event ${event.id} references unknown question ${event.question_id}`,
      };
    }
  }

  for (const blocker of bundle.manual_blockers) {
    if (!taskIds.has(blocker.task_id)) {
      return {
        ok: false,
        reason: `manual blocker ${blocker.id} references unknown task ${blocker.task_id}`,
      };
    }
  }

  for (const completion of bundle.task_completions) {
    if (!taskIds.has(completion.task_id)) {
      return {
        ok: false,
        reason: `task completion ${completion.id} references unknown task ${completion.task_id}`,
      };
    }
  }

  if (bundle.schema_version === 1 || bundle.schema_version === 2) {
    for (const link of bundle.external_links) {
      if (!taskIds.has(link.task_id)) {
        return {
          ok: false,
          reason: `external_link ${link.id} references unknown task ${link.task_id}`,
        };
      }
      if (link.progress_id !== null && !progressIds.has(link.progress_id)) {
        return {
          ok: false,
          reason: `external_link ${link.id} references unknown progress ${link.progress_id}`,
        };
      }
    }
  } else {
    for (const reference of bundle.artifact_references) {
      if (!taskIds.has(reference.task_id)) {
        return {
          ok: false,
          reason: `artifact_reference ${reference.id} references unknown task ${reference.task_id}`,
        };
      }
      if (
        reference.progress_id !== null &&
        !progressIds.has(reference.progress_id)
      ) {
        return {
          ok: false,
          reason: `artifact_reference ${reference.id} references unknown progress ${reference.progress_id}`,
        };
      }
    }
  }

  if (
    bundle.schema_version === 4 ||
    bundle.schema_version === 5 ||
    bundle.schema_version === 6 ||
    bundle.schema_version === 7 ||
    bundle.schema_version === 8
  ) {
    const submissionTaskOf = new Map(
      bundle.task_submissions.map(
        (submission) => [submission.id, submission.task_id] as const,
      ),
    );
    const evidenceById = new Map(
      bundle.task_evidence.map((evidence) => [evidence.id, evidence] as const),
    );
    const submissionById = new Map(
      bundle.task_submissions.map(
        (submission) => [submission.id, submission] as const,
      ),
    );
    for (const submission of bundle.task_submissions) {
      if (!taskIds.has(submission.task_id)) {
        return {
          ok: false,
          reason: `task_submission ${submission.id} references unknown task ${submission.task_id}`,
        };
      }
    }
    for (const evidence of bundle.task_evidence) {
      if (!taskIds.has(evidence.task_id)) {
        return {
          ok: false,
          reason: `task_evidence ${evidence.id} references unknown task ${evidence.task_id}`,
        };
      }
      if (
        evidence.progress_id !== null &&
        !progressIds.has(evidence.progress_id)
      ) {
        return {
          ok: false,
          reason: `task_evidence ${evidence.id} references unknown progress ${evidence.progress_id}`,
        };
      }
      if (evidence.submission_id !== null) {
        const linkedTask = submissionTaskOf.get(evidence.submission_id);
        if (linkedTask === undefined) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} references unknown submission ${evidence.submission_id}`,
          };
        }
        if (linkedTask !== evidence.task_id) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} links a submission from another task`,
          };
        }
      }
      if (evidence.evidence_id !== null) {
        const linked = evidenceById.get(evidence.evidence_id);
        if (linked === undefined) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} references unknown evidence ${evidence.evidence_id}`,
          };
        }
        if (linked.task_id !== evidence.task_id) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} links evidence from another task`,
          };
        }
        if (linked.provenance === 'verified') {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} links a verification as its source`,
          };
        }
      }
      const criterionPresent =
        evidence.criterion_ref !== null &&
        evidence.criterion_version !== null &&
        evidence.criterion_digest !== null &&
        evidence.criterion_text !== null &&
        evidence.criteria_missing !== null;
      const criterionAbsent =
        evidence.criterion_ref === null &&
        evidence.criterion_version === null &&
        evidence.criterion_digest === null &&
        evidence.criterion_text === null &&
        evidence.criteria_missing === null;
      const linkedSubmission =
        evidence.submission_id === null
          ? undefined
          : submissionById.get(evidence.submission_id);
      const linkedEvidence =
        evidence.evidence_id === null
          ? undefined
          : evidenceById.get(evidence.evidence_id);
      if (evidence.provenance === 'verified') {
        if (
          !criterionPresent ||
          evidence.evidence_id === null ||
          evidence.submission_id === null ||
          evidence.subject_id === null ||
          evidence.author_id === null ||
          evidence.artifact !== null ||
          evidence.artifact_id !== null ||
          evidence.source_artifact_id !== null
        ) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} is not a complete verification`,
          };
        }
        /**
         * A restored submission may only be attested by a restored
         * attestation of a restored report: that is the historical pair a
         * second-hop export carries, where the attestation, the linked report
         * and the original submission all stayed restored together. A fresh
         * local attestation must never gain authority from imported history.
         */
        const historicalPair =
          evidence.restored &&
          linkedSubmission !== undefined &&
          linkedSubmission.restored &&
          linkedEvidence !== undefined &&
          linkedEvidence.restored;
        if (
          linkedSubmission !== undefined &&
          linkedSubmission.restored &&
          !historicalPair
        ) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} verifies a restored submission`,
          };
        }
        if (
          linkedSubmission !== undefined &&
          (evidence.subject_id !== linkedSubmission.submitter_id ||
            evidence.task_version !== linkedSubmission.task_version ||
            evidence.criterion_ref !== linkedSubmission.criterion_ref ||
            evidence.criterion_version !== linkedSubmission.criterion_version ||
            evidence.criterion_digest !== linkedSubmission.criterion_digest ||
            evidence.criterion_text !== linkedSubmission.criterion_text ||
            evidence.criteria_missing !== linkedSubmission.criteria_missing)
        ) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} does not match the immutable submission it verifies`,
          };
        }
      } else if (evidence.provenance === 'external_observation') {
        if (
          !criterionAbsent ||
          evidence.artifact === null ||
          evidence.artifact_id === null ||
          evidence.author_id === null ||
          evidence.subject_id !== null ||
          evidence.evidence_id !== null ||
          evidence.submission_id !== null ||
          evidence.verdict !== 'unknown'
        ) {
          return {
            ok: false,
            reason: `task_evidence ${evidence.id} is not a complete observation`,
          };
        }
      } else if (
        !criterionPresent ||
        evidence.artifact === null ||
        evidence.artifact_id === null ||
        evidence.author_id === null ||
        evidence.subject_id !== null ||
        evidence.evidence_id !== null
      ) {
        return {
          ok: false,
          reason: `task_evidence ${evidence.id} is missing its immutable snapshot`,
        };
      }
      if (
        !evidence.restored &&
        evidence.provenance === 'self_report' &&
        linkedSubmission !== undefined &&
        linkedSubmission.restored
      ) {
        return {
          ok: false,
          reason: `task_evidence ${evidence.id} reports against a restored submission`,
        };
      }
    }
  }

  const taskIdList = bundle.tasks.map((task) => task.id);
  const parentEdges = new Map<string, string[]>(
    taskIdList.map((id) => [id, []]),
  );
  for (const task of bundle.tasks) {
    if (task.parent_id !== null) {
      parentEdges.get(task.id)?.push(task.parent_id);
    }
  }
  const parentCycle = findCycle(taskIdList, parentEdges);
  if (parentCycle !== undefined) {
    return {
      ok: false,
      reason: `task parent cycle detected at ${parentCycle}`,
    };
  }

  const dependencyEdges = new Map<string, string[]>(
    taskIdList.map((id) => [id, []]),
  );
  for (const dependency of bundle.dependencies) {
    dependencyEdges
      .get(dependency.prerequisite_task_id)
      ?.push(dependency.dependent_task_id);
  }
  const dependencyCycle = findCycle(taskIdList, dependencyEdges);
  if (dependencyCycle !== undefined) {
    return {
      ok: false,
      reason: `task dependency cycle detected at ${dependencyCycle}`,
    };
  }

  if (bundle.schema_version === 1) return { ok: true };

  const decisionIds = new Set<string>();
  for (const decision of bundle.decisions) {
    if (decisionIds.has(decision.id)) {
      return { ok: false, reason: `duplicate decision id: ${decision.id}` };
    }
    decisionIds.add(decision.id);
  }
  const decisionById = new Map(
    bundle.decisions.map((decision) => [decision.id, decision]),
  );
  const revisionIds = new Set<string>();
  const revisionKeys = new Set<string>();
  const revisionByKey = new Map<
    string,
    (typeof bundle.decision_revisions)[number]
  >();
  for (const revision of bundle.decision_revisions) {
    if (revisionIds.has(revision.id)) {
      return {
        ok: false,
        reason: `duplicate decision revision id: ${revision.id}`,
      };
    }
    revisionIds.add(revision.id);
    const key = `${revision.decision_id}\u0000${revision.revision}`;
    if (revisionKeys.has(key)) {
      return {
        ok: false,
        reason: `duplicate decision revision ${revision.decision_id} revision ${revision.revision}`,
      };
    }
    revisionKeys.add(key);
    revisionByKey.set(key, revision);
  }
  const answerRevisionKeys = new Set(
    bundle.answer_revisions.map(
      (revision) => `${revision.question_id}\u0000${revision.revision}`,
    ),
  );
  const predecessorCounts = new Map<string, number>();
  const successorCounts = new Map<string, number>();

  for (const decision of bundle.decisions) {
    if (
      decision.predecessor_id !== null &&
      decision.predecessor_id === decision.id
    ) {
      return {
        ok: false,
        reason: `decision ${decision.id} is its own predecessor`,
      };
    }
    if (
      decision.successor_id !== null &&
      decision.successor_id === decision.id
    ) {
      return {
        ok: false,
        reason: `decision ${decision.id} is its own successor`,
      };
    }
    if (
      (decision.state === 'superseded') !==
      (decision.successor_id !== null)
    ) {
      return {
        ok: false,
        reason: `decision ${decision.id} has an inconsistent successor state`,
      };
    }
    if (
      decision.predecessor_id !== null &&
      decision.state !== 'accepted' &&
      decision.state !== 'superseded'
    ) {
      return {
        ok: false,
        reason: `decision ${decision.id} references a predecessor while ${decision.state}`,
      };
    }
    if (decision.predecessor_id !== null) {
      predecessorCounts.set(
        decision.predecessor_id,
        (predecessorCounts.get(decision.predecessor_id) ?? 0) + 1,
      );
    }
    if (decision.successor_id !== null) {
      successorCounts.set(
        decision.successor_id,
        (successorCounts.get(decision.successor_id) ?? 0) + 1,
      );
    }
    const current = revisionByKey.get(
      `${decision.id}\u0000${decision.revision}`,
    );
    if (current === undefined) {
      return {
        ok: false,
        reason: `decision ${decision.id} declares unknown current revision ${decision.revision}`,
      };
    }
    if (
      current.title !== decision.title ||
      current.body !== decision.body ||
      current.origin.origin_kind !== decision.origin.origin_kind ||
      current.origin.origin_question_id !==
        decision.origin.origin_question_id ||
      current.origin.origin_answer_revision !==
        decision.origin.origin_answer_revision
    ) {
      return {
        ok: false,
        reason: `decision ${decision.id} current content does not match immutable revision ${decision.revision}`,
      };
    }
  }

  for (const [id, count] of predecessorCounts) {
    if (count > 1) {
      return { ok: false, reason: `decision ${id} has multiple successors` };
    }
  }
  for (const [id, count] of successorCounts) {
    if (count > 1) {
      return { ok: false, reason: `decision ${id} has multiple predecessors` };
    }
  }

  for (const decision of bundle.decisions) {
    if (decision.successor_id !== null) {
      const successor = decisionById.get(decision.successor_id);
      if (successor === undefined) {
        return {
          ok: false,
          reason: `decision ${decision.id} references unknown successor ${decision.successor_id}`,
        };
      }
      if (successor.predecessor_id !== decision.id) {
        return {
          ok: false,
          reason: `decision ${decision.id} successor ${decision.successor_id} does not point back to it`,
        };
      }
    }
    if (decision.predecessor_id !== null) {
      const predecessor = decisionById.get(decision.predecessor_id);
      if (predecessor === undefined) {
        return {
          ok: false,
          reason: `decision ${decision.id} references unknown predecessor ${decision.predecessor_id}`,
        };
      }
      if (predecessor.successor_id !== decision.id) {
        return {
          ok: false,
          reason: `decision ${decision.id} predecessor ${decision.predecessor_id} does not point back to it`,
        };
      }
    }
  }

  for (const revision of bundle.decision_revisions) {
    if (!decisionIds.has(revision.decision_id)) {
      return {
        ok: false,
        reason: `decision revision ${revision.id} references unknown decision ${revision.decision_id}`,
      };
    }
    if (revision.revision < 1) {
      return {
        ok: false,
        reason: `decision revision ${revision.id} has a non-positive revision`,
      };
    }
    if (revision.origin.origin_kind === 'question') {
      if (
        revision.origin.origin_question_id === null ||
        !questionIds.has(revision.origin.origin_question_id)
      ) {
        return {
          ok: false,
          reason: `decision revision ${revision.id} references an unknown question`,
        };
      }
    }
    if (revision.origin.origin_kind === 'answer') {
      if (
        revision.origin.origin_question_id === null ||
        revision.origin.origin_answer_revision === null ||
        !answerRevisionKeys.has(
          `${revision.origin.origin_question_id}\u0000${revision.origin.origin_answer_revision}`,
        )
      ) {
        return {
          ok: false,
          reason: `decision revision ${revision.id} references an unknown answer revision`,
        };
      }
    }
  }

  const eventIds = new Set<string>();
  const eventKeys = new Set<string>();
  for (const event of bundle.decision_events) {
    if (eventIds.has(event.id)) {
      return { ok: false, reason: `duplicate decision event id: ${event.id}` };
    }
    eventIds.add(event.id);
    const key = `${event.decision_id}\u0000${event.revision}\u0000${event.event}`;
    if (eventKeys.has(key)) {
      return { ok: false, reason: `duplicate decision event: ${key}` };
    }
    eventKeys.add(key);
    if (!decisionIds.has(event.decision_id)) {
      return {
        ok: false,
        reason: `decision event ${event.id} references unknown decision ${event.decision_id}`,
      };
    }
    if (!revisionKeys.has(`${event.decision_id}\u0000${event.revision}`)) {
      return {
        ok: false,
        reason: `decision event ${event.id} references an unknown revision`,
      };
    }
  }

  const linkKeys = new Set<string>();
  for (const link of bundle.decision_revision_links) {
    const key = `${link.decision_id}\u0000${link.revision}\u0000${link.task_id}`;
    if (linkKeys.has(key)) {
      return { ok: false, reason: `duplicate decision revision link: ${key}` };
    }
    linkKeys.add(key);
    if (!decisionIds.has(link.decision_id)) {
      return {
        ok: false,
        reason: `decision link references unknown decision ${link.decision_id}`,
      };
    }
    if (!revisionKeys.has(`${link.decision_id}\u0000${link.revision}`)) {
      return {
        ok: false,
        reason: `decision link references an unknown revision`,
      };
    }
    if (!taskIds.has(link.task_id)) {
      return {
        ok: false,
        reason: `decision link references unknown task ${link.task_id}`,
      };
    }
  }

  const successorEdges = new Map<string, string[]>(
    bundle.decisions.map((decision) => [decision.id, []]),
  );
  for (const decision of bundle.decisions) {
    if (decision.successor_id !== null) {
      successorEdges.get(decision.id)?.push(decision.successor_id);
    }
  }
  const decisionIdList = bundle.decisions.map((decision) => decision.id);
  const decisionCycle = findCycle(decisionIdList, successorEdges);
  if (decisionCycle !== undefined) {
    return {
      ok: false,
      reason: `decision supersession cycle detected at ${decisionCycle}`,
    };
  }

  if (
    bundle.schema_version === 5 ||
    bundle.schema_version === 6 ||
    bundle.schema_version === 7 ||
    bundle.schema_version === 8
  ) {
    const reviewVersions = new Set<number>();
    for (const policy of bundle.review_policies) {
      if (reviewVersions.has(policy.revision_version)) {
        return {
          ok: false,
          reason: `duplicate review policy revision: ${policy.revision_version}`,
        };
      }
      reviewVersions.add(policy.revision_version);
    }

    const submissionById = new Map(
      bundle.task_submissions.map(
        (submission) => [submission.id, submission] as const,
      ),
    );
    const requestById = new Map(
      bundle.review_requests.map((request) => [request.id, request] as const),
    );
    const requestKeys = new Set<string>();
    const requestSubmissions = new Set<string>();
    for (const request of bundle.review_requests) {
      if (!taskIds.has(request.task_id)) {
        return {
          ok: false,
          reason: `review_request ${request.id} references unknown task ${request.task_id}`,
        };
      }
      const submission = submissionById.get(request.submission_id);
      if (submission === undefined) {
        return {
          ok: false,
          reason: `review_request ${request.id} references unknown submission ${request.submission_id}`,
        };
      }
      if (submission.task_id !== request.task_id) {
        return {
          ok: false,
          reason: `review_request ${request.id} links a submission from another task`,
        };
      }
      const key = `${request.task_id}\u0000${request.request_version}`;
      if (requestKeys.has(key)) {
        return {
          ok: false,
          reason: `duplicate review request version: ${key}`,
        };
      }
      requestKeys.add(key);
      if (requestSubmissions.has(request.submission_id)) {
        return {
          ok: false,
          reason: `review_request ${request.id} reuses submission ${request.submission_id}`,
        };
      }
      requestSubmissions.add(request.submission_id);
      /**
       * A review is raised by the person who submitted the result, so the
       * request's actor must be the submission's submitter.
       */
      if (request.requested_by_id !== submission.submitter_id) {
        return {
          ok: false,
          reason: `review_request ${request.id} is not raised by the submission's submitter`,
        };
      }
      if (
        instantKey(request.requested_at) < instantKey(submission.created_at)
      ) {
        return {
          ok: false,
          reason: `review_request ${request.id} is requested before its submission`,
        };
      }
      if ((request.mode === 'grouping') !== (request.generation === null)) {
        return {
          ok: false,
          reason: `review_request ${request.id} has an incoherent generation`,
        };
      }
      /**
       * The request is raised against the submission's frozen criterion, so a
       * drift here is a malformed link rather than a second snapshot.
       */
      if (
        request.task_version !== submission.task_version ||
        request.criterion_ref !== submission.criterion_ref ||
        request.criterion_version !== submission.criterion_version ||
        request.criterion_digest !== submission.criterion_digest ||
        request.criterion_text !== submission.criterion_text ||
        request.criteria_missing !== submission.criteria_missing
      ) {
        return {
          ok: false,
          reason: `review_request ${request.id} does not match its immutable submission`,
        };
      }
    }

    const decidedRequests = new Set<string>();
    for (const entry of bundle.review_decisions) {
      const request = requestById.get(entry.request_id);
      if (request === undefined) {
        return {
          ok: false,
          reason: `review_decision ${entry.id} references unknown request ${entry.request_id}`,
        };
      }
      if (decidedRequests.has(entry.request_id)) {
        return {
          ok: false,
          reason: `review_decision ${entry.id} is a second decision for one request`,
        };
      }
      decidedRequests.add(entry.request_id);
      if (instantKey(entry.decided_at) < instantKey(request.requested_at)) {
        return {
          ok: false,
          reason: `review_decision ${entry.id} is decided before its request`,
        };
      }
      /**
       * The submitter never decides their own submission, so a restored
       * decision claiming otherwise is a malformed link, not history.
       */
      if (entry.reviewer_id === request.requested_by_id) {
        return {
          ok: false,
          reason: `review_decision ${entry.id} is decided by its own submitter`,
        };
      }
    }
  }

  if (
    bundle.schema_version === 6 ||
    bundle.schema_version === 7 ||
    bundle.schema_version === 8
  ) {
    const seriesIds = new Set<string>();
    for (const series of bundle.recurrence_series) {
      if (seriesIds.has(series.id)) {
        return {
          ok: false,
          reason: `duplicate recurrence_series id: ${series.id}`,
        };
      }
      seriesIds.add(series.id);
    }

    const revisionKeys = new Set<string>();
    const revisionsBySeries = new Map<string, Set<number>>();
    for (const revision of bundle.recurrence_series_revisions) {
      if (!seriesIds.has(revision.series_id)) {
        return {
          ok: false,
          reason: `recurrence_series_revision references unknown series ${revision.series_id}`,
        };
      }
      const key = `${revision.series_id}:${revision.template_revision}`;
      if (revisionKeys.has(key)) {
        return { ok: false, reason: `duplicate recurrence revision: ${key}` };
      }
      revisionKeys.add(key);
      const ordinals = revisionsBySeries.get(revision.series_id);
      if (ordinals === undefined) {
        revisionsBySeries.set(
          revision.series_id,
          new Set([revision.template_revision]),
        );
      } else {
        ordinals.add(revision.template_revision);
      }
    }

    for (const series of bundle.recurrence_series) {
      const ordinals = revisionsBySeries.get(series.id);
      if (ordinals === undefined || ordinals.size === 0) {
        return {
          ok: false,
          reason: `recurrence_series ${series.id} has no immutable revision`,
        };
      }
      if (!ordinals.has(series.current_revision)) {
        return {
          ok: false,
          reason: `recurrence_series ${series.id} current revision ${series.current_revision} is missing`,
        };
      }
    }

    const occurrenceKeys = new Set<string>();
    const occurrenceTasks = new Set<string>();
    for (const occurrence of bundle.recurrence_occurrences) {
      if (!seriesIds.has(occurrence.series_id)) {
        return {
          ok: false,
          reason: `recurrence_occurrence references unknown series ${occurrence.series_id}`,
        };
      }
      const revisionKey = `${occurrence.series_id}:${occurrence.series_revision}`;
      if (!revisionKeys.has(revisionKey)) {
        return {
          ok: false,
          reason: `recurrence_occurrence references unknown revision ${revisionKey}`,
        };
      }
      if (!taskIds.has(occurrence.task_id)) {
        return {
          ok: false,
          reason: `recurrence_occurrence references unknown task ${occurrence.task_id}`,
        };
      }
      const key = `${occurrence.series_id}:${occurrence.local_date}`;
      if (occurrenceKeys.has(key)) {
        return {
          ok: false,
          reason: `duplicate recurrence occurrence: ${key}`,
        };
      }
      occurrenceKeys.add(key);
      if (occurrenceTasks.has(occurrence.task_id)) {
        return {
          ok: false,
          reason: `task ${occurrence.task_id} is bound to more than one occurrence`,
        };
      }
      occurrenceTasks.add(occurrence.task_id);
    }
  }

  if (bundle.schema_version === 7 || bundle.schema_version === 8) {
    const milestoneIds = new Set<string>();
    for (const milestone of bundle.milestones) {
      if (milestoneIds.has(milestone.id)) {
        return {
          ok: false,
          reason: `duplicate milestone id: ${milestone.id}`,
        };
      }
      milestoneIds.add(milestone.id);
    }

    const linkedTasks = new Set<string>();
    for (const link of bundle.task_milestone_links) {
      if (!milestoneIds.has(link.milestone_id)) {
        return {
          ok: false,
          reason: `task_milestone_link references unknown milestone ${link.milestone_id}`,
        };
      }
      if (!taskIds.has(link.task_id)) {
        return {
          ok: false,
          reason: `task_milestone_link references unknown task ${link.task_id}`,
        };
      }
      if (linkedTasks.has(link.task_id)) {
        return {
          ok: false,
          reason: `task ${link.task_id} is bound to more than one milestone`,
        };
      }
      linkedTasks.add(link.task_id);
    }
  }

  return { ok: true };
}

export type ExportParticipant = z.infer<typeof exportParticipantSchema>;
export type ExportLabel = z.infer<typeof exportLabelSchema>;
export type ExportIdea = z.infer<typeof exportIdeaSchema>;
export type ExportManualBlocker = z.infer<typeof exportManualBlockerSchema>;
export type ExportTaskCompletion = z.infer<typeof exportTaskCompletionSchema>;
export type ExportTask = z.infer<typeof exportTaskSchema>;
export type ExportDependency = z.infer<typeof exportDependencySchema>;
export type ExportExternalDependency = z.infer<
  typeof exportExternalDependencySchema
>;
export type ExportQuestion = z.infer<typeof exportQuestionSchema>;
export type ExportAnswerRevision = z.infer<typeof exportAnswerRevisionSchema>;
export type ExportQuestionEvent = z.infer<typeof exportQuestionEventSchema>;
export type ExportTaskProgress = z.infer<typeof exportTaskProgressSchema>;
export type ExportComment = z.infer<typeof exportCommentSchema>;
export type ProjectExport = z.infer<typeof projectExportSchema>;
export type ProjectExportV2 = z.infer<typeof projectExportV2Schema>;
export type ProjectExportBundle = z.infer<typeof projectExportBundleSchema>;
export type ExportDecision = z.infer<typeof exportDecisionSchema>;
export type ExportDecisionRevision = z.infer<
  typeof exportDecisionRevisionSchema
>;
export type ExportDecisionLink = z.infer<typeof exportDecisionLinkSchema>;
export type ExportDecisionEvent = z.infer<typeof exportDecisionEventSchema>;
export type ProjectImportV2Response = z.infer<
  typeof projectImportV2ResponseSchema
>;
export type ProjectImportCreateRequest = z.infer<
  typeof projectImportCreateRequestSchema
>;
export type ProjectImportMergeRequest = z.infer<
  typeof projectImportMergeRequestSchema
>;
export type ProjectImportCounts = z.infer<typeof projectImportCountsSchema>;
export type ProjectImportV2Counts = z.infer<typeof projectImportV2CountsSchema>;
export type ProjectImportV3Counts = z.infer<typeof projectImportV3CountsSchema>;
export type ProjectImportV4Counts = z.infer<typeof projectImportV4CountsSchema>;
export type ProjectImportV5Counts = z.infer<typeof projectImportV5CountsSchema>;
export type ProjectImportV6Counts = z.infer<typeof projectImportV6CountsSchema>;
export type ProjectImportV7Counts = z.infer<typeof projectImportV7CountsSchema>;
export type ProjectImportV4Response = z.infer<
  typeof projectImportV4ResponseSchema
>;
export type ProjectImportV5Response = z.infer<
  typeof projectImportV5ResponseSchema
>;
export type ProjectImportV6Response = z.infer<
  typeof projectImportV6ResponseSchema
>;
export type ProjectImportV7Response = z.infer<
  typeof projectImportV7ResponseSchema
>;
export type ProjectImportV8Response = z.infer<
  typeof projectImportV8ResponseSchema
>;
export type ProjectImportResponse = z.infer<typeof projectImportResponseSchema>;
export type ProjectImportResponseVersioned =
  | ProjectImportResponse
  | z.infer<typeof projectImportV2ResponseSchema>
  | z.infer<typeof projectImportV3ResponseSchema>
  | z.infer<typeof projectImportV4ResponseSchema>
  | z.infer<typeof projectImportV5ResponseSchema>
  | z.infer<typeof projectImportV6ResponseSchema>
  | z.infer<typeof projectImportV7ResponseSchema>
  | z.infer<typeof projectImportV8ResponseSchema>;
