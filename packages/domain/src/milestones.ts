import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  milestoneArchiveInputSchema,
  milestoneCreateInputSchema,
  milestoneListQuerySchema,
  milestoneListResponseSchema,
  milestoneMembershipInputSchema,
  milestoneMembershipSchema,
  milestonePatchInputSchema,
  milestoneRecordSchema,
  type MilestoneArchiveInput,
  type MilestoneCreateInput,
  type MilestoneListResponse,
  type MilestoneMembership,
  type MilestoneMembershipInput,
  type MilestonePatchInput,
  type MilestoneProgress,
  type MilestoneRecord,
  type MilestoneSummary,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  MAX_VERSION,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import {
  asTask,
  audit,
  idempotent,
  parsed,
  versioned,
  writable,
  type WriteResult,
} from './core.js';
import { liveTask, taskCommand } from './task-command.js';
import { cursor, encode, fingerprint, pageInput } from './pagination.js';

/**
 * Scoped milestone planning domain (WP13 slice 2).
 *
 * A milestone is an optional project-scoped authored group with an optional
 * date-only target. One optional association links a task to at most one
 * milestone in its own scoped table, so the existing task table and every old
 * task wire shape stay byte-identical. Nothing here changes task lifecycle,
 * claims, dependencies, review or readiness.
 *
 * Every operation is project-scoped. Reads use the ordinary shared project
 * read check, so a named agent with an existing read grant may read. Writes
 * require a strong human session with ordinary project write, the canonical
 * project lock, a current proof and a writable project before any write or
 * replay. A task membership write reuses the shared task command fence and
 * advances the task ETag only on a genuine assignment change, following the
 * established `labels.set` precedent.
 */

