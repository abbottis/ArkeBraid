import type { PoolClient } from 'pg';
import type {
  ProjectReadinessPolicy,
  ReadyTask,
  Task,
  TaskReadiness,
  TaskReadinessMissing,
} from '@arkebraid/contracts';
import { DomainError, MAX_VERSION, type Actor } from './context.js';

/** A cancelled or trashed prerequisite remains a relationship but cannot satisfy it. */
export const satisfiedPrerequisite =
  "p.lifecycle='done' AND p.trashed_at IS NULL";

/**
 * The exact ECMAScript `\s` set: Unicode WhiteSpace plus LineTerminator.
 * Readiness must treat exactly these code points as whitespace. PostgreSQL's
 * `\s` is locale-dependent, so neither surface may use a locale-dependent
 * class. The SQL ready selector binds {@link ECMASCRIPT_WHITESPACE_PATTERN},
 * and the JavaScript check below is derived from the same list, so both agree
 * on every code point.
 */
export const ECMASCRIPT_WHITESPACE =
  '\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680' +
  '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A' +
  '\u2028\u2029\u202F\u205F\u3000\uFEFF';

const REGEX_METACHARACTER = /[\\^$.*+?()[\]{}|]/gu;

/** One code point as a literal regular-expression alternative. */
function literalAlternative(value: string): string {
  return value.replace(REGEX_METACHARACTER, '\\$&');
}

/** Bound PostgreSQL pattern that matches only when a subject consists
 * entirely of {@link ECMASCRIPT_WHITESPACE}. It is an anchored alternation of
 * the literal code points, so `!~` means "contains non-whitespace". Every
 * alternative is a whole literal sequence, so the match stays correct even
 * when the server encoding is SQL_ASCII; a deterministic `C` collation is used
 * for the regex evaluation. */
export const ECMASCRIPT_WHITESPACE_PATTERN = `^(?:${Array.from(
  ECMASCRIPT_WHITESPACE,
)
  .map(literalAlternative)
  .join('|')})*$`;

/** Cached negated class over {@link ECMASCRIPT_WHITESPACE}; matches one
 * non-whitespace code point. No `g` flag, so `test` has no `lastIndex` state. */
const NON_WHITESPACE = new RegExp(
  `[^${ECMASCRIPT_WHITESPACE.replace(/[\\\]^-]/gu, '\\$&')}]`,
  'u',
);

/** True when `value` contains at least one non-whitespace character. */
export function hasNonWhitespace(value: string): boolean {
  return NON_WHITESPACE.test(value);
}

/**
 * Project readiness policy is advisory metadata except when strict mode blocks
 * a handoff. This pure projection reports every unmet requirement so callers
 * can render it and strict claims can reject an unready task.
 */
export function evaluateTaskReadiness(
  task: {
    description: string;
    acceptance_criteria: string;
    blocking_question_count: number;
    blocking_prerequisite_count: number;
    manual_blocker: unknown;
    child_count: number;
    trashed_at: string | null;
    lifecycle: string;
  },
  project: {
    status: 'active' | 'paused' | 'archived';
    readiness_policy: ProjectReadinessPolicy;
  },
): TaskReadiness {
  const missing: TaskReadinessMissing[] = [];
  if (
    project.status !== 'active' ||
    task.trashed_at !== null ||
    (task.lifecycle !== 'open' && task.lifecycle !== 'in_progress')
  ) {
    missing.push('project_inactive');
  }
  if (task.child_count > 0) missing.push('not_leaf');
  if (task.blocking_question_count > 0) missing.push('blocking_question');
  if (task.blocking_prerequisite_count > 0)
    missing.push('blocking_prerequisite');
  if (task.manual_blocker !== null) missing.push('manual_blocker');
  if (
    project.readiness_policy.require_description &&
    !hasNonWhitespace(task.description)
  ) {
    missing.push('description');
  }
  if (
    project.readiness_policy.require_acceptance_criteria &&
    !hasNonWhitespace(task.acceptance_criteria)
  ) {
    missing.push('acceptance_criteria');
  }
  return {
    ready_for_handoff: missing.length === 0,
    policy_mode: project.readiness_policy.mode,
    missing,
  };
}

/** Describe the path used by an already eligible candidate or claim. */
export function selectionReason(
  actor: Actor,
  task: Pick<Task, 'assignee_id' | 'lifecycle'>,
): ReadyTask['selection_reason'] {
  if (task.assignee_id === actor.principalId)
    return task.lifecycle === 'in_progress'
      ? 'assigned_resume'
      : 'assigned_open';
  return actor.proof.kind === 'session' ? 'human_unassigned' : 'agent_pull';
}

