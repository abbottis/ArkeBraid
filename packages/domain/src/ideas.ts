import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  ideaConvertSchema,
  ideaCreateSchema,
  ideaListQuerySchema,
  ideaListResponseSchema,
  ideaPatchSchema,
  ideaSchema,
  idempotencyKeySchema,
  taskCreateSchema,
  taskSchema,
  type AgentAction,
  type Idea,
  type IdeaConvert,
  type IdeaCreate,
  type IdeaListQuery,
  type IdeaListResponse,
  type IdeaPatch,
  type Task,
} from '@arkebraid/contracts';
import {
  DomainError,
  MAX_VERSION,
  actorInput,
  asActor,
  authorizedProject,
  currentProof,
  positiveVersion,
  record,
  transaction,
  uuid,
  type AccessLevel,
  type Actor,
  type Pool,
  type ProjectRow,
} from './context.js';
import {
  audit,
  idempotent,
  insertTask,
  parsed,
  purgeExpired,
  writable,
  type WriteResult,
} from './core.js';
import { replaceIdeaLabelsIn, validateProjectLabelIds } from './labels.js';
import { enqueueWebhookEvent } from './webhook-writer.js';

const IDEA_COLUMNS =
  "i.*,t.id AS converted_task_id,COALESCE(il.labels,'[]'::jsonb) AS labels";
const IDEA_FROM = `public.ideas i LEFT JOIN public.tasks t
  ON t.workspace_id=i.workspace_id AND t.project_id=i.project_id AND t.origin_idea_id=i.id
  LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id',pl.id,'name',pl.name,'color',pl.color) ORDER BY lower(pl.name),pl.id) AS labels FROM public.idea_labels il2 JOIN public.project_labels pl ON pl.workspace_id=il2.workspace_id AND pl.project_id=il2.project_id AND pl.id=il2.label_id WHERE il2.workspace_id=i.workspace_id AND il2.project_id=i.project_id AND il2.idea_id=i.id) AS il ON TRUE`;
type IdeaRow = Omit<
  Idea,
  'labels' | 'created_at' | 'updated_at' | 'converted_at' | 'trashed_at'
> & {
  created_at: Date;
  updated_at: Date;
  converted_at: Date | null;
  trashed_at: Date | null;
  labels?: unknown;
};

function idea(row: IdeaRow): Idea {
  return ideaSchema.parse({
    ...row,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    converted_at: row.converted_at?.toISOString() ?? null,
    trashed_at: row.trashed_at?.toISOString() ?? null,
    labels: row.labels ?? [],
  });
}

async function ideaRow(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  id: string,
  write = false,
): Promise<Idea> {
  const { rows } = await client.query<IdeaRow>(
    `SELECT ${IDEA_COLUMNS} FROM ${IDEA_FROM}
    WHERE i.workspace_id=$1 AND i.project_id=$2 AND i.id=$3 ${write ? 'FOR UPDATE OF i' : ''}`,
    [actor.workspaceId, projectId, id],
  );
  if (!rows[0]) throw new DomainError('not_found');
  return idea(rows[0]);
}

/** The lookup only selects a project. Authority and state are read under its lock. */
async function asIdea<T>(
  pool: Pool,
  suppliedActor: Actor,
  suppliedId: string,
  level: AccessLevel,
  action: AgentAction,
  operation: (
    client: PoolClient,
    actor: Actor,
    project: ProjectRow,
    previous: Idea,
  ) => Promise<T>,
): Promise<T> {
  const actor = actorInput(suppliedActor);
  const id = uuid(suppliedId);
  const { rows } = await transaction(pool, (client) =>
    client.query<{ project_id: string }>(
      'SELECT project_id FROM public.ideas WHERE workspace_id=$1 AND id=$2',
      [actor.workspaceId, id],
    ),
  );
  const projectId = rows[0]?.project_id;
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (!projectId) throw new DomainError('not_found');
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      level,
      false,
      action,
    );
    const previous = await ideaRow(
      client,
      current,
      project.id,
      id,
      level === 'write',
    );
    return operation(client, current, project, previous);
  });
}

function editable(project: ProjectRow, previous: Idea, version: number): void {
  writable(project);
  if (previous.trashed_at !== null) throw new DomainError('idea_trashed');
  assertUnconverted(previous);
  checkIdeaVersion(previous, version);
}