const MILESTONE_COLUMNS = `id, workspace_id, project_id, name, description,
  target_date::text AS target_date, state, version, created_by_id,
  created_at, updated_at, archived_at, archived_by_id,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;

interface MilestoneRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  description: string;
  target_date: string | null;
  state: 'active' | 'archived';
  version: number;
  created_by_id: string;
  created_at: Date | string;
  updated_at: Date | string;
  archived_at: Date | string | null;
  archived_by_id: string | null;
  cursor_created_at: string;
}

interface ProgressRow {
  total: number;
  open: number;
  in_progress: number;
  done: number;
  cancelled: number;
}

const iso = (value: Date | string) => new Date(value).toISOString();

function emptyProgress(): MilestoneProgress {
  return {
    total: 0,
    open: 0,
    in_progress: 0,
    done: 0,
    cancelled: 0,
    complete: false,
  };
}

function milestoneSummary(row: MilestoneRow): MilestoneSummary {
  return {
    id: row.id,
    project_id: row.project_id,
    state: row.state,
    name: row.name,
    description: row.description,
    target_date: row.target_date,
    version: row.version,
    created_by_id: row.created_by_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    archived_at: row.archived_at === null ? null : iso(row.archived_at),
    archived_by_id: row.archived_by_id,
  };
}

/**
 * Derived, scoped progress. Trashed tasks are excluded; cancelled tasks are
 * counted separately and never in the denominator, so an all-cancelled group
 * is empty rather than complete. Parent rows are standalone assigned tasks.
 */
async function progressFor(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  milestoneId: string,
): Promise<MilestoneProgress> {
  const result = await client.query<ProgressRow>(
    `SELECT
      count(*) FILTER (WHERE t.lifecycle IN ('open','in_progress','done'))::integer AS total,
      count(*) FILTER (WHERE t.lifecycle = 'open')::integer AS open,
      count(*) FILTER (WHERE t.lifecycle = 'in_progress')::integer AS in_progress,
      count(*) FILTER (WHERE t.lifecycle = 'done')::integer AS done,
      count(*) FILTER (WHERE t.lifecycle = 'cancelled')::integer AS cancelled
    FROM public.task_milestone_links AS l
    JOIN public.tasks AS t
      ON t.workspace_id = l.workspace_id
      AND t.project_id = l.project_id
      AND t.id = l.task_id
    WHERE l.workspace_id = $1 AND l.project_id = $2 AND l.milestone_id = $3
      AND t.trashed_at IS NULL`,
    [actor.workspaceId, projectId, milestoneId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new DomainError('service_unavailable');
  const total = Number(row.total);
  const open = Number(row.open);
  const inProgress = Number(row.in_progress);
  const done = Number(row.done);
  const cancelled = Number(row.cancelled);
  return {
    total,
    open,
    in_progress: inProgress,
    done,
    cancelled,
    complete: total > 0 && done === total,
  };
}

function milestoneRecord(
  row: MilestoneRow,
  progress: MilestoneProgress,
): MilestoneRecord {
  return { ...milestoneSummary(row), progress };
}

async function milestoneRow(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  milestoneId: string,
  write = false,
): Promise<MilestoneRow> {
  const result = await client.query<MilestoneRow>(
    `SELECT ${MILESTONE_COLUMNS} FROM public.project_milestones
    WHERE workspace_id = $1 AND project_id = $2 AND id = $3${
      write ? ' FOR UPDATE' : ''
    }`,
    [actor.workspaceId, projectId, milestoneId],
  );
  if (result.rows[0] === undefined) throw new DomainError('not_found');
  return result.rows[0];
}

async function recordFor(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  row: MilestoneRow,
): Promise<MilestoneRecord> {
  return milestoneRecord(
    row,
    await progressFor(client, actor, projectId, row.id),
  );
}

function assertHuman(actor: Actor): void {
  if (actor.proof.kind !== 'session') throw new DomainError('forbidden');
}

export async function createMilestone(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: MilestoneCreateInput,
): Promise<WriteResult<MilestoneRecord>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(milestoneCreateInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'milestone.create',
      key,
      { project_id: projectId, ...input },
      201,
      milestoneRecordSchema,
      async () => {
        await currentProof(client, current);
        const inserted = await client.query<MilestoneRow>(
          `INSERT INTO public.project_milestones
            (workspace_id, project_id, name, description, target_date, version, created_by_id)
          VALUES ($1,$2,$3,$4,$5::date,1,$6)
          RETURNING ${MILESTONE_COLUMNS}`,
          [
            current.workspaceId,
            projectId,
            input.name,
            input.description,
            input.target_date,
            current.principalId,
          ],
        );
        const row = inserted.rows[0];
        if (row === undefined) throw new DomainError('service_unavailable');
        // A brand-new milestone has no links, so empty progress is exact.
        const saved = milestoneRecord(row, emptyProgress());
        await audit(client, current, 'milestone_created', saved.id, {
          project_id: projectId,
          version: saved.version,
        });
        return saved;
      },
    );
  });
}

export async function getMilestone(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedMilestoneId: string,
): Promise<MilestoneRecord> {
  const projectId = uuid(suppliedProjectId);
  const milestoneId = uuid(suppliedMilestoneId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const row = await milestoneRow(client, current, projectId, milestoneId);
    return recordFor(client, current, projectId, row);
  });
}

export async function listMilestones(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
): Promise<MilestoneListResponse> {
  const projectId = uuid(suppliedProjectId);
  const page = pageInput(milestoneListQuerySchema, supplied);
  const archived = page.archived ?? false;
  const bound = fingerprint(actor, projectId, 'milestone-list', { archived });
  const after = cursor(page.cursor, bound, 'time');
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const result = await client.query<MilestoneRow>(
      `SELECT ${MILESTONE_COLUMNS} FROM public.project_milestones
      WHERE workspace_id = $1 AND project_id = $2
        AND ($3::boolean OR state = 'active')
        AND ($4::timestamptz IS NULL OR (created_at, id) < ($4, $5::uuid))
      ORDER BY created_at DESC NULLS LAST, id DESC NULLS LAST
      LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        archived,
        after !== null && 'at' in after ? after.at : null,
        after !== null && 'id' in after ? after.id : null,
        page.limit + 1,
      ],
    );
    const rows = result.rows.slice(0, page.limit);
    const last = rows[rows.length - 1];
    const next =
      result.rows.length > page.limit && last !== undefined
        ? encode({ f: bound, at: last.cursor_created_at, id: last.id })
        : null;
    return milestoneListResponseSchema.parse({
      milestones: rows.map(milestoneSummary),
      returned: rows.length,
      next_cursor: next,
    });
  });
}

