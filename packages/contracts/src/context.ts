import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  readyTaskSchema,
  taskLifecycleSchema,
  taskSchema,
} from './core.js';
import { projectSchema } from './projects.js';
import { questionIdSchema, taskProgressSchema } from './questions.js';
import { decisionOriginSchema, decisionStateSchema } from './decisions.js';
import { artifactReferenceKindSchema } from './artifacts.js';
import {
  evidenceArtifactSnapshotSchema,
  evidenceProvenanceSchema,
  evidenceVerdictSchema,
} from './evidence.js';

const positiveInteger = z.number().int().min(1).max(2_147_483_647);
const nonNegativeInteger = z.number().int().min(0).max(2_147_483_647);

const contextCursor = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

export const contextLimitSchema = z
  .union([z.string().regex(/^(?:[1-9]|10)$/), z.number().int().min(1).max(10)])
  .transform((value) => (typeof value === 'string' ? Number(value) : value))
  .default(5);

export const contextQuerySchema = z.strictObject({
  limit: contextLimitSchema,
  cursor: contextCursor.optional(),
  handoff_cursor: contextCursor.optional(),
  decisions: z.boolean().default(false),
  decisions_cursor: contextCursor.optional(),
  references: z.boolean().default(false),
  references_cursor: contextCursor.optional(),
  evidence: z.boolean().default(false),
  evidence_cursor: contextCursor.optional(),
  review: z.boolean().default(false),
  review_cursor: contextCursor.optional(),
});

export type ContextQuery = z.output<typeof contextQuerySchema>;

export const contextDecisionFlagSchema = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

/**
 * Fastify supplies query values as strings, so the opt-in decision selector is
 * parsed strictly at the HTTP boundary. An omitted selector keeps the legacy
 * context result.
 */
export const contextHttpQuerySchema = z.strictObject({
  limit: contextLimitSchema,
  cursor: contextCursor.optional(),
  handoff_cursor: contextCursor.optional(),
  decisions: contextDecisionFlagSchema.optional(),
  decisions_cursor: contextCursor.optional(),
  references: contextDecisionFlagSchema.optional(),
  references_cursor: contextCursor.optional(),
  evidence: contextDecisionFlagSchema.optional(),
  evidence_cursor: contextCursor.optional(),
  review: contextDecisionFlagSchema.optional(),
  review_cursor: contextCursor.optional(),
});

const contextPrincipalSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});

const contextQuestionPrincipalSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});

const contextContinuationSchema = z.strictObject({
  path: z.string().min(1),
  query: z.record(z.string(), z.union([z.string(), z.number()])),
});

const contextSectionMetaSchema = z.strictObject({
  limit: z.number().int().min(1).max(10),
  returned: z.number().int().min(0).max(10),
  total: nonNegativeInteger.optional(),
  truncated: z.boolean(),
  next_cursor: contextCursor.nullable(),
  continuation: contextContinuationSchema.nullable(),
});

const contextTaskRefSchema = z.strictObject({
  id: z.uuid(),
  number: positiveInteger,
  title: authoredNameSchema,
  lifecycle: taskLifecycleSchema,
  version: positiveInteger,
  trashed: z.boolean().optional(),
  detail: z.string().min(1),
});

export const contextDecisionLinkSchema = z.strictObject({
  task_id: z.uuid(),
  number: positiveInteger,
  detail: z.string().min(1),
});

export const contextDecisionSchema = z.strictObject({
  id: z.uuid(),
  revision: positiveInteger,
  state: decisionStateSchema,
  title: authoredTextSchema(400),
  body: authoredTextSchema(20_000),
  body_truncated: z.boolean(),
  origin: decisionOriginSchema,
  created_by: contextPrincipalSchema,
  created_at: z.iso.datetime(),
  links: z.array(contextDecisionLinkSchema).max(10),
  detail: z.string().min(1),
});

export const contextTaskSchema = taskSchema.extend({
  description_truncated: z.boolean(),
  acceptance_criteria_truncated: z.boolean(),
  detail: z.string().min(1),
});

export const contextReadyTaskSchema = readyTaskSchema.extend({
  description_truncated: z.boolean(),
  acceptance_criteria_truncated: z.boolean(),
  detail: z.string().min(1),
});

export const contextAnswerPreviewSchema = z
  .strictObject({
    revision: positiveInteger,
    question_version: positiveInteger,
    author_id: z.uuid(),
    answer: authoredTextSchema(20_000),
    truncated: z.boolean(),
    choice: z.number().int().min(0).max(19).nullable(),
    choice_text: z.string().max(200).nullable(),
    created_at: z.iso.datetime(),
    detail: z.string().min(1),
  })
  .refine(
    (value) =>
      (value.choice === null) === (value.choice_text === null) &&
      (/\S/u.test(value.answer) || value.choice !== null),
  );

