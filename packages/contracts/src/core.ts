import { z } from 'zod';
import {
  labelIdListSchema,
  labelIdSchema,
  taskLabelSummarySchema,
  taskTriageBucketSchema,
} from './labels.js';

const invalidSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);
const supportedText = (value: string) =>
  !value.includes('\0') && !invalidSurrogate.test(value);

/** Authored text stays byte-for-byte intact; only unsupported encodings are rejected. */
export const authoredTextSchema = (limit: number) =>
  z.string().max(limit).refine(supportedText);
export const authoredNameSchema = authoredTextSchema(200)
  .min(1)
  .refine((value) => /\S/u.test(value));
const description = authoredTextSchema(20_000);
const authoredReason = authoredTextSchema(1_000)
  .min(1)
  .refine((value) => /\S/u.test(value));
export const taskLifecycleSchema = z.enum([
  'open',
  'in_progress',
  'done',
  'cancelled',
]);
const priority = z.enum(['low', 'normal', 'high', 'urgent']);
// PostgreSQL DATE has no year zero; calendar strings remain independent of timezones.
const calendarDate = z.iso.date().regex(/^(?!0000-)/);
const cursor = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));
const limit = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .refine((value) => !/\s/u.test(value))
  .transform(Number)
  .pipe(z.number().int().min(1).max(100))
  .default(25);

// An absolute reference without URL userinfo, query or fragment.
export const repoUrlSchema = authoredTextSchema(2_048)
  .regex(/^(?:https?|ssh|git):\/\/[^/@]+(?:\/|$)/iu)
  .refine((value) => !/[\s\p{Cc}\\?#]/u.test(value) && URL.canParse(value));

const repoDefaultBranchSchema = authoredTextSchema(255)
  .min(1)
  .refine(
    (value) =>
      value !== '@' &&
      value !== 'HEAD' &&
      !value.startsWith('-') &&
      !value.endsWith('.') &&
      !/[\s\p{Cc}~^:?*[\\]|\.\.|@\{/u.test(value) &&
      value
        .split('/')
        .every(
          (part) =>
            part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'),
        ),
  );

const repoMonorepoDirSchema = authoredTextSchema(1_024)
  .refine((value) => !/[\p{Cc}\\:]/u.test(value))
  .refine((value) =>
    value
      .split('/')
      .map((part) => part.trim())
      .every((part) => part.length > 0 && part !== '.' && part !== '..'),
  );

export const optionalRepositoryMetadata = {
  repo_url: repoUrlSchema.nullable().optional(),
  repo_default_branch: repoDefaultBranchSchema.nullable().optional(),
  repo_monorepo_dir: repoMonorepoDirSchema.nullable().optional(),
};

export const projectReadinessPolicySchema = z.strictObject({
  mode: z.enum(['advisory', 'strict']).default('advisory'),
  require_description: z.boolean().default(true),
  require_acceptance_criteria: z.boolean().default(false),
});
export const taskReadinessMissingSchema = z.enum([
  'description',
  'acceptance_criteria',
  'blocking_question',
  'blocking_prerequisite',
  'manual_blocker',
  'not_leaf',
  'project_inactive',
]);
export const taskReadinessSchema = z.strictObject({
  ready_for_handoff: z.boolean(),
  policy_mode: z.enum(['advisory', 'strict']),
  missing: z.array(taskReadinessMissingSchema),
});

export const projectCreateSchema = z.strictObject({
  name: authoredNameSchema,
  description: description.default(''),
  objective: description.default(''),
  working_rules: description.default(''),
  readiness_policy: projectReadinessPolicySchema.optional(),
  ...optionalRepositoryMetadata,
});

export const taskIdSchema = z.uuid();
export const taskCreateSchema = z
  .strictObject({
    project_id: z.uuid(),
    title: authoredNameSchema,
    description: description.default(''),
    acceptance_criteria: description.default(''),
    assignee_id: z.uuid().nullable().default(null),
    pull_enabled: z.boolean().default(false),
    priority: priority.default('normal'),
    position: integer.optional(),
    due_date: calendarDate.nullable().default(null),
    parent_id: taskIdSchema.optional(),
    parent_version: positiveInteger.optional(),
    label_ids: labelIdListSchema.default([]),
  })
  .refine(
    (value) =>
      (value.parent_id === undefined) === (value.parent_version === undefined),
  );

export const taskPatchSchema = z
  .strictObject({
    title: authoredNameSchema.optional(),
    description: description.optional(),
    acceptance_criteria: description.optional(),
    assignee_id: z.uuid().nullable().optional(),
    pull_enabled: z.boolean().optional(),
    priority: priority.optional(),
    position: integer.optional(),
    due_date: calendarDate.nullable().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export const taskClaimSchema = z.strictObject({
  acknowledged_handoff_id: z.uuid().optional(),
});
export const taskReleaseSchema = z.strictObject({ generation: z.uuid() });
export const taskMoveSchema = z
  .strictObject({
    parent_id: taskIdSchema.nullable(),
    parent_version: positiveInteger.optional(),
    position: integer.optional(),
    relative: z
      .strictObject({
        task_id: taskIdSchema,
        version: positiveInteger,
        side: z.enum(['before', 'after']),
      })
      .optional(),
  })
  .refine(
    (value) =>
      (value.parent_id === null) === (value.parent_version === undefined),
  )
  .refine(
    (value) => value.position === undefined || value.relative === undefined,
  );
export const taskCompleteSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('claimed'),
    generation: z.uuid(),
    result: description.default(''),
  }),
  z.strictObject({
    mode: z.literal('quick'),
    result: description.default(''),
  }),
  z.strictObject({
    mode: z.literal('grouping'),
    result: description.default(''),
  }),
]);
export const taskRecoverSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('release'),
    generation: z.uuid(),
    reason: authoredReason,
  }),
  z.strictObject({
    action: z.literal('start'),
    generation: z.uuid().nullable(),
    reason: authoredReason,
  }),
  z.strictObject({
    action: z.literal('complete'),
    generation: z.uuid().nullable(),
    reason: authoredReason,
    result: description.default(''),
  }),
]);

const taskPrincipalSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string().refine(supportedText),
});
export const activeClaimSchema = z.strictObject({
  generation: z.uuid(),
  principal_id: z.uuid(),
  principal: taskPrincipalSchema,
  acquired_at: z.iso.datetime(),
  last_progress_at: z.iso.datetime().nullable().default(null),
  acknowledged_handoff_id: z.uuid().nullable().default(null),
});
export const taskCompletionSchema = z.strictObject({
  id: z.uuid(),
  generation: z.uuid().nullable(),
  author_id: z.uuid(),
  result: description,
  created_at: z.iso.datetime(),
});

export const taskDependencyWriteSchema = z.strictObject({
  prerequisite_task_id: taskIdSchema,
  prerequisite_version: positiveInteger,
});
export const taskDependenciesQuerySchema = z.strictObject({
  direction: z.enum(['prerequisites', 'dependents']).default('prerequisites'),
  limit,
  cursor: cursor.optional(),
});
export const taskDependencyPeerSchema = z.strictObject({
  id: taskIdSchema,
  project_id: z.uuid().optional(),
  number: positiveInteger,
  title: authoredNameSchema,
  lifecycle: taskLifecycleSchema,
  version: positiveInteger,
  trashed: z.boolean(),
  redacted: z.literal(false).optional(),
});
export const taskDependencyRedactedPeerSchema = z.strictObject({
  id: taskIdSchema,
  redacted: z.literal(true),
});
export const taskDependencyListResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      prerequisite_task_id: taskIdSchema,
      dependent_task_id: taskIdSchema,
      cross_project: z.boolean().default(false),
      task: z.union([
        taskDependencyPeerSchema,
        taskDependencyRedactedPeerSchema,
      ]),
      satisfied: z.boolean(),
    }),
  ),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const taskManualBlockerWriteSchema = z.strictObject({
  reason: authoredReason,
});
export const manualBlockerSchema = z.strictObject({
  id: z.uuid(),
  reason: authoredReason,
  set_by_id: z.uuid(),
  set_at: z.iso.datetime(),
});