function assertUnconverted(previous: Idea): void {
  if (previous.converted_at !== null || previous.converted_task_id !== null)
    throw new DomainError('conflict_idea_converted');
}

function checkIdeaVersion(previous: Idea, version: number): void {
  if (previous.version !== version)
    throw new DomainError('conflict_stale_version');
  if (previous.version === MAX_VERSION)
    throw new DomainError('service_unavailable');
}

function cursorId(value: string | undefined, scope: string): string | null {
  if (value === undefined) return null;
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(decoded) || decoded.length !== 2 || decoded[0] !== scope)
      throw new DomainError('validation_failed');
    return uuid(decoded[1]);
  } catch {
    throw new DomainError('validation_failed');
  }
}

export async function listIdeas(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: IdeaListQuery,
): Promise<IdeaListResponse> {
  const projectId = uuid(suppliedProjectId);
  if (!record(supplied) || !Number.isInteger(supplied.limit))
    throw new DomainError('validation_failed');
  const { state, limit, cursor, label_id } = parsed(ideaListQuerySchema, {
    ...supplied,
    limit: String(supplied.limit),
  });
  const labelId = label_id ? uuid(label_id) : null;
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const scope = createHash('sha256')
      .update(
        JSON.stringify([
          current.workspaceId,
          current.principalId,
          projectId,
          state,
          ...(labelId === null ? [] : [labelId]),
        ]),
      )
      .digest('base64url');
    const { rows } = await client.query<IdeaRow>(
      `SELECT ${IDEA_COLUMNS} FROM ${IDEA_FROM}
      WHERE i.workspace_id=$1 AND i.project_id=$2
        AND CASE $3::text
          WHEN 'open' THEN i.trashed_at IS NULL AND i.converted_at IS NULL
          WHEN 'converted' THEN i.converted_at IS NOT NULL
          ELSE i.trashed_at IS NOT NULL
        END
        AND ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM public.idea_labels ilf WHERE ilf.workspace_id=i.workspace_id AND ilf.project_id=i.project_id AND ilf.idea_id=i.id AND ilf.label_id=$6::uuid))
        AND ($4::uuid IS NULL OR i.id>$4)
      ORDER BY i.id LIMIT $5`,
      [
        current.workspaceId,
        projectId,
        state,
        cursorId(cursor, scope),
        limit + 1,
        labelId,
      ],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return ideaListResponseSchema.parse({
      ideas: page.map(idea),
      returned: page.length,
      next_cursor:
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([scope, last.id])).toString('base64url')
          : null,
    });
  });
}

export async function getIdea(
  pool: Pool,
  actor: Actor,
  id: string,
  level: AccessLevel = 'read',
): Promise<Idea> {
  if (level !== 'read' && level !== 'write')
    throw new DomainError('validation_failed');
  return asIdea(
    pool,
    actor,
    id,
    level,
    'read',
    async (_client, _actor, _project, previous) => previous,
  );
}

export async function createIdea(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: IdeaCreate,
): Promise<WriteResult<Idea>> {
  const id = uuid(suppliedProjectId);
  const input = parsed(ideaCreateSchema, supplied);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asActor(pool, actor, id, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      id,
      'write',
      false,
      'idea.create',
    );
    return idempotent(
      client,
      current,
      id,
      'idea.create',
      key,
      { project_id: id, ...input },
      201,
      ideaSchema,
      async () => {
        writable(project);
        const validLabelIds =
          input.label_ids.length > 0
            ? await validateProjectLabelIds(
                client,
                current,
                id,
                input.label_ids,
              )
            : [];
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.ideas (workspace_id,project_id,title,description,created_by_id)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,
          [
            current.workspaceId,
            id,
            input.title,
            input.description,
            current.principalId,
          ],
        );
        const created = rows[0]?.id;
        if (!created) throw new DomainError('service_unavailable');
        if (validLabelIds.length > 0)
          await replaceIdeaLabelsIn(
            client,
            current,
            id,
            created,
            validLabelIds,
          );
        await audit(client, current, 'idea_created', created, {
          project_id: id,
          version: 1,
        });
        return ideaRow(client, current, id, created);
      },
    );
  });
}