/** Dependency-only cycles are invalid regardless of the current task states. */
export async function checkDependencyCycle(
  client: PoolClient,
  actor: Actor,
  _projectId: string,
  dependentId: string,
  prerequisiteId: string,
): Promise<void> {
  const result = await client.query(
    `WITH RECURSIVE reached(id) AS (
      SELECT $3::uuid
      UNION
      SELECT d.prerequisite_task_id FROM public.task_dependencies d
      JOIN reached r ON r.id=d.dependent_task_id
      WHERE d.workspace_id=$1
    ) SELECT 1 FROM reached WHERE id=$2::uuid LIMIT 1`,
    [actor.workspaceId, dependentId, prerequisiteId],
  );
  if (result.rowCount) throw new DomainError('conflict_dependency_cycle');
}

/** Check after a tentative write under the project lock. New wait cycles must
 * pass through the moved, restored, reopened or newly dependent task. */
export async function checkWaitCycle(
  client: PoolClient,
  actor: Actor,
  _projectId: string,
  taskId: string,
): Promise<void> {
  const result = await client.query(
    `WITH RECURSIVE unfinished_tasks AS NOT MATERIALIZED (
      SELECT id,parent_id FROM public.tasks WHERE workspace_id=$1
        AND trashed_at IS NULL AND lifecycle IN ('open','in_progress')
    ), edges(source,target) AS NOT MATERIALIZED (
      SELECT parent.id,child.id FROM unfinished_tasks child
      JOIN unfinished_tasks parent ON parent.id=child.parent_id
      UNION ALL
      SELECT d.dependent_task_id,d.prerequisite_task_id FROM public.task_dependencies d
      JOIN unfinished_tasks dependent ON dependent.id=d.dependent_task_id
      JOIN unfinished_tasks prerequisite ON prerequisite.id=d.prerequisite_task_id
      WHERE d.workspace_id=$1
    ), reached(id) AS (
      SELECT target FROM edges WHERE source=$2
      UNION
      SELECT e.target FROM edges e JOIN reached r ON r.id=e.source
    ) SELECT 1 FROM reached WHERE id=$2 LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  if (result.rowCount) throw new DomainError('conflict_dependency_cycle');
}

export async function dependentTaskTargets(
  client: PoolClient,
  actor: Actor,
  prerequisiteProjectId: string,
  prerequisiteId: string,
): Promise<
  {
    project_id: string;
    task_id: string;
    project_status: 'active' | 'paused' | 'archived';
  }[]
> {
  const result = await client.query<{
    project_id: string;
    task_id: string;
    project_status: 'active' | 'paused' | 'archived';
  }>(
    `SELECT d.project_id, d.dependent_task_id AS task_id, p.status AS project_status
     FROM public.task_dependencies d
     JOIN public.projects p ON p.workspace_id=d.workspace_id AND p.id=d.project_id
     WHERE d.workspace_id=$1 AND d.prerequisite_project_id=$2
       AND d.prerequisite_task_id=$3
     ORDER BY d.project_id ASC, d.dependent_task_id ASC`,
    [actor.workspaceId, prerequisiteProjectId, prerequisiteId],
  );
  return result.rows;
}

export async function dependentTaskIds(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  prerequisiteId: string,
): Promise<string[]> {
  const result = await client.query<{ dependent_task_id: string }>(
    `SELECT dependent_task_id FROM public.task_dependencies
    WHERE workspace_id=$1 AND project_id=$2 AND prerequisite_project_id=$2
      AND prerequisite_task_id=$3`,
    [actor.workspaceId, projectId, prerequisiteId],
  );
  return result.rows.map((row) => row.dependent_task_id);
}

/**
 * Invalidate every live dependent after its prerequisite state changes. The
 * task rows are row-locked by the bump itself, so no additional project lock is
 * needed; archived projects stay immutable and are never touched.
 */
export async function bumpDependentTasks(
  client: PoolClient,
  actor: Actor,
  prerequisiteProjectId: string,
  prerequisiteId: string,
): Promise<
  {
    project_id: string;
    task_id: string;
    project_status: 'active' | 'paused' | 'archived';
  }[]
> {
  const targets = await dependentTaskTargets(
    client,
    actor,
    prerequisiteProjectId,
    prerequisiteId,
  );
  const live = targets.filter((target) => target.project_status !== 'archived');
  const byProject = new Map<string, string[]>();
  for (const target of live) {
    const ids = byProject.get(target.project_id);
    if (ids === undefined) byProject.set(target.project_id, [target.task_id]);
    else ids.push(target.task_id);
  }
  const projectIds = [...byProject.keys()].sort();
  for (const projectId of projectIds) {
    const ids = byProject.get(projectId)!;
    await client.query(
      `UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND project_id=$2 AND id=ANY($3::uuid[]) AND version<$4`,
      [actor.workspaceId, projectId, ids, MAX_VERSION],
    );
  }
  return live;
}
