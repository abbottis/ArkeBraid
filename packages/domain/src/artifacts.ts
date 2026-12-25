import {
  artifactReferenceCreateSchema,
  artifactReferenceListQuerySchema,
  artifactReferenceListResponseSchema,
  artifactReferenceSchema,
  idempotencyKeySchema,
  isArtifactReferenceGitHubKind,
  isArtifactReferenceHttpsKind,
  normalizeGitHubArtifactLinkInput,
  normalizeHttpsArtifactUrl,
  projectArtifactReferenceListQuerySchema,
  type ArtifactReference,
  type ArtifactReferenceCreate,
  type ArtifactReferenceListResponse,
  type ArtifactReferenceListQuery,
  type ProjectArtifactReferenceListQuery,
} from '@arkebraid/contracts';
import {
  DomainError,
  actorInput,
  asActor,
  authorizedProject,
  currentProof,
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
import { cursor, encode, fingerprint } from './pagination.js';
import { liveTask } from './task-command.js';

const ARTIFACT_COLUMNS = `id, workspace_id, project_id, task_id, progress_id, provider, kind, repo_owner, repo_name, external_ref, url, title, label, source, revision, commit, version, cached_state, cached_synced_at, created_by_id, created_at`;

type ArtifactRow = Omit<
  ArtifactReference,
  'cached_synced_at' | 'created_at'
> & {
  cached_synced_at: Date | string | null;
  created_at: Date | string;
  cursor_at?: string;
};

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === '23505';

function reference(row: ArtifactRow): ArtifactReference {
  const { cursor_at: _cursorAt, ...stored } = row;
  void _cursorAt;
  return artifactReferenceSchema.parse({
    ...stored,
    cached_synced_at:
      stored.cached_synced_at === null
        ? null
        : new Date(stored.cached_synced_at).toISOString(),
    created_at: new Date(stored.created_at).toISOString(),
  });
}

/**
 * Canonical row identity. Rows are deduplicated by this fingerprint before the
 * keyset LIMIT is applied, so a duplicate identity can never consume a page.
 */
const REFERENCE_FINGERPRINT = `md5(l.provider || E'\\x1f' || l.kind || E'\\x1f' || l.task_id::text || E'\\x1f' || coalesce(l.repo_owner,'') || E'\\x1f' || coalesce(l.repo_name,'') || E'\\x1f' || coalesce(l.external_ref,'') || E'\\x1f' || l.url)`;

interface ListOptions {
  limit: number;
  cursorValue: { at: string; id: string } | null;
  kind?: string | undefined;
  q?: string | undefined;
}

async function listReferences(
  client: import('pg').PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string | undefined,
  bound: string,
  options: ListOptions,
): Promise<ArtifactReferenceListResponse> {
  const parameters: unknown[] = [workspaceId, projectId];
  const predicates: string[] = [];
  if (taskId !== undefined) {
    parameters.push(taskId);
    predicates.push(`l.task_id=$${parameters.length}`);
  }
  if (options.kind !== undefined) {
    parameters.push(options.kind);
    predicates.push(`l.kind=$${parameters.length}`);
  }
  if (options.q !== undefined) {
    parameters.push(options.q.toLowerCase());
    const index = parameters.length;
    predicates.push(
      `(strpos(lower(l.title),$${index})>0 OR strpos(lower(l.label),$${index})>0 OR strpos(lower(l.source),$${index})>0 OR strpos(lower(l.url),$${index})>0)`,
    );
  }
  if (options.cursorValue !== null) {
    parameters.push(options.cursorValue.at, options.cursorValue.id);
    predicates.push(
      `(created_at,id) < ($${parameters.length - 1},$${parameters.length}::uuid)`,
    );
  }
  parameters.push(options.limit + 1);
  const limitParameter = parameters.length;
  const where =
    predicates.length === 0 ? '' : ` AND ${predicates.join(' AND ')}`;
  const result = await client.query<ArtifactRow>(
    `WITH scoped AS (
      SELECT DISTINCT ON (${REFERENCE_FINGERPRINT}) ${ARTIFACT_COLUMNS}
      FROM public.task_external_links AS l
      WHERE l.workspace_id=$1 AND l.project_id=$2${where}
      ORDER BY ${REFERENCE_FINGERPRINT}, l.created_at DESC, l.id DESC
    )
    SELECT ${ARTIFACT_COLUMNS},
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM scoped
    ORDER BY created_at DESC, id DESC
    LIMIT $${limitParameter}`,
    parameters,
  );
  const rows = result.rows.slice(0, options.limit);
  const overflow = result.rows[options.limit];
  const last = rows[rows.length - 1];
  // The cursor must point at the last row actually returned, not at the
  // lookahead row that only proves another page exists.
  const nextCursor =
    overflow === undefined || last === undefined
      ? null
      : encode({
          f: bound,
          at: last.cursor_at,
          id: last.id,
        });
  return artifactReferenceListResponseSchema.parse({
    references: rows.map(reference),
    returned: rows.length,
    next_cursor: nextCursor,
  });
}

export async function listTaskArtifactReferences(
  pool: Pool,
  actor: Actor,
  taskId: string,
  query: ArtifactReferenceListQuery = { limit: 10 },
): Promise<ArtifactReferenceListResponse> {
  const parsedQuery = parsed<ArtifactReferenceListQuery>(
    artifactReferenceListQuerySchema,
    query,
  );
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) => {
      const bound = fingerprint(current, project.id, 'task_references', [
        previous.id,
      ]);
      const selected = cursor(parsedQuery.cursor, bound, 'time') as {
        at: string;
        id: string;
      } | null;
      return listReferences(
        client,
        current.workspaceId,
        project.id,
        previous.id,
        bound,
        {
          limit: parsedQuery.limit,
          cursorValue: selected,
        },
      );
    },
  );
}

