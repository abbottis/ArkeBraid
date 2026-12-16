import { createHash } from 'node:crypto';
import {
  taskDependenciesQuerySchema,
  taskDependencyListResponseSchema,
  taskDependencyWriteSchema,
  taskManualBlockerWriteSchema,
  type Task,
  type TaskDependenciesQuery,
  type TaskDependencyListResponse,
  type TaskDependencyWrite,
  type TaskManualBlockerWrite,
} from '@arkebraid/contracts';
import {
  DomainError,
  currentProof,
  record,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { asTask, audit, parsed, taskRow, versioned } from './core.js';
import { bumpRelatedTasks, unfinished } from './hierarchy.js';
import {
  checkDependencyCycle,
  checkWaitCycle,
  satisfiedPrerequisite,
} from './readiness.js';
import { liveTask, taskCommand } from './task-command.js';
import { enqueueWebhookEvent } from './webhook-writer.js';

function readCursor(
  cursor: string | undefined,
  fingerprint: string,
): string | null {
  if (cursor === undefined) return null;
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(value) || value.length !== 2 || value[0] !== fingerprint)
      throw new DomainError('validation_failed');
    return uuid(value[1]);
  } catch {
    throw new DomainError('validation_failed');
  }
}

export async function listTaskDependencies(
  pool: Pool,
  actor: Actor,
  id: string,
  supplied: TaskDependenciesQuery,
): Promise<TaskDependencyListResponse> {
  if (!record(supplied) || !Number.isInteger(supplied.limit))
    throw new DomainError('validation_failed');
  const query = parsed(taskDependenciesQuerySchema, {
    ...supplied,
    limit: String(supplied.limit),
  });
  return asTask(
    pool,
    actor,
    id,
    'read',
    async (client, current, project, task) => {
      const scope = [
        current.workspaceId,
        current.principalId,
        project.id,
        task.id,
        query.direction,
      ];
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(scope))
        .digest('base64url');
      const cursor = readCursor(query.cursor, fingerprint);
      const prerequisites = query.direction === 'prerequisites';
      const selected = prerequisites
        ? 'd.dependent_task_id'
        : 'd.prerequisite_task_id';
      const counterpart = prerequisites
        ? 'd.prerequisite_task_id'
        : 'd.dependent_task_id';
      const { rows } = await client.query<
        TaskDependencyListResponse['items'][number]
      >(
        `SELECT d.prerequisite_task_id,d.dependent_task_id,
        jsonb_build_object('id',peer.id,'number',peer.number,'title',peer.title,
          'lifecycle',peer.lifecycle,'version',peer.version,'trashed',peer.trashed_at IS NOT NULL) AS task,
        (${satisfiedPrerequisite}) AS satisfied
      FROM public.task_dependencies d
      JOIN public.tasks p ON p.workspace_id=d.workspace_id AND p.project_id=d.project_id AND p.id=d.prerequisite_task_id
      JOIN public.tasks peer ON peer.workspace_id=d.workspace_id AND peer.project_id=d.project_id AND peer.id=${counterpart}
      WHERE d.workspace_id=$1 AND d.project_id=$2 AND ${selected}=$3
        AND ($4::uuid IS NULL OR ${counterpart}>$4)
      ORDER BY ${counterpart} LIMIT $5`,
        [current.workspaceId, project.id, task.id, cursor, query.limit + 1],
      );
      const items = rows.slice(0, query.limit);
      const last = items.at(-1);
      return taskDependencyListResponseSchema.parse({
        items,
        returned: items.length,
        next_cursor:
          rows.length > query.limit && last
            ? Buffer.from(JSON.stringify([fingerprint, last.task.id])).toString(
                'base64url',
              )
            : null,
      });
    },
  );
}

