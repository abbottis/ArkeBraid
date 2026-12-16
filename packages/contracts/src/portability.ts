import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  repoUrlSchema,
  taskLifecycleSchema,
} from './core.js';
import { handoffReceiptSchema } from './questions.js';
import { exportExternalLinkSchema } from './links.js';
import {
  labelColorSchema,
  labelDescriptionSchema,
  labelIdSchema,
  labelNameSchema,
} from './labels.js';

const integer = z.number().int().min(0).max(2_147_483_647);
const nonNegInt = integer;
const positiveInt = integer.min(1);
const uuid = z.uuid();
const instant = z.iso.datetime();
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

export const projectImportCreateRequestSchema = z.strictObject({
  strategy: z.literal('create_new').default('create_new'),
  dry_run: z.boolean().default(false),
  project_name: authoredNameSchema.optional(),
  bundle: projectExportSchema,
});

export const projectImportMergeRequestSchema = z.strictObject({
  strategy: z.literal('merge_append_only').default('merge_append_only'),
  dry_run: z.boolean().default(false),
  bundle: projectExportSchema,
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
export function validateProjectExportBundle(
  bundle: ProjectExport,
): { ok: true } | { ok: false; reason: string } {
  const uniqueIdChecks: ReadonlyArray<
    readonly [string, ReadonlyArray<string>]
  > = [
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
    ['external_link', bundle.external_links.map((item) => item.id)],
  ];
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
export type ProjectImportCreateRequest = z.infer<
  typeof projectImportCreateRequestSchema
>;
export type ProjectImportMergeRequest = z.infer<
  typeof projectImportMergeRequestSchema
>;
export type ProjectImportCounts = z.infer<typeof projectImportCountsSchema>;
export type ProjectImportResponse = z.infer<typeof projectImportResponseSchema>;
