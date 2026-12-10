import type { PoolClient } from 'pg';
import type { ReadyTask, Task } from '@arkebraid/contracts';
import { DomainError, type Actor } from './context.js';

/** A cancelled or trashed prerequisite remains a relationship but cannot satisfy it. */
export const satisfiedPrerequisite =
  "p.lifecycle='done' AND p.trashed_at IS NULL";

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
  projectId: string,
  dependentId: string,
  prerequisiteId: string,
): Promise<void> {
  const result = await client.query(
    `WITH RECURSIVE reached(id) AS (
      SELECT $4::uuid
      UNION
      SELECT d.prerequisite_task_id FROM public.task_dependencies d
      JOIN reached r ON r.id=d.dependent_task_id
      WHERE d.workspace_id=$1 AND d.project_id=$2
    ) SELECT 1 FROM reached WHERE id=$3 LIMIT 1`,
    [actor.workspaceId, projectId, dependentId, prerequisiteId],
  );
  if (result.rowCount) throw new DomainError('conflict_dependency_cycle');
}

/** Check after a tentative write under the project lock. New wait cycles must
 * pass through the moved, restored, reopened or newly dependent task. */
export async function checkWaitCycle(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<void> {
  const result = await client.query(
    `WITH RECURSIVE unfinished_tasks AS NOT MATERIALIZED (
      SELECT id,parent_id FROM public.tasks WHERE workspace_id=$1 AND project_id=$2
        AND trashed_at IS NULL AND lifecycle IN ('open','in_progress')
    ), edges(source,target) AS NOT MATERIALIZED (
      SELECT parent.id,child.id FROM unfinished_tasks child
      JOIN unfinished_tasks parent ON parent.id=child.parent_id
      UNION ALL
      SELECT d.dependent_task_id,d.prerequisite_task_id FROM public.task_dependencies d
      JOIN unfinished_tasks dependent ON dependent.id=d.dependent_task_id
      JOIN unfinished_tasks prerequisite ON prerequisite.id=d.prerequisite_task_id
      WHERE d.workspace_id=$1 AND d.project_id=$2
    ), reached(id) AS (
      SELECT target FROM edges WHERE source=$3
      UNION
      SELECT e.target FROM edges e JOIN reached r ON r.id=e.source
    ) SELECT 1 FROM reached WHERE id=$3 LIMIT 1`,
    [actor.workspaceId, projectId, taskId],
  );
  if (result.rowCount) throw new DomainError('conflict_dependency_cycle');
}

export async function dependentTaskIds(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  prerequisiteId: string,
): Promise<string[]> {
  const result = await client.query<{ dependent_task_id: string }>(
    `SELECT dependent_task_id FROM public.task_dependencies
    WHERE workspace_id=$1 AND project_id=$2 AND prerequisite_task_id=$3`,
    [actor.workspaceId, projectId, prerequisiteId],
  );
  return result.rows.map((row) => row.dependent_task_id);
}
