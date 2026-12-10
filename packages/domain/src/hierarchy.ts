import type { Task } from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import { DomainError, MAX_VERSION, type Actor } from './context.js';

export const unfinished = (lifecycle: Task['lifecycle']) =>
  lifecycle === 'open' || lifecycle === 'in_progress';

/** Call with the project lock held, before attaching or making a task live. */
export async function checkAncestors(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  parentId: string | null,
  lifecycle: Task['lifecycle'],
  taskId?: string,
): Promise<void> {
  if (parentId === null) return;
  const { rows } = await client.query<{
    id: string;
    lifecycle: Task['lifecycle'];
    trashed: boolean;
    cycle: boolean;
  }>(
    `WITH RECURSIVE ancestors AS (
      SELECT id,parent_id,lifecycle,trashed_at FROM public.tasks
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3
      UNION ALL
      SELECT t.id,t.parent_id,t.lifecycle,t.trashed_at FROM public.tasks t
      JOIN ancestors a ON t.id=a.parent_id
      WHERE t.workspace_id=$1 AND t.project_id=$2
    ) CYCLE id SET cycle USING path
    SELECT id,lifecycle,trashed_at IS NOT NULL AS trashed,cycle FROM ancestors`,
    [actor.workspaceId, projectId, parentId],
  );
  if (rows.length === 0) throw new DomainError('not_found');
  if (
    rows.some(
      (row) =>
        row.id === taskId ||
        row.cycle ||
        row.trashed ||
        (unfinished(lifecycle) && !unfinished(row.lifecycle)),
    )
  )
    throw new DomainError('conflict_hierarchy');
}

/** Invalidate stale writes on each affected task once per relationship change. */
export async function bumpRelatedTasks(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(taskIds.filter((id) => id !== null))];
  if (ids.length === 0) return;
  const result = await client.query(
    `UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
    WHERE workspace_id=$1 AND project_id=$2 AND id=ANY($3::uuid[]) AND version<$4`,
    [actor.workspaceId, projectId, ids, MAX_VERSION],
  );
  if (result.rowCount !== ids.length)
    throw new DomainError('service_unavailable');
}
