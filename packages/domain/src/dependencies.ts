import { createHash } from 'node:crypto';
import {
  idempotencyKeySchema,
  taskDependenciesQuerySchema,
  taskDependencyListResponseSchema,
  taskDependencyWriteSchema,
  taskManualBlockerWriteSchema,
  taskSchema,
  type Task,
  type TaskDependenciesQuery,
  type TaskDependencyListResponse,
  type TaskDependencyWrite,
  type TaskManualBlockerWrite,
} from '@arkebraid/contracts';
import {
  authorizedProject,
  DomainError,
  currentProof,
  fenceActor,
  lockProjects,
  positiveVersion,
  record,
  transaction,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import {
  asTask,
  audit,
  idempotent,
  parsed,
  purgeExpired,
  taskRow,
  versioned,
} from './core.js';
import { bumpRelatedTasks, unfinished } from './hierarchy.js';
import { assertNoPendingReview } from './review-fence.js';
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

interface DependencyPeerRow {
  prerequisite_task_id: string;
  dependent_task_id: string;
  cross_project: boolean;
  peer_accessible: boolean;
  peer_id: string;
  peer_project_id: string;
  peer_number: number;
  peer_title: string;
  peer_lifecycle: Task['lifecycle'];
  peer_version: number;
  peer_trashed: boolean;
  satisfied: boolean;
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
    'read',
    async (client, current, project, task, owner) => {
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
      const counterpart = prerequisites
        ? 'd.prerequisite_task_id'
        : 'd.dependent_task_id';
      const { rows } = await client.query<DependencyPeerRow>(
        `SELECT d.prerequisite_task_id, d.dependent_task_id,
        (d.project_id <> d.prerequisite_project_id) AS cross_project,
        ($6::boolean OR peer.project_id = $2 OR EXISTS (
          SELECT 1 FROM public.project_access a
          WHERE a.workspace_id = d.workspace_id AND a.project_id = peer.project_id
            AND a.principal_id = $7
        )) AS peer_accessible,
        peer.id AS peer_id, peer.project_id AS peer_project_id,
        peer.number AS peer_number, peer.title AS peer_title,
        peer.lifecycle AS peer_lifecycle, peer.version AS peer_version,
        (peer.trashed_at IS NOT NULL) AS peer_trashed,
        (${satisfiedPrerequisite}) AS satisfied
      FROM public.task_dependencies d
      JOIN public.tasks p ON p.workspace_id = d.workspace_id
        AND p.project_id = d.prerequisite_project_id AND p.id = d.prerequisite_task_id
      JOIN public.tasks peer ON peer.workspace_id = d.workspace_id
        AND peer.project_id = ${prerequisites ? 'd.prerequisite_project_id' : 'd.project_id'}
        AND peer.id = ${counterpart}
      WHERE d.workspace_id = $1
        AND ${prerequisites ? 'd.project_id = $2 AND d.dependent_task_id = $3' : 'd.prerequisite_project_id = $2 AND d.prerequisite_task_id = $3'}
        AND ($4::uuid IS NULL OR ${counterpart} > $4)
      ORDER BY ${counterpart} LIMIT $5`,
        [
          current.workspaceId,
          project.id,
          task.id,
          cursor,
          query.limit + 1,
          owner,
          current.principalId,
        ],
      );
      const items = rows.slice(0, query.limit).map((row) => ({
        prerequisite_task_id: row.prerequisite_task_id,
        dependent_task_id: row.dependent_task_id,
        cross_project: row.cross_project,
        task: row.peer_accessible
          ? {
              id: row.peer_id,
              ...(row.cross_project ? { project_id: row.peer_project_id } : {}),
              number: row.peer_number,
              title: row.peer_title,
              lifecycle: row.peer_lifecycle,
              version: row.peer_version,
              trashed: row.peer_trashed,
            }
          : { id: row.peer_id, redacted: true as const },
        satisfied: row.satisfied,
      }));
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
  if (!positiveVersion(version)) throw new DomainError('validation_failed');
  const idempotencyKey = parsed(idempotencyKeySchema, key);
  const taskId = uuid(id);
  const input = parsed(taskDependencyWriteSchema, supplied);
  input.prerequisite_task_id = uuid(input.prerequisite_task_id);
  await purgeExpired(pool);
  return transaction(pool, async (client) => {
    const dependent = await client.query<{ project_id: string }>(
      'SELECT project_id FROM public.tasks WHERE workspace_id = $1 AND id = $2',
      [actor.workspaceId, taskId],
    );
    const dependentProjectId = dependent.rows[0]?.project_id;
    if (dependentProjectId === undefined) throw new DomainError('not_found');
    const prerequisite = await client.query<{ project_id: string }>(
      'SELECT project_id FROM public.tasks WHERE workspace_id = $1 AND id = $2',
      [actor.workspaceId, input.prerequisite_task_id],
    );
    const prerequisiteProjectId = prerequisite.rows[0]?.project_id;
    await lockProjects(
      client,
      prerequisiteProjectId
        ? [dependentProjectId, prerequisiteProjectId]
        : [dependentProjectId],
    );
    const owner = await fenceActor(client, actor);
    const project = await authorizedProject(
      client,
      actor,
      owner,
      dependentProjectId,
      'write',
      true,
      add ? 'dependency.add' : 'dependency.remove',
    );
    const previous = await taskRow(client, actor, taskId, project.id, true);
    const result = await idempotent(
      client,
      actor,
      project.id,
      add ? 'task.dependency.add' : 'task.dependency.remove',
      idempotencyKey,
      { task_id: previous.id, version, input },
      200,
      taskSchema,
      async () => {
        liveTask(project, previous);
        // Dependency and blocker relationships decide readiness for the very
        // task under review; changing them while it is pending would make the
        // frozen decision stale, so they are refused.
        await assertNoPendingReview(client, actor, previous);
        if (!unfinished(previous.lifecycle))
          throw new DomainError('invalid_transition');
        if (!prerequisiteProjectId) throw new DomainError('not_found');
        const prerequisiteProject =
          prerequisiteProjectId === project.id
            ? project
            : await authorizedProject(
                client,
                actor,
                owner,
                prerequisiteProjectId,
                'read',
              );
        const prerequisite = await taskRow(
          client,
          actor,
          input.prerequisite_task_id,
          prerequisiteProject.id,
        );
        if (add) {
          if (prerequisite.trashed_at !== null)
            throw new DomainError('task_trashed');
          await checkDependencyCycle(
            client,
            actor,
            project.id,
            previous.id,
            prerequisite.id,
          );
        }
        versioned(previous, version);
        versioned(prerequisite, input.prerequisite_version);
        await currentProof(client, actor);
        if (add) {
          const inserted = await client.query(
            `INSERT INTO public.task_dependencies
            (workspace_id, project_id, prerequisite_project_id,
             dependent_task_id, prerequisite_task_id, created_by_id)
            VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
            [
              actor.workspaceId,
              project.id,
              prerequisiteProject.id,
              previous.id,
              prerequisite.id,
              actor.principalId,
            ],
          );
          if (inserted.rowCount !== 1)
            throw new DomainError('conflict_dependency_exists');
          if (unfinished(prerequisite.lifecycle))
            await checkWaitCycle(client, actor, project.id, previous.id);
        } else {
          const removed = await client.query(
            `DELETE FROM public.task_dependencies
            WHERE workspace_id=$1 AND project_id=$2 AND prerequisite_project_id=$3
              AND dependent_task_id=$4 AND prerequisite_task_id=$5`,
            [
              actor.workspaceId,
              project.id,
              prerequisiteProject.id,
              previous.id,
              prerequisite.id,
            ],
          );
          if (removed.rowCount !== 1) throw new DomainError('not_found');
        }
        await bumpRelatedTasks(client, actor, project.id, [previous.id]);
        if (prerequisiteProject.status !== 'archived')
          await bumpRelatedTasks(client, actor, prerequisiteProject.id, [
            prerequisite.id,
          ]);
        await audit(
          client,
          actor,
          add ? 'task_dependency_added' : 'task_dependency_removed',
          previous.id,
          {
            project_id: project.id,
            prerequisite_project_id: prerequisiteProject.id,
            prerequisite_task_id: prerequisite.id,
            previous_version: previous.version,
            version: previous.version + 1,
          },
        );
        const updated = await taskRow(client, actor, previous.id, project.id);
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
            workspaceId: actor.workspaceId,
            projectId: project.id,
            eventType: 'task.ready',
            data: { task_id: updated.id, number: updated.number },
          });
        return updated;
      },
    );
    await currentProof(client, actor);
    return result;
  });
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
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      if (!unfinished(previous.lifecycle))
        throw new DomainError('invalid_transition');
      versioned(previous, version);
      // A manual blocker decides readiness for the task under review, so
      // setting or clearing one while it is pending would make the frozen
      // decision stale. This is a separate command from dependency.add/remove.
      await assertNoPendingReview(client, actor, previous);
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