export async function updateMilestone(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedMilestoneId: string,
  supplied: MilestonePatchInput,
): Promise<MilestoneRecord> {
  const projectId = uuid(suppliedProjectId);
  const milestoneId = uuid(suppliedMilestoneId);
  const input = parsed(milestonePatchInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    await currentProof(client, current);
    const row = await milestoneRow(
      client,
      current,
      projectId,
      milestoneId,
      true,
    );
    if (row.version !== input.expected_version)
      throw new DomainError('conflict_stale_version');
    if (row.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    const name = input.name ?? row.name;
    const description = input.description ?? row.description;
    const targetDate =
      input.target_date !== undefined ? input.target_date : row.target_date;
    const updated = await client.query<MilestoneRow>(
      `UPDATE public.project_milestones
      SET name = $4, description = $5, target_date = $6::date,
        version = version + 1, updated_at = clock_timestamp()
      WHERE workspace_id = $1 AND project_id = $2 AND id = $3 AND version = $7
      RETURNING ${MILESTONE_COLUMNS}`,
      [
        current.workspaceId,
        projectId,
        milestoneId,
        name,
        description,
        targetDate,
        input.expected_version,
      ],
    );
    if (updated.rows[0] === undefined)
      throw new DomainError('conflict_stale_version');
    const saved = await recordFor(client, current, projectId, updated.rows[0]);
    await audit(client, current, 'milestone_metadata_updated', saved.id, {
      project_id: projectId,
      version: saved.version,
    });
    return saved;
  });
}

export async function setMilestoneArchived(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedMilestoneId: string,
  supplied: MilestoneArchiveInput,
): Promise<MilestoneRecord> {
  const projectId = uuid(suppliedProjectId);
  const milestoneId = uuid(suppliedMilestoneId);
  const input = parsed(milestoneArchiveInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    await currentProof(client, current);
    const row = await milestoneRow(
      client,
      current,
      projectId,
      milestoneId,
      true,
    );
    if (row.version !== input.expected_version)
      throw new DomainError('conflict_stale_version');
    const desired = input.archived ? 'archived' : 'active';
    // The existing archive rule is a no-op in the already-desired state.
    if (row.state === desired)
      return recordFor(client, current, projectId, row);
    if (row.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    const updated = await client.query<MilestoneRow>(
      `UPDATE public.project_milestones
      SET state = $4, archived_at = $5, archived_by_id = $6,
        version = version + 1, updated_at = clock_timestamp()
      WHERE workspace_id = $1 AND project_id = $2 AND id = $3 AND version = $7
      RETURNING ${MILESTONE_COLUMNS}`,
      [
        current.workspaceId,
        projectId,
        milestoneId,
        desired,
        input.archived ? new Date().toISOString() : null,
        input.archived ? current.principalId : null,
        input.expected_version,
      ],
    );
    if (updated.rows[0] === undefined)
      throw new DomainError('conflict_stale_version');
    const saved = await recordFor(client, current, projectId, updated.rows[0]);
    await audit(
      client,
      current,
      input.archived ? 'milestone_archived' : 'milestone_restored',
      saved.id,
      { project_id: projectId, version: saved.version },
    );
    return saved;
  });
}

/**
 * Read one task's optional milestone membership. The association is read
 * normally even when its milestone is archived: archived planning history
 * stays readable. A named read agent may use this like any shared read.
 */
export async function getTaskMilestone(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
): Promise<MilestoneMembership> {
  const taskId = uuid(suppliedTaskId);
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) => {
      const result = await client.query<{ milestone_id: string }>(
        `SELECT milestone_id FROM public.task_milestone_links
        WHERE workspace_id = $1 AND project_id = $2 AND task_id = $3`,
        [current.workspaceId, project.id, taskId],
      );
      return {
        task_id: taskId,
        project_id: project.id,
        milestone_id: result.rows[0]?.milestone_id ?? null,
        task_version: previous.version,
      };
    },
  );
}

