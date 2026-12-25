import {
  idempotencyKeySchema,
  normalizeGitHubLinkInput,
  taskExternalLinkCreateSchema,
  taskExternalLinkListResponseSchema,
  taskExternalLinkSchema,
  type TaskExternalLink,
  type TaskExternalLinkCreate,
  type TaskExternalLinkListResponse,
  type TaskExternalLinkState,
} from '@arkebraid/contracts';
import {
  DomainError,
  currentProof,
  positiveVersion,
  record,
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
  writable,
  type WriteResult,
} from './core.js';
import { liveTask } from './task-command.js';

const LINK_COLUMNS = `id, workspace_id, project_id, task_id, progress_id, provider, kind, repo_owner, repo_name, external_ref, url, title, cached_state, cached_synced_at, created_by_id, created_at`;

type LinkRow = Omit<TaskExternalLink, 'cached_synced_at' | 'created_at'> & {
  cached_synced_at: Date | string | null;
  created_at: Date | string;
};

function link(row: LinkRow): TaskExternalLink {
  return taskExternalLinkSchema.parse({
    ...row,
    cached_synced_at:
      row.cached_synced_at === null
        ? null
        : new Date(row.cached_synced_at).toISOString(),
    created_at: new Date(row.created_at).toISOString(),
  });
}

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === '23505';

export async function listTaskLinks(
  pool: Pool,
  actor: Actor,
  taskId: string,
): Promise<TaskExternalLinkListResponse> {
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) => {
      const result = await client.query<LinkRow>(
        `SELECT ${LINK_COLUMNS} FROM public.task_external_links
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
      AND kind IN ('pull_request','commit')
      ORDER BY created_at DESC, id DESC`,
        [current.workspaceId, project.id, previous.id],
      );
      return taskExternalLinkListResponseSchema.parse({
        links: result.rows.map(link),
        returned: result.rows.length,
      });
    },
  );
}

export async function addTaskLink(
  pool: Pool,
  actor: Actor,
  taskId: string,
  expectedVersion: number,
  suppliedKey: string,
  suppliedInput: TaskExternalLinkCreate,
): Promise<WriteResult<TaskExternalLink>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(taskExternalLinkCreateSchema, suppliedInput);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'link.create',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.link_add',
        key,
        {
          task_id: previous.id,
          expected_version: expectedVersion,
          ...input,
        },
        201,
        taskExternalLinkSchema,
        async () => {
          liveTask(project, previous);
          versioned(previous, expectedVersion);
          const normalized = normalizeGitHubLinkInput(
            input.ref,
            project.repo_url,
          );
          if (normalized === null) throw new DomainError('validation_failed');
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
            inserted = await client.query<LinkRow>(
              `INSERT INTO public.task_external_links
              (workspace_id,project_id,task_id,progress_id,kind,repo_owner,repo_name,external_ref,url,title,created_by_id)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
              RETURNING ${LINK_COLUMNS}`,
              [
                current.workspaceId,
                project.id,
                previous.id,
                input.progress_id,
                normalized.kind,
                normalized.repo_owner,
                normalized.repo_name,
                normalized.external_ref,
                normalized.url,
                input.title,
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
          await audit(client, current, 'task_link_added', previous.id, {
            project_id: project.id,
            link_id: saved.id,
            kind: saved.kind,
            previous_version: previous.version,
            version: previous.version + 1,
          });
          return link(saved);
        },
      ),
  );
}

export async function removeTaskLink(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedLinkId: string,
  expectedVersion: number,
  suppliedKey: string,
): Promise<WriteResult<TaskExternalLink>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const linkId = uuid(suppliedLinkId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'link.delete',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.link_remove',
        key,
        {
          task_id: previous.id,
          link_id: linkId,
          expected_version: expectedVersion,
        },
        200,
        taskExternalLinkSchema,
        async () => {
          liveTask(project, previous);
          versioned(previous, expectedVersion);
          const removed = await client.query<LinkRow>(
            `DELETE FROM public.task_external_links
            WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4
            AND kind IN ('pull_request','commit')
            RETURNING ${LINK_COLUMNS}`,
            [current.workspaceId, project.id, previous.id, linkId],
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
          await audit(client, current, 'task_link_removed', previous.id, {
            project_id: project.id,
            link_id: row.id,
            previous_version: previous.version,
            version: previous.version + 1,
          });
          return link(row);
        },
      ),
  );
}

export interface GitHubStatus {
  state: TaskExternalLinkState | null;
  title: string;
  /**
   * The full revision the provider returned for this exact source, or null when
   * the response did not confirm the canonical source. It is never copied from
   * authored reference metadata, so an unavailable provenance stays unknown
   * rather than being relabelled as provider-confirmed.
   */
  commit: string | null;
}