async function changeDependency(
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  supplied: TaskDependencyWrite,
  add: boolean,
) {
  const input = parsed(taskDependencyWriteSchema, supplied);
  input.prerequisite_task_id = uuid(input.prerequisite_task_id);
  return taskCommand(
    pool,
    actor,
    id,
    version,
    key,
    add ? 'dependency.add' : 'dependency.remove',
    input,
    'writer',
    async (client, current, project, previous, owner) => {
      liveTask(project, previous);
      if (!unfinished(previous.lifecycle))
        throw new DomainError('invalid_transition');
      let prerequisite: Task;
      try {
        prerequisite = await taskRow(
          client,
          current,
          input.prerequisite_task_id,
          project.id,
        );
      } catch (error) {
        if (!(error instanceof DomainError) || error.code !== 'not_found')
          throw error;
        // An accessible task in another project of this workspace is a
        // distinct conflict; inaccessible or foreign targets stay not_found.
        const crossProject = await client.query(
          `SELECT 1 FROM public.tasks t
          WHERE t.workspace_id=$1 AND t.id=$2 AND t.project_id<>$3
            AND ($4::boolean OR EXISTS (
              SELECT 1 FROM public.project_access a
              WHERE a.workspace_id=t.workspace_id AND a.project_id=t.project_id AND a.principal_id=$5
            ))
          LIMIT 1`,
          [
            current.workspaceId,
            input.prerequisite_task_id,
            project.id,
            owner,
            current.principalId,
          ],
        );
        if (crossProject.rowCount)
          throw new DomainError('conflict_cross_project_dependency');
        throw error;
      }
      if (add) {
        if (prerequisite.trashed_at !== null)
          throw new DomainError('task_trashed');
        await checkDependencyCycle(
          client,
          current,
          project.id,
          previous.id,
          prerequisite.id,
        );
      }
      versioned(previous, version);
      versioned(prerequisite, input.prerequisite_version);
      await currentProof(client, current);
      const values = [
        current.workspaceId,
        project.id,
        previous.id,
        prerequisite.id,
      ];
      if (add) {
        const inserted = await client.query(
          `INSERT INTO public.task_dependencies
          (workspace_id,project_id,dependent_task_id,prerequisite_task_id,created_by_id)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [...values, current.principalId],
        );
        if (inserted.rowCount !== 1)
          throw new DomainError('conflict_dependency_exists');
        if (unfinished(prerequisite.lifecycle))
          await checkWaitCycle(client, current, project.id, previous.id);
      } else {
        const removed = await client.query(
          `DELETE FROM public.task_dependencies WHERE workspace_id=$1 AND project_id=$2
          AND dependent_task_id=$3 AND prerequisite_task_id=$4`,
          values,
        );
        if (removed.rowCount !== 1) throw new DomainError('not_found');
      }
      await bumpRelatedTasks(client, current, project.id, [
        previous.id,
        prerequisite.id,
      ]);
      await audit(
        client,
        current,
        add ? 'task_dependency_added' : 'task_dependency_removed',
        previous.id,
        {
          project_id: project.id,
          prerequisite_task_id: prerequisite.id,
          previous_version: previous.version,
          version: previous.version + 1,
          prerequisite_version: prerequisite.version + 1,
        },
      );
      const updated = await taskRow(client, current, previous.id, project.id);
      if (
        !add &&
        project.status === 'active' &&
        updated.trashed_at === null &&
        updated.lifecycle === 'open' &&
        updated.active_claim === null &&
        updated.child_count === 0 &&
        updated.blocking_question_count === 0 &&
        updated.blocking_prerequisite_count === 0 &&
        updated.manual_blocker === null
      )
        await enqueueWebhookEvent(client, {
          workspaceId: current.workspaceId,
          projectId: project.id,
          eventType: 'task.ready',
          data: { task_id: updated.id, number: updated.number },
        });
      return updated;
    },
  );
}

export const addTaskDependency = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: TaskDependencyWrite,
) => changeDependency(pool, actor, id, version, key, input, true);

export const removeTaskDependency = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: TaskDependencyWrite,
) => changeDependency(pool, actor, id, version, key, input, false);

function changeManualBlocker(
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: TaskManualBlockerWrite | null,
) {
  return taskCommand(
    pool,
    actor,
    id,
    version,
    key,
    input ? 'blocker.set' : 'blocker.clear',
    input ?? {},
    'writer',
    async (client, current, project, previous) => {
      liveTask(project, previous);
      if (!unfinished(previous.lifecycle))
        throw new DomainError('invalid_transition');
      versioned(previous, version);
      const active = previous.manual_blocker;
      if (!input && !active) throw new DomainError('invalid_transition');
      await currentProof(client, current);
      if (active) {
        const cleared = await client.query(
          `UPDATE public.manual_blockers SET cleared_at=clock_timestamp(),cleared_by_id=$5
          WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4 AND cleared_at IS NULL`,
          [
            current.workspaceId,
            project.id,
            previous.id,
            active.id,
            current.principalId,
          ],
        );
        if (cleared.rowCount !== 1)
          throw new DomainError('conflict_stale_version');
      }
      let blockerId: string | null = null;
      if (input) {
        const result = await client.query<{ id: string }>(
          `INSERT INTO public.manual_blockers (workspace_id,project_id,task_id,reason,set_by_id)
          VALUES($1,$2,$3,$4,$5) RETURNING id`,
          [
            current.workspaceId,
            project.id,
            previous.id,
            input.reason,
            current.principalId,
          ],
        );
        blockerId = result.rows[0]?.id ?? null;
        if (blockerId === null) throw new DomainError('service_unavailable');
      }
      await bumpRelatedTasks(client, current, project.id, [previous.id]);
      await audit(
        client,
        current,
        input ? 'task_blocker_set' : 'task_blocker_cleared',
        previous.id,
        {
          project_id: project.id,
          blocker_id: blockerId,
          cleared_blocker_id: active?.id ?? null,
          previous_version: previous.version,
          version: previous.version + 1,
        },
      );
      const updated = await taskRow(client, current, previous.id, project.id);
      if (
        !input &&
        project.status === 'active' &&
        updated.trashed_at === null &&
        updated.lifecycle === 'open' &&
        updated.active_claim === null &&
        updated.child_count === 0 &&
        updated.blocking_question_count === 0 &&
        updated.blocking_prerequisite_count === 0 &&
        updated.manual_blocker === null
      )
        await enqueueWebhookEvent(client, {
          workspaceId: current.workspaceId,
          projectId: project.id,
          eventType: 'task.ready',
          data: { task_id: updated.id, number: updated.number },
        });
      return updated;
    },
  );
}

export const setTaskManualBlocker = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: TaskManualBlockerWrite,
) =>
  changeManualBlocker(
    pool,
    actor,
    id,
    version,
    key,
    parsed(taskManualBlockerWriteSchema, input),
  );

export const clearTaskManualBlocker = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => changeManualBlocker(pool, actor, id, version, key, null);