/**
 * Explicit one-task membership write or clear (WP13 slice 2).
 *
 * `milestone_id: null` removes the association; a UUID assigns or moves it.
 * This is deliberately not a task PATCH field. It reuses the shared task
 * command fence: the canonical project lock, the ordinary human writer gate,
 * the existing task version and a scoped Idempotency-Key. The task ETag
 * advances only when the membership actually changes; a no-op assignment,
 * a replay and a clear of an already-unassigned task do not bump it. Task
 * status, blockers, claim generation, review and readiness are untouched.
 */
export async function setTaskMilestone(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: MilestoneMembershipInput,
): Promise<WriteResult<MilestoneMembership>> {
  const input = parsed(milestoneMembershipInputSchema, supplied);
  return taskCommand(
    pool,
    actor,
    suppliedTaskId,
    expectedVersion,
    suppliedKey,
    'milestone.set',
    input,
    'human',
    milestoneMembershipSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      versioned(previous, expectedVersion);
      await currentProof(client, current);
      // The runtime role holds SELECT/INSERT/DELETE on the immutable link
      // table and no UPDATE, so a row lock or upsert is not available (and
      // not needed): the canonical project/task fence serializes every link
      // mutation. Read the current membership normally, validate a new active
      // target, then replace the immutable row by deleting the old link and
      // inserting the new one in this same transaction.
      const existing = await client.query<{ milestone_id: string }>(
        `SELECT milestone_id FROM public.task_milestone_links
        WHERE workspace_id = $1 AND project_id = $2 AND task_id = $3`,
        [current.workspaceId, project.id, previous.id],
      );
      const currentMilestoneId = existing.rows[0]?.milestone_id ?? null;
      if (currentMilestoneId === input.milestone_id) {
        // Genuine no-op: no ETag advance, no audit, no side effect.
        return {
          task_id: previous.id,
          project_id: project.id,
          milestone_id: currentMilestoneId,
          task_version: previous.version,
        };
      }
      if (input.milestone_id !== null) {
        const target = await client.query<{ state: string }>(
          `SELECT state FROM public.project_milestones
          WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR SHARE`,
          [current.workspaceId, project.id, input.milestone_id],
        );
        const milestone = target.rows[0];
        if (milestone === undefined) throw new DomainError('not_found');
        // Archived groups refuse new additions; clearing one is still allowed.
        if (milestone.state === 'archived')
          throw new DomainError('invalid_transition');
      }
      await client.query(
        `DELETE FROM public.task_milestone_links
        WHERE workspace_id = $1 AND project_id = $2 AND task_id = $3`,
        [current.workspaceId, project.id, previous.id],
      );
      if (input.milestone_id !== null) {
        await client.query(
          `INSERT INTO public.task_milestone_links
            (workspace_id, project_id, task_id, milestone_id, created_by_id)
          VALUES ($1,$2,$3,$4,$5)`,
          [
            current.workspaceId,
            project.id,
            previous.id,
            input.milestone_id,
            current.principalId,
          ],
        );
      }
      const updated = await client.query<{ id: string }>(
        `UPDATE public.tasks SET version = version + 1, updated_at = clock_timestamp()
        WHERE workspace_id = $1 AND project_id = $2 AND id = $3 AND version = $4
        RETURNING id`,
        [current.workspaceId, project.id, previous.id, expectedVersion],
      );
      if (updated.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      await audit(
        client,
        current,
        input.milestone_id === null
          ? 'task_milestone_cleared'
          : 'task_milestone_assigned',
        previous.id,
        {
          project_id: project.id,
          task_id: previous.id,
          milestone_id: input.milestone_id,
          version: previous.version + 1,
        },
      );
      return {
        task_id: previous.id,
        project_id: project.id,
        milestone_id: input.milestone_id,
        task_version: previous.version + 1,
      };
    },
    undefined,
    (value) => value.task_id,
  );
}