export async function updateIdea(
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  supplied: IdeaPatch,
): Promise<Idea> {
  if (!positiveVersion(version)) throw new DomainError('validation_failed');
  const input = parsed(ideaPatchSchema, supplied);
  return asIdea(
    pool,
    actor,
    id,
    'write',
    'idea.update',
    async (client, current, project, previous) => {
      editable(project, previous, version);
      const validLabelIds =
        input.label_ids !== undefined
          ? await validateProjectLabelIds(
              client,
              current,
              project.id,
              input.label_ids,
            )
          : undefined;
      await currentProof(client, current);
      const result = await client.query(
        `UPDATE public.ideas SET title=COALESCE($5,title),description=COALESCE($6,description),
      version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4`,
        [
          current.workspaceId,
          project.id,
          previous.id,
          version,
          input.title ?? null,
          input.description ?? null,
        ],
      );
      if (result.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      if (validLabelIds !== undefined)
        await replaceIdeaLabelsIn(
          client,
          current,
          project.id,
          previous.id,
          validLabelIds,
        );
      const changedFields: string[] = (['description', 'title'] as const)
        .filter(
          (field) =>
            input[field] !== undefined && input[field] !== previous[field],
        )
        .slice();
      if (input.label_ids !== undefined) changedFields.push('label_ids');
      await audit(client, current, 'idea_updated', previous.id, {
        project_id: project.id,
        previous_version: version,
        version: version + 1,
        changed_fields: changedFields,
      });
      return ideaRow(client, current, project.id, previous.id);
    },
  );
}

async function setIdeaTrashState(
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  suppliedKey: string,
  restore: boolean,
): Promise<WriteResult<Idea>> {
  if (!positiveVersion(version)) throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asIdea(
    pool,
    actor,
    id,
    'write',
    restore ? 'idea.restore' : 'idea.trash',
    (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        restore ? 'idea.restore' : 'idea.trash',
        key,
        {
          idea_id: previous.id,
          project_id: project.id,
          expected_version: version,
        },
        200,
        ideaSchema,
        async () => {
          if (restore) {
            writable(project);
            checkIdeaVersion(previous, version);
            assertUnconverted(previous);
            if (previous.trashed_at === null)
              throw new DomainError('invalid_transition');
          } else editable(project, previous, version);
          const result = await client.query(
            `UPDATE public.ideas SET
          trashed_at=CASE WHEN $5::uuid IS NULL THEN NULL ELSE clock_timestamp() END,
          trashed_by_id=$5,
          version=version+1,updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              version,
              restore ? null : current.principalId,
            ],
          );
          if (result.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          await audit(
            client,
            current,
            restore ? 'idea_restored' : 'idea_trashed',
            previous.id,
            {
              project_id: project.id,
              previous_version: version,
              version: version + 1,
            },
          );
          return ideaRow(client, current, project.id, previous.id);
        },
      ),
  );
}

export const trashIdea = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => setIdeaTrashState(pool, actor, id, version, key, false);

export const restoreIdea = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => setIdeaTrashState(pool, actor, id, version, key, true);

export async function convertIdea(
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  suppliedKey: string,
  supplied: IdeaConvert,
): Promise<WriteResult<Task>> {
  if (!positiveVersion(version)) throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(ideaConvertSchema, supplied);
  await purgeExpired(pool);
  return asIdea(
    pool,
    actor,
    id,
    'write',
    'idea.convert',
    (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'idea.convert',
        key,
        {
          idea_id: previous.id,
          project_id: project.id,
          expected_version: version,
          input,
        },
        201,
        taskSchema,
        async () => {
          editable(project, previous, version);
          const task = await insertTask(
            client,
            current,
            project,
            taskCreateSchema.parse({
              project_id: project.id,
              title: previous.title,
              description: previous.description,
              ...input,
              label_ids: previous.labels.map((item) => item.id),
            }),
            previous.id,
          );
          await enqueueWebhookEvent(client, {
            workspaceId: current.workspaceId,
            projectId: project.id,
            eventType: 'idea.converted',
            data: {
              idea_id: previous.id,
              task_id: task.id,
              task_number: task.number,
            },
          });
          const converted = await client.query(
            `UPDATE public.ideas SET converted_at=clock_timestamp(),converted_by_id=$5,
          version=version+1,updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4 AND converted_at IS NULL`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              version,
              current.principalId,
            ],
          );
          if (converted.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          await audit(client, current, 'idea_converted', previous.id, {
            project_id: project.id,
            task_id: task.id,
            idea_author_id: previous.created_by_id,
            previous_version: version,
            version: version + 1,
          });
          return task;
        },
      ),
  );
}