const fullCommit = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9a-f]{40}$/iu.test(value)
    ? value.toLowerCase()
    : null;

/**
 * The provider confirms the source only when the response echoes the requested
 * pull request number. The returned head revision is then attributable to that
 * exact pull request.
 */
function pullRequestCommit(body: unknown, target: GitHubStatusTarget) {
  if (!record(body) || !record(body.head)) return null;
  const sha = fullCommit(body.head.sha);
  if (sha === null) return null;
  if (target.external_ref === null) return null;
  if (!/^[1-9][0-9]{0,63}$/u.test(target.external_ref)) return null;
  if (body.number !== Number(target.external_ref)) return null;
  return sha;
}

/**
 * A commit response is attributable only when the requested ref is itself a
 * full commit identifier and the provider resolved it to that same commit.
 */
function commitRevision(body: unknown, target: GitHubStatusTarget) {
  if (!record(body)) return null;
  const sha = fullCommit(body.sha);
  if (sha === null || target.external_ref === null) return null;
  if (!/^[0-9a-f]{40}$/iu.test(target.external_ref)) return null;
  return sha === target.external_ref.toLowerCase() ? sha : null;
}

function pullRequestState(body: unknown): TaskExternalLinkState {
  if (!record(body)) return 'closed';
  if (body.merged === true) return 'merged';
  if ('merged_at' in body && body.merged_at !== null) return 'merged';
  if (body.draft === true && body.state === 'open') return 'draft';
  if (body.state === 'open') return 'open';
  return 'closed';
}

function commitTitle(body: unknown): string {
  if (!record(body) || !record(body.commit)) return '';
  const message = body.commit.message;
  if (typeof message !== 'string') return '';
  return (message.split('\n')[0] ?? '').slice(0, 300);
}

/** The GitHub call runs outside any transaction so no project lock is held over HTTP. */
export type GitHubStatusTarget = Pick<
  TaskExternalLink,
  'kind' | 'repo_owner' | 'repo_name' | 'external_ref'
>;

export async function readGitHubStatus(
  target: GitHubStatusTarget,
  githubToken: string | undefined,
  fetchFn: typeof fetch,
): Promise<GitHubStatus> {
  const repo = `${encodeURIComponent(target.repo_owner)}/${encodeURIComponent(target.repo_name)}`;
  const endpoint =
    target.kind === 'pull_request'
      ? `https://api.github.com/repos/${repo}/pulls/${encodeURIComponent(target.external_ref)}`
      : `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(target.external_ref)}`;
  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ArkeBraid/1.0',
        ...(githubToken === undefined
          ? {}
          : { Authorization: `Bearer ${githubToken}` }),
      },
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
  } catch {
    throw new DomainError('service_unavailable');
  }
  if (!response.ok) throw new DomainError('service_unavailable');
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DomainError('service_unavailable');
  }
  if (target.kind === 'pull_request')
    return {
      state: pullRequestState(body),
      title: '',
      commit: pullRequestCommit(body, target),
    };
  return {
    state: null,
    title: commitTitle(body),
    commit: commitRevision(body, target),
  };
}

export async function syncTaskLinkStatus(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedLinkId: string,
  options: { githubToken?: string; fetchFn?: typeof fetch } = {},
): Promise<TaskExternalLink> {
  const linkId = uuid(suppliedLinkId);
  const fetchFn = options.fetchFn ?? fetch;
  const target = await asTask(
    pool,
    actor,
    taskId,
    'write',
    'link.sync',
    async (client, current, project, previous) => {
      writable(project);
      const found = await client.query<LinkRow>(
        `SELECT ${LINK_COLUMNS} FROM public.task_external_links
        WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4
        AND kind IN ('pull_request','commit')`,
        [current.workspaceId, project.id, previous.id, linkId],
      );
      const row = found.rows[0];
      if (row === undefined) throw new DomainError('not_found');
      return link(row);
    },
  );
  const status = await readGitHubStatus(target, options.githubToken, fetchFn);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'link.sync',
    async (client, current, project) => {
      writable(project);
      await currentProof(client, current);
      const updated = await client.query<LinkRow>(
        `UPDATE public.task_external_links SET
        cached_state=$4,
        cached_synced_at=clock_timestamp(),
        title=CASE WHEN title='' THEN $5 ELSE title END
        WHERE workspace_id=$1 AND project_id=$2 AND id=$3
        AND kind IN ('pull_request','commit')
        RETURNING ${LINK_COLUMNS}`,
        [current.workspaceId, project.id, linkId, status.state, status.title],
      );
      const row = updated.rows[0];
      if (row === undefined) throw new DomainError('not_found');
      return link(row);
    },
  );
}