export const contextQuestionSchema = z
  .strictObject({
    id: questionIdSchema,
    version: positiveInteger,
    task_id: z.uuid().nullable(),
    requester: contextQuestionPrincipalSchema,
    addressee: contextQuestionPrincipalSchema,
    text: authoredTextSchema(20_000),
    text_truncated: z.boolean(),
    blocking: z.boolean(),
    state: z.enum(['open', 'answered', 'withdrawn']),
    answer_revision: nonNegativeInteger,
    current_answer: contextAnswerPreviewSchema.nullable(),
    detail: z.string().min(1),
  })
  .refine(
    (value) =>
      (!value.blocking || value.task_id !== null) &&
      (value.answer_revision === 0
        ? value.current_answer === null && value.state !== 'answered'
        : value.current_answer !== null &&
          value.current_answer.revision === value.answer_revision &&
          value.current_answer.question_version <= value.version),
  );

export const contextHandoffSchema = taskProgressSchema.extend({
  note_truncated: z.boolean(),
  task: contextTaskRefSchema,
});

const contextBlockerQuestionSchema = z.strictObject({
  id: z.uuid(),
  version: positiveInteger,
  answer_revision: nonNegativeInteger,
  state: z.literal('open'),
  blocking: z.literal(true),
  detail: z.string().min(1),
});

const contextBlockerPrerequisiteSchema = z.strictObject({
  task: contextTaskRefSchema,
  satisfied: z.literal(false),
  detail: z.string().min(1),
});

const contextBlockerManualSchema = z.strictObject({
  id: z.uuid(),
  reason: authoredTextSchema(1_000),
  set_by_id: z.uuid(),
  set_at: z.iso.datetime(),
  detail: z.string().min(1),
});

export const contextBlockerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('open_question'),
    task: contextTaskRefSchema,
    question: contextBlockerQuestionSchema,
  }),
  z.strictObject({
    kind: z.literal('unsatisfied_prerequisite'),
    task: contextTaskRefSchema,
    prerequisite: contextBlockerPrerequisiteSchema,
  }),
  z.strictObject({
    kind: z.literal('manual_blocker'),
    task: contextTaskRefSchema,
    manual_blocker: contextBlockerManualSchema,
  }),
]);

export const contextIdentitySchema = z.strictObject({
  principal: contextPrincipalSchema,
  access: z.strictObject({
    level: z.enum(['read', 'write']),
    pull_enabled: z.boolean(),
  }),
});

export const contextProjectSchema = projectSchema.extend({
  detail: z.string().min(1),
});

export const contextAssignedWorkSectionSchema = z.strictObject({
  ...contextSectionMetaSchema.shape,
  items: z.array(contextTaskSchema).max(10),
});

export const contextReadyWorkSectionSchema = z.strictObject({
  status: z.enum(['available', 'forbidden']),
  scope: z.literal('eligible_flat_leaf').optional(),
  ...contextSectionMetaSchema.shape,
  items: z.array(contextReadyTaskSchema).max(10),
});

export const contextQuestionsSectionSchema = z.strictObject({
  ...contextSectionMetaSchema.shape,
  items: z.array(contextQuestionSchema).max(10),
});

export const contextHandoffsSectionSchema = z.strictObject({
  ...contextSectionMetaSchema.shape,
  items: z.array(contextHandoffSchema).max(10),
});

export const contextBlockersSectionSchema = z.strictObject({
  ...contextSectionMetaSchema.shape,
  items: z.array(contextBlockerSchema).max(10),
});

export const contextDecisionsSectionSchema = z.strictObject({
  status: z.literal('available'),
  scope: z.literal('current_accepted_decisions'),
  ...contextSectionMetaSchema.shape,
  items: z.array(contextDecisionSchema).max(10),
});

export const contextArtifactReferenceTaskSchema = z.strictObject({
  id: z.uuid(),
  number: positiveInteger,
  title: authoredNameSchema,
  detail: z.string().min(1),
});

export const contextArtifactReferenceSchema = z.strictObject({
  id: z.uuid(),
  kind: artifactReferenceKindSchema,
  label: authoredTextSchema(120).nullable(),
  url: z.string().min(18).max(2_048),
  title: authoredTextSchema(300),
  task: contextArtifactReferenceTaskSchema,
  created_at: z.iso.datetime(),
  detail: z.string().min(1),
});

export const contextReferencesSectionSchema = z.strictObject({
  status: z.literal('available'),
  scope: z.literal('project_artifact_references'),
  ...contextSectionMetaSchema.shape,
  items: z.array(contextArtifactReferenceSchema).max(10),
});