export async function listProjectArtifactReferences(
  pool: Pool,
  actor: Actor,
  projectId: string,
  query: ProjectArtifactReferenceListQuery,
): Promise<ArtifactReferenceListResponse> {
  const parsedQuery = parsed<ProjectArtifactReferenceListQuery>(
    projectArtifactReferenceListQuerySchema,
    query,
  );
  return asProjectScoped(pool, actor, projectId, async (client, current) => {
    const bound = fingerprint(current, projectId, 'project_references', [
      parsedQuery.kind ?? null,
      parsedQuery.q ?? null,
    ]);
    const selected = cursor(parsedQuery.cursor, bound, 'time') as {
      at: string;
      id: string;
    } | null;
    return listReferences(
      client,
      current.workspaceId,
      projectId,
      undefined,
      bound,
      {
        limit: parsedQuery.limit,
        cursorValue: selected,
        kind: parsedQuery.kind,
        q: parsedQuery.q,
      },
    );
  });
}

/**
 * Read-only context projection. Uses the same identity fingerprint and
 * keyset contract as the project reference listing, so a context cursor can
 * continue at `/projects/:id/references` with the default selector.
 */
export async function listProjectArtifactReferencesForContext(
  client: import('pg').PoolClient,
  actor: Actor,
  projectId: string,
  query: { limit: number; cursor?: string | undefined },
): Promise<ArtifactReferenceListResponse> {
  const bound = fingerprint(actor, projectId, 'project_references', [
    null,
    null,
  ]);
  const selected = cursor(query.cursor, bound, 'time') as {
    at: string;
    id: string;
  } | null;
  return listReferences(
    client,
    actor.workspaceId,
    projectId,
    undefined,
    bound,
    { limit: query.limit, cursorValue: selected },
  );
}

export async function summarizeProjectArtifactReferences(
  pool: Pool,
  actor: Actor,
  projectId: string,
): Promise<{
  summary: {
    total: number;
    by_kind: Record<string, number>;
    by_provider: Record<string, number>;
  };
}> {
  return asProjectScoped(pool, actor, projectId, async (client, current) => {
    const result = await client.query<{
      kind: string;
      provider: string;
      count: number;
    }>(
      `SELECT kind, provider, count(*)::integer AS count
      FROM public.task_external_links
      WHERE workspace_id=$1 AND project_id=$2
      GROUP BY kind, provider`,
      [current.workspaceId, projectId],
    );
    const byKind: Record<string, number> = {};
    const byProvider: Record<string, number> = {};
    let total = 0;
    for (const row of result.rows) {
      total += row.count;
      byKind[row.kind] = (byKind[row.kind] ?? 0) + row.count;
      byProvider[row.provider] = (byProvider[row.provider] ?? 0) + row.count;
    }
    return { summary: { total, by_kind: byKind, by_provider: byProvider } };
  });
}

