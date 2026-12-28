import {
  idempotencyKeySchema,
  taskPlanningPatchSchema,
  taskPlanningSchema,
  type TaskPlanning,
  type TaskPlanningPatch,
} from '@arkebraid/contracts';
import {
  currentProof,
  DomainError,
  positiveVersion,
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
  versioned,
  type WriteResult,
} from './core.js';
import { liveTask } from './task-command.js';

/**
 * WP15 task estimate planning domain.
 *
 * An estimate is an authored, finite effort figure in whole minutes. It is
 * stored in its own nullable column and read/written through its own strict
 * projection, so the default task projection and every existing task wire
 * shape stay byte-identical. Unknown (`null`) and authored zero are distinct.
 *
 * The estimate carries no scheduling, readiness, priority, claim or
 * elapsed-time semantics. It never changes task lifecycle, claim generation,
 * review or readiness, and a pending review or a held claim does not block it.
 *
 * Reads use the ordinary shared task read check, so a named agent with an
 * existing read grant may read. Writes reuse the ordinary task update
 * authority (`task.update`) with the canonical task lock, the task ETag and a
 * scoped Idempotency-Key, exactly as an ordinary task edit does. The task
 * version advances exactly once and one server-attributed audit row records
 * only the changed-field name; the authored value is never copied into audit
 * metadata. An equal value at a current version is a genuine no-op: no
 * version bump and no audit.
 */

export async function getTaskPlanning(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
): Promise<TaskPlanning> {
  const taskId = uuid(suppliedTaskId);
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) => {
      const result = await client.query<{ estimate_minutes: number | null }>(
        `SELECT estimate_minutes FROM public.tasks
        WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
        [current.workspaceId, project.id, taskId],
      );
      return taskPlanningSchema.parse({
        task_id: taskId,
        project_id: project.id,
        estimate_minutes: result.rows[0]?.estimate_minutes ?? null,
        task_version: previous.version,
      });
    },
  );
}

/**
 * Explicit estimate write or clear (WP15).
 *
 * `estimate_minutes: null` clears an authored estimate; a whole number sets
 * one. This is deliberately not a task PATCH field. It reuses the ordinary
 * `task.update` authority with the canonical task lock, the existing task
 * version and a scoped Idempotency-Key, so a named agent with the
 * corresponding grant may write just as it may for an ordinary task edit.
 * The task version advances only when the estimate actually changes; a no-op
 * value, a replay and a clear of an already-unknown estimate do not bump it.
 * Task status, blockers, claim generation, review and readiness are
 * untouched, and an active claim or a pending review does not block the
 * write. No value is copied into the audit record.
 */
export async function updateTaskPlanning(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: TaskPlanningPatch,
): Promise<WriteResult<TaskPlanning>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const input = parsed(taskPlanningPatchSchema, supplied);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    suppliedTaskId,
    'write',
    'task.update',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.planning.set',
        key,
        {
          task_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        200,
        taskPlanningSchema,
        async () => {
          liveTask(project, previous);
          versioned(previous, expectedVersion);
          await currentProof(client, current);
          const existing = await client.query<{
            estimate_minutes: number | null;
          }>(
            `SELECT estimate_minutes FROM public.tasks
            WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
            [current.workspaceId, project.id, previous.id],
          );
          const currentEstimate = existing.rows[0]?.estimate_minutes ?? null;
          if (currentEstimate === input.estimate_minutes) {
            // Genuine no-op: no version bump, no audit, no side effect.
            return taskPlanningSchema.parse({
              task_id: previous.id,
              project_id: project.id,
              estimate_minutes: currentEstimate,
              task_version: previous.version,
            });
          }
          const updated = await client.query<{ id: string }>(
            `UPDATE public.tasks SET estimate_minutes = $1,
            version = version + 1, updated_at = clock_timestamp()
            WHERE workspace_id = $2 AND project_id = $3 AND id = $4 AND version = $5
            RETURNING id`,
            [
              input.estimate_minutes,
              current.workspaceId,
              project.id,
              previous.id,
              expectedVersion,
            ],
          );
          if (updated.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          await audit(client, current, 'task_updated', previous.id, {
            project_id: project.id,
            changed_fields: ['estimate_minutes'],
            previous_version: previous.version,
            version: previous.version + 1,
          });
          return taskPlanningSchema.parse({
            task_id: previous.id,
            project_id: project.id,
            estimate_minutes: input.estimate_minutes,
            task_version: previous.version + 1,
          });
        },
        (value) => value.task_id,
      ),
  );
}
