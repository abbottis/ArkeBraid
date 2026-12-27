import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  projectLabelCreateSchema,
  projectLabelListResponseSchema,
  projectLabelPatchSchema,
  projectLabelSchema,
  taskLabelsWriteSchema,
  taskSchema,
  type ProjectLabel,
  type ProjectLabelCreate,
  type ProjectLabelListResponse,
  type ProjectLabelPatch,
  type Task,
  type TaskLabelsWrite,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  MAX_VERSION,
  positiveVersion,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import {
  audit,
  idempotent,
  parsed,
  purgeExpired,
  taskRow,
  versioned,
  writable,
  type WriteResult,
} from './core.js';
import { liveTask, taskCommand } from './task-command.js';

const LABEL_COLUMNS = `id, workspace_id, project_id, name, color, description, version, created_at, updated_at`;

interface ProjectLabelRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  color: ProjectLabel['color'];
  description: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function projectLabel(row: ProjectLabelRow): ProjectLabel {
  return {
    ...row,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === '23505';

export async function validateProjectLabelIds(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  labelIds: readonly string[],
): Promise<string[]> {
  const normalized = labelIds.map((id) => uuid(id));
  if (normalized.length === 0) return [];
  const found = await client.query<{ id: string }>(
    `SELECT id FROM public.project_labels
    WHERE workspace_id=$1 AND project_id=$2 AND id = ANY($3::uuid[]) FOR SHARE`,
    [actor.workspaceId, projectId, normalized],
  );
  if (found.rows.length !== normalized.length)
    throw new DomainError('not_found');
  return normalized;
}

export async function replaceTaskLabelsIn(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
  labelIds: readonly string[],
): Promise<void> {
  await client.query(
    `DELETE FROM public.task_labels
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3`,
    [actor.workspaceId, projectId, taskId],
  );
  if (labelIds.length === 0) return;
  await client.query(
    `INSERT INTO public.task_labels (workspace_id, project_id, task_id, label_id)
    SELECT $1, $2, $3, id FROM unnest($4::uuid[]) AS id`,
    [actor.workspaceId, projectId, taskId, labelIds],
  );
}

export async function replaceIdeaLabelsIn(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  ideaId: string,
  labelIds: readonly string[],
): Promise<void> {
  await client.query(
    `DELETE FROM public.idea_labels
    WHERE workspace_id=$1 AND project_id=$2 AND idea_id=$3`,
    [actor.workspaceId, projectId, ideaId],
  );
  if (labelIds.length === 0) return;
  await client.query(
    `INSERT INTO public.idea_labels (workspace_id, project_id, idea_id, label_id)
    SELECT $1, $2, $3, id FROM unnest($4::uuid[]) AS id`,
    [actor.workspaceId, projectId, ideaId, labelIds],
  );
}

export async function listProjectLabels(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
): Promise<ProjectLabelListResponse> {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const result = await client.query<ProjectLabelRow>(
      `SELECT ${LABEL_COLUMNS} FROM public.project_labels
      WHERE workspace_id=$1 AND project_id=$2
      ORDER BY lower(name) ASC, id ASC`,
      [current.workspaceId, projectId],
    );
    return parsed(projectLabelListResponseSchema, {
      labels: result.rows.map(projectLabel),
      returned: result.rows.length,
    });
  });
}

/** Insert one project label inside the caller's locked project transaction. */
export async function createProjectLabelIn(
  client: PoolClient,
  current: Actor,
  projectId: string,
  supplied: ProjectLabelCreate,
): Promise<ProjectLabel> {
  const input = parsed(projectLabelCreateSchema, supplied);
  try {
    const inserted = await client.query<ProjectLabelRow>(
      `INSERT INTO public.project_labels (workspace_id, project_id, name, color, description)
      VALUES ($1,$2,$3,$4,$5) RETURNING ${LABEL_COLUMNS}`,
      [
        current.workspaceId,
        projectId,
        input.name,
        input.color,
        input.description,
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) throw new DomainError('service_unavailable');
    const saved = projectLabel(row);
    await audit(client, current, 'label_created', saved.id, {
      project_id: projectId,
      version: saved.version,
    });
    return saved;
  } catch (error) {
    if (isUniqueViolation(error))
      throw new DomainError('conflict_label_exists');
    throw error;
  }
}

export async function createProjectLabel(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: ProjectLabelCreate,
): Promise<WriteResult<ProjectLabel>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectLabelCreateSchema, supplied);
  await purgeExpired(pool);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      false,
      'project.label.create',
    );
    return idempotent(
      client,
      current,
      projectId,
      'label.create',
      key,
      { project_id: projectId, ...input },
      201,
      projectLabelSchema,
      async () => {
        writable(project);
        await currentProof(client, current);
        return createProjectLabelIn(client, current, projectId, input);
      },
    );
  });
}