export async function addTaskArtifactReference(
  pool: Pool,
  actor: Actor,
  taskId: string,
  expectedVersion: number,
  suppliedKey: string,
  suppliedInput: ArtifactReferenceCreate,
): Promise<WriteResult<ArtifactReference>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed<ArtifactReferenceCreate>(
    artifactReferenceCreateSchema,
    suppliedInput,
  );
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'reference.add',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.reference_add',
        key,
        {
          task_id: previous.id,
          expected_version: expectedVersion,
          ...input,
        },
        201,
        artifactReferenceSchema,
        async () => {
          liveTask(project, previous);
          versioned(previous, expectedVersion);
          let normalized: {
            provider: 'github' | 'https';
            kind: ArtifactReference['kind'];
            repo_owner: string | null;
            repo_name: string | null;
            external_ref: string | null;
            url: string;
          };
          if (isArtifactReferenceGitHubKind(input.kind)) {
            const candidate = normalizeGitHubArtifactLinkInput(
              input.ref ?? input.url ?? '',
              project.repo_url,
            );
            if (candidate === null || candidate.kind !== input.kind)
              throw new DomainError('validation_failed');
            normalized = {
              provider: 'github',
              kind: candidate.kind,
              repo_owner: candidate.repo_owner,
              repo_name: candidate.repo_name,
              external_ref: candidate.external_ref,
              url: candidate.url,
            };
          } else if (isArtifactReferenceHttpsKind(input.kind)) {
            const url = normalizeHttpsArtifactUrl(input.url ?? '');
            if (url === null) throw new DomainError('validation_failed');
            normalized = {
              provider: 'https',
              kind: input.kind,
              repo_owner: null,
              repo_name: null,
              external_ref: null,
              url,
            };
          } else {
            throw new DomainError('validation_failed');
          }
          if (input.progress_id !== null) {
            const progress = await client.query<{ id: string }>(
              `SELECT id FROM public.task_progress
              WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4`,
              [current.workspaceId, project.id, previous.id, input.progress_id],
            );
            if (progress.rows[0] === undefined)
              throw new DomainError('not_found');
          }
          await currentProof(client, current);
          let inserted;
          try {
            inserted = await client.query<ArtifactRow>(
              `INSERT INTO public.task_external_links
              (workspace_id,project_id,task_id,progress_id,provider,kind,repo_owner,repo_name,external_ref,url,title,label,source,revision,commit,version,created_by_id)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
              RETURNING ${ARTIFACT_COLUMNS}`,
              [
                current.workspaceId,
                project.id,
                previous.id,
                input.progress_id,
                normalized.provider,
                normalized.kind,
                normalized.repo_owner,
                normalized.repo_name,
                normalized.external_ref,
                normalized.url,
                input.title,
                input.label,
                input.source,
                input.revision,
                input.commit,
                input.version,
                current.principalId,
              ],
            );
          } catch (error) {
            if (isUniqueViolation(error))
              throw new DomainError('conflict_link_exists');
            throw error;
          }
          const saved = inserted.rows[0];
          if (saved === undefined) throw new DomainError('service_unavailable');
          const updated = await client.query(
            `UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
            WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4`,
            [current.workspaceId, project.id, previous.id, expectedVersion],
          );
          if (updated.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          await audit(client, current, 'task_reference_added', previous.id, {
            project_id: project.id,
            reference_id: saved.id,
            kind: saved.kind,
            provider: saved.provider,
            previous_version: previous.version,
            version: previous.version + 1,
          });
          return reference(saved);
        },
      ),
  );
}

export async function removeTaskArtifactReference(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedReferenceId: string,
  expectedVersion: number,
  suppliedKey: string,
): Promise<WriteResult<ArtifactReference>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const referenceId = uuid(suppliedReferenceId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'reference.remove',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.reference_remove',
        key,
        {
          task_id: previous.id,
          reference_id: referenceId,
          expected_version: expectedVersion,
        },
        200,
        artifactReferenceSchema,
        async () => {
          liveTask(project, previous);
          versioned(previous, expectedVersion);
          const removed = await client.query<ArtifactRow>(
            `DELETE FROM public.task_external_links
            WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4
            RETURNING ${ARTIFACT_COLUMNS}`,
            [current.workspaceId, project.id, previous.id, referenceId],
          );
          const row = removed.rows[0];
          if (row === undefined) throw new DomainError('not_found');
          const updated = await client.query(
            `UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
            WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4`,
            [current.workspaceId, project.id, previous.id, expectedVersion],
          );
          if (updated.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          await audit(client, current, 'task_reference_removed', previous.id, {
            project_id: project.id,
            reference_id: row.id,
            kind: row.kind,
            provider: row.provider,
            previous_version: previous.version,
            version: previous.version + 1,
          });
          return reference(row);
        },
      ),
  );
}

async function asProjectScoped<T>(
  pool: Pool,
  supplied: Actor,
  projectId: string,
  operation: (client: import('pg').PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  const actor = actorInput(supplied);
  const id = uuid(projectId);
  return asActor(pool, actor, id, async (client, current, owner) => {
    await authorizedProject(client, current, owner, id, 'read');
    return operation(client, current);
  });
}