export const taskSchema = z.strictObject({
  id: taskIdSchema,
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  number: positiveInteger,
  title: authoredNameSchema,
  description,
  acceptance_criteria: description,
  lifecycle: taskLifecycleSchema,
  assignee_id: z.uuid().nullable(),
  assignee: taskPrincipalSchema.nullable(),
  pull_enabled: z.boolean(),
  priority,
  position: integer,
  due_date: calendarDate.nullable(),
  version: positiveInteger,
  created_by_id: z.uuid(),
  trashed_at: z.iso.datetime().nullable(),
  trashed_by_id: z.uuid().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  // Idempotency replay must continue to parse historical task projections.
  active_claim: activeClaimSchema.nullable().default(null),
  completion: taskCompletionSchema.nullable().default(null),
  blocking_question_count: integer.default(0),
  blocking_prerequisite_count: integer.default(0),
  external_link_count: integer.default(0),
  manual_blocker: manualBlockerSchema.nullable().default(null),
  parent_id: taskIdSchema.nullable().default(null),
  origin_idea_id: z.uuid().nullable().default(null),
  child_count: integer.default(0),
  open_child_count: integer.default(0),
  labels: z.array(taskLabelSummarySchema).default([]),
  // Idempotency replay must continue to parse historical task projections.
  readiness: taskReadinessSchema.default({
    ready_for_handoff: true,
    policy_mode: 'advisory',
    missing: [],
  }),
});

export const taskListQuerySchema = z.strictObject({
  project_id: z.uuid(),
  limit,
  cursor: cursor.optional(),
  lifecycle: taskLifecycleSchema.optional(),
  assignee_id: z.union([z.uuid(), z.literal('unassigned')]).optional(),
  parent_id: z.union([taskIdSchema, z.literal('root')]).optional(),
  label_id: labelIdSchema.optional(),
  // Optional planning selector. Omitted means the exact prior unfiltered list;
  // the scoped milestone association is checked in SQL before the keyset limit.
  milestone_id: z.uuid().optional(),
  triage: taskTriageBucketSchema.optional(),
  sort: z.enum(['priority', 'manual']).optional(),
  trashed: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export const readyTaskQuerySchema = z.strictObject({
  project_id: z.uuid(),
  limit,
  cursor: cursor.optional(),
});
export const taskListResponseSchema = z.strictObject({
  tasks: z.array(taskSchema),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const readyTaskSchema = taskSchema.extend({
  selection_reason: z.enum([
    'assigned_open',
    'assigned_resume',
    'human_unassigned',
    'agent_pull',
  ]),
});
export const readyTaskResponseSchema = z.strictObject({
  tasks: z.array(readyTaskSchema),
  returned: integer,
  next_cursor: cursor.nullable(),
  scope: z.literal('eligible_flat_leaf'),
});
export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,128}$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

export type ProjectCreate = z.infer<typeof projectCreateSchema>;
export type ProjectReadinessPolicy = z.infer<
  typeof projectReadinessPolicySchema
>;
export type TaskReadinessMissing = z.infer<typeof taskReadinessMissingSchema>;
export type TaskReadiness = z.infer<typeof taskReadinessSchema>;
export type Task = z.infer<typeof taskSchema>;
export type TaskCreate = z.infer<typeof taskCreateSchema>;
export type TaskPatch = z.infer<typeof taskPatchSchema>;
export type TaskClaim = z.infer<typeof taskClaimSchema>;
export type TaskRelease = z.infer<typeof taskReleaseSchema>;
export type TaskMove = z.infer<typeof taskMoveSchema>;
export type TaskComplete = z.infer<typeof taskCompleteSchema>;
export type TaskRecover = z.infer<typeof taskRecoverSchema>;
export type TaskDependencyWrite = z.infer<typeof taskDependencyWriteSchema>;
export type TaskDependenciesQuery = z.infer<typeof taskDependenciesQuerySchema>;
export type TaskDependencyListResponse = z.infer<
  typeof taskDependencyListResponseSchema
>;
export type TaskManualBlockerWrite = z.infer<
  typeof taskManualBlockerWriteSchema
>;
export type ManualBlocker = z.infer<typeof manualBlockerSchema>;
export type ActiveClaim = z.infer<typeof activeClaimSchema>;
export type TaskCompletion = z.infer<typeof taskCompletionSchema>;
export type ReadyTask = z.infer<typeof readyTaskSchema>;
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;
export type ReadyTaskQuery = z.infer<typeof readyTaskQuerySchema>;