export async function updateProjectLabel(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedLabelId: string,
  expectedVersion: number,
  supplied: ProjectLabelPatch,
): Promise<ProjectLabel> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const projectId = uuid(suppliedProjectId);
  const labelId = uuid(suppliedLabelId);
  const input = parsed(projectLabelPatchSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      false,
      'project.label.update',
    );
    writable(project);
    const found = await client.query<ProjectLabelRow>(
      `SELECT ${LABEL_COLUMNS} FROM public.project_labels
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3 FOR UPDATE`,
      [current.workspaceId, projectId, labelId],
    );
    const previous = found.rows[0];
    if (previous === undefined) throw new DomainError('not_found');
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (previous.version >= MAX_VERSION)
      throw new DomainError('service_unavailable');
    const name = input.name ?? previous.name;
    const color = input.color ?? previous.color;
    const description = input.description ?? previous.description;
    await currentProof(client, current);
    try {
      const updated = await client.query<ProjectLabelRow>(
        `UPDATE public.project_labels
        SET name=$4, color=$5, description=$6, version=version+1, updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$7
        RETURNING ${LABEL_COLUMNS}`,
        [
          current.workspaceId,
          projectId,
          labelId,
          name,
          color,
          description,
          expectedVersion,
        ],
      );
      const row = updated.rows[0];
      if (row === undefined) throw new DomainError('conflict_stale_version');
      const saved = projectLabel(row);
      await audit(client, current, 'label_updated', saved.id, {
        project_id: projectId,
        previous_version: previous.version,
        version: saved.version,
      });
      return saved;
    } catch (error) {
      if (isUniqueViolation(error))
        throw new DomainError('conflict_label_exists');
      throw error;
    }
  });
}

export async function deleteProjectLabel(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedLabelId: string,
  expectedVersion: number,
  suppliedKey: string,
): Promise<WriteResult<ProjectLabel>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const projectId = uuid(suppliedProjectId);
  const labelId = uuid(suppliedLabelId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      false,
      'project.label.delete',
    );
    return idempotent(
      client,
      current,
      projectId,
      'label.delete',
      key,
      {
        project_id: projectId,
        label_id: labelId,
        expected_version: expectedVersion,
      },
      200,
      projectLabelSchema,
      async () => {
        writable(project);
        const found = await client.query<ProjectLabelRow>(
          `SELECT ${LABEL_COLUMNS} FROM public.project_labels
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 FOR UPDATE`,
          [current.workspaceId, projectId, labelId],
        );
        const previous = found.rows[0];
        if (previous === undefined) throw new DomainError('not_found');
        if (previous.version !== expectedVersion)
          throw new DomainError('conflict_stale_version');
        await currentProof(client, current);
        await client.query(
          `DELETE FROM public.task_labels
          WHERE workspace_id=$1 AND project_id=$2 AND label_id=$3`,
          [current.workspaceId, projectId, labelId],
        );
        await client.query(
          `DELETE FROM public.idea_labels
          WHERE workspace_id=$1 AND project_id=$2 AND label_id=$3`,
          [current.workspaceId, projectId, labelId],
        );
        const deleted = await client.query(
          `DELETE FROM public.project_labels
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4`,
          [current.workspaceId, projectId, labelId, expectedVersion],
        );
        if (deleted.rowCount !== 1)
          throw new DomainError('conflict_stale_version');
        const value = projectLabel(previous);
        await audit(client, current, 'label_deleted', previous.id, {
          project_id: projectId,
          previous_version: previous.version,
        });
        return value;
      },
    );
  });
}

export async function setTaskLabels(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskLabelsWrite,
): Promise<WriteResult<Task>> {
  const input = parsed(taskLabelsWriteSchema, supplied);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'labels.set',
    input,
    'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      versioned(previous, expectedVersion);
      const validIds = await validateProjectLabelIds(
        client,
        current,
        project.id,
        input.label_ids,
      );
      await currentProof(client, current);
      await replaceTaskLabelsIn(
        client,
        current,
        project.id,
        previous.id,
        validIds,
      );
      const updated = await client.query<{ id: string }>(
        `UPDATE public.tasks SET version=version+1, updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4
        RETURNING id`,
        [current.workspaceId, project.id, previous.id, expectedVersion],
      );
      if (updated.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      await audit(client, current, 'task_labels_updated', previous.id, {
        project_id: project.id,
        previous_version: previous.version,
        version: previous.version + 1,
        label_count: validIds.length,
      });
      return taskRow(client, current, previous.id, project.id);
    },
  );
}