export const contextEvidenceSchema = z.strictObject({
  id: z.uuid(),
  provenance: evidenceProvenanceSchema,
  verdict: evidenceVerdictSchema,
  task: contextArtifactReferenceTaskSchema,
  artifact: evidenceArtifactSnapshotSchema.nullable(),
  criterion_ref: z.string().min(1).max(120).nullable(),
  criterion_version: z.string().min(1).max(64).nullable(),
  criterion_digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .nullable(),
  criteria_missing: z.boolean().nullable(),
  submission_id: z.uuid().nullable(),
  created_at: z.iso.datetime(),
  detail: z.string().min(1),
});

export const contextEvidenceSectionSchema = z.strictObject({
  status: z.literal('available'),
  scope: z.literal('project_evidence'),
  ...contextSectionMetaSchema.shape,
  items: z.array(contextEvidenceSchema).max(10),
});

export const contextReviewSchema = z.strictObject({
  request_id: z.uuid(),
  submission_id: z.uuid(),
  task_id: z.uuid(),
  task_number: positiveInteger,
  task_title: authoredNameSchema,
  mode: z.enum(['claimed', 'quick', 'grouping']),
  task_version: positiveInteger,
  expected_task_version: positiveInteger,
  criterion_ref: z.string().min(1).max(120),
  criterion_version: z.string().min(1).max(64),
  criterion_digest: z.string().regex(/^[0-9a-f]{64}$/u),
  criteria_missing: z.boolean(),
  generation: z.uuid().nullable(),
  requested_by_id: z.uuid(),
  requested_at: z.iso.datetime(),
  detail: z.string().min(1),
});

export const contextReviewSectionSchema = z.strictObject({
  status: z.enum(['available', 'forbidden']),
  scope: z.literal('project_pending_reviews').optional(),
  ...contextSectionMetaSchema.shape,
  items: z.array(contextReviewSchema).max(10),
});

export const contextTruncationSchema = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        section: z.enum([
          'assigned_work',
          'ready_work',
          'addressed_questions',
          'requested_questions',
          'recent_handoffs',
          'prerequisites_blockers',
          'decisions',
          'references',
          'evidence',
          'review',
        ]),
        limit: z.number().int().min(1).max(10),
        returned: z.number().int().min(0).max(10),
        total: nonNegativeInteger.optional(),
        truncated: z.boolean(),
        next_cursor: contextCursor.nullable(),
      }),
    )
    .max(10),
});

export const contextFreshnessSchema = z.strictObject({
  as_of: z.iso.datetime(),
  mode: z.literal('repeatable_read_snapshot'),
  consistency: z.literal('single_read_transaction'),
  read_only: z.literal(true),
  guarantees: z.array(z.string().min(1)).min(1),
  does_not_guarantee: z.array(z.string().min(1)).min(1),
});

export const projectContextResponseSchema = z.strictObject({
  identity: contextIdentitySchema,
  project: contextProjectSchema,
  assigned_work: contextAssignedWorkSectionSchema,
  ready_work: contextReadyWorkSectionSchema,
  addressed_questions: contextQuestionsSectionSchema,
  requested_questions: contextQuestionsSectionSchema,
  recent_handoffs: contextHandoffsSectionSchema,
  prerequisites_blockers: contextBlockersSectionSchema,
  decisions: contextDecisionsSectionSchema.optional(),
  references: contextReferencesSectionSchema.optional(),
  evidence: contextEvidenceSectionSchema.optional(),
  review: contextReviewSectionSchema.optional(),
  truncation: contextTruncationSchema,
  freshness: contextFreshnessSchema,
});

export type ProjectContext = z.output<typeof projectContextResponseSchema>;
export type ProjectContextResponse = ProjectContext;
export type ContextTask = z.output<typeof contextTaskSchema>;
export type ContextReadyTask = z.output<typeof contextReadyTaskSchema>;
export type ContextQuestion = z.output<typeof contextQuestionSchema>;
export type ContextHandoff = z.output<typeof contextHandoffSchema>;
export type ContextBlocker = z.output<typeof contextBlockerSchema>;
export type ContextDecision = z.output<typeof contextDecisionSchema>;
export type ContextArtifactReference = z.output<
  typeof contextArtifactReferenceSchema
>;
export type ContextReferencesSection = z.output<
  typeof contextReferencesSectionSchema
>;
export type ContextEvidence = z.output<typeof contextEvidenceSchema>;
export type ContextEvidenceSection = z.output<
  typeof contextEvidenceSectionSchema
>;
export type ContextReview = z.output<typeof contextReviewSchema>;
export type ContextReviewSection = z.output<typeof contextReviewSectionSchema>;
