import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import {
  addTaskLink,
  listTaskLinks,
  readGitHubStatus,
  removeTaskLink,
  syncTaskLinkStatus,
} from './links.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const linkId = '00000000-0000-4000-8000-000000000005';
const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';
const repoUrl = 'https://github.com/abbottis/ArkeBraid';
const pullUrl = 'https://github.com/abbottis/ArkeBraid/pull/123';

const owner: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface RecordedQuery {
  sql: string;
  params: readonly unknown[];
}

interface LinkState {
  project: Record<string, unknown>;
  task: Record<string, unknown>;
  link: Record<string, unknown> | null;
  insertError: unknown;
  queries: RecordedQuery[];
}

function makeProjectRow(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'ArkeBraid',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: repoUrl,
    repo_default_branch: 'main',
    repo_monorepo_dir: null,
    status: 'active',
    readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    version: 1,
    created_at: instant,
    updated_at: instant,
  };
}

function makeTaskRow(): Record<string, unknown> {
  return {
    id: taskId,
    workspace_id: workspaceId,
    project_id: projectId,
    number: 7,
    title: 'Fixture task',
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    assignee_id: null,
    pull_enabled: false,
    priority: 'normal',
    position: 7,
    parent_id: null,
    origin_idea_id: null,
    due_date: null,
    version: 1,
    created_by_id: ownerId,
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    cursor_created_at: instant,
    assignee_name: null,
    assignee_kind: null,
    claim_generation: null,
    claim_principal_id: null,
    claim_acquired_at: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    claim_last_progress_at: null,
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    completion_id: null,
    completion_generation: null,
    completion_author_id: null,
    completion_result: null,
    completion_created_at: null,
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    external_link_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    child_count: 0,
    open_child_count: 0,
    labels: [],
  };
}

function makeLinkRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: linkId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    progress_id: null,
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '123',
    url: pullUrl,
    title: '',
    cached_state: null,
    cached_synced_at: null,
    created_by_id: ownerId,
    created_at: instant,
    ...overrides,
  };
}

function seedState(link: Record<string, unknown> | null): LinkState {
  return {
    project: makeProjectRow(),
    task: makeTaskRow(),
    link,
    insertError: null,
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function route(
  state: LinkState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push({ sql, params });
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('WITH expired AS')) return empty;

  if (
    sql ===
    'SELECT project_id FROM public.tasks WHERE workspace_id=$1 AND id=$2'
  )
    return { rows: [{ project_id: projectId }], rowCount: 1 };

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  )
    return { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('SELECT kind, status FROM public.principals'))
    return { rows: [{ kind: 'human', status: 'active' }], rowCount: 1 };

  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: 'owner' }], rowCount: 1 };

  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return { rows: [{ session_hash: sessionHash }], rowCount: 1 };

  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('FROM public.projects AS p'))
    return { rows: [state.project], rowCount: 1 };

  if (sql.includes('FROM public.tasks AS t'))
    return { rows: [state.task], rowCount: 1 };

  if (
    sql.includes('DELETE FROM public.idempotency_records WHERE principal_id=$1')
  )
    return empty;

  if (
    sql.includes(
      'FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation=$3 AND key_hash=$4 FOR UPDATE',
    )
  )
    return empty;

  if (sql.includes('INSERT INTO public.idempotency_records'))
    return { rows: [], rowCount: 1 };

  if (sql.startsWith('INSERT INTO public.task_external_links')) {
    if (state.insertError !== null) throw state.insertError;
    const row = makeLinkRow({
      id: linkId,
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      progress_id: params[3],
      kind: params[4],
      repo_owner: params[5],
      repo_name: params[6],
      external_ref: params[7],
      url: params[8],
      title: params[9],
      created_by_id: params[10],
    });
    state.link = row;
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('DELETE FROM public.task_external_links')) {
    const row = state.link;
    if (row === null) return empty;
    state.link = null;
    return { rows: [row], rowCount: 1 };
  }

  if (
    sql.includes(
      'FROM public.task_external_links WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4',
    )
  ) {
    const row = state.link;
    if (row !== null && row.id === params[3])
      return { rows: [row], rowCount: 1 };
    return empty;
  }

  if (
    sql.includes(
      'FROM public.task_external_links WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3',
    ) &&
    sql.includes('ORDER BY')
  ) {
    const row = state.link;
    if (row !== null && (row.kind === 'pull_request' || row.kind === 'commit'))
      return { rows: [row], rowCount: 1 };
    return empty;
  }

  if (sql.startsWith('UPDATE public.task_external_links')) {
    const row = state.link;
    if (row === null) return empty;
    const title = row.title === '' ? params[4] : row.title;
    const updated = {
      ...row,
      cached_state: params[3],
      cached_synced_at: new Date().toISOString(),
      title,
    };
    state.link = updated;
    return { rows: [updated], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  throw new Error(`Unrouted link SQL: ${sql}`);
}

class FakeLinkClient {
  constructor(private readonly state: LinkState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function linkPool(state: LinkState): Pool {
  return {
    connect: async () => new FakeLinkClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function recordingFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): { fetchFn: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const call: FetchCall = { url: input, init };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function headersOf(call: FetchCall | undefined): Record<string, string> {
  return (call?.init?.headers as Record<string, string> | undefined) ?? {};
}

describe('addTaskLink', () => {
  it('normalizes #123, inserts the link, bumps the task version and records 201', async () => {
    const state = seedState(null);
    const result = await addTaskLink(
      linkPool(state),
      owner,
      taskId,
      1,
      'link-add-1',
      { ref: '#123', progress_id: null, title: 'PR 123' },
    );

    expect(result.replayed).toBe(false);
    expect(result.value).toMatchObject({
      id: linkId,
      workspace_id: workspaceId,
      project_id: projectId,
      task_id: taskId,
      progress_id: null,
      provider: 'github',
      kind: 'pull_request',
      repo_owner: 'abbottis',
      repo_name: 'ArkeBraid',
      external_ref: '123',
      url: pullUrl,
      title: 'PR 123',
      cached_state: null,
      created_by_id: ownerId,
    });

    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_external_links'),
    );
    expect(insert?.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      null,
      'pull_request',
      'abbottis',
      'ArkeBraid',
      '123',
      pullUrl,
      'PR 123',
      ownerId,
    ]);

    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.tasks SET version=version+1'),
      ),
    ).toBe(true);
    expect(state.task.version).toBe(2);

    const idem = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.idempotency_records'),
    );
    expect(idem?.params[7]).toBe(201);
  });

  it('rejects a non-GitHub URL with validation_failed', async () => {
    const state = seedState(null);
    const promise = addTaskLink(
      linkPool(state),
      owner,
      taskId,
      1,
      'link-add-2',
      {
        ref: 'https://gitlab.com/foo/bar/merge_requests/1',
        progress_id: null,
        title: '',
      },
    );

    await expect(promise).rejects.toBeInstanceOf(DomainError);
    await expect(promise).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('INSERT INTO public.task_external_links'),
      ),
    ).toBe(false);
  });

  it('maps a unique violation on insert to conflict_link_exists', async () => {
    const state = seedState(null);
    state.insertError = { code: '23505' };

    await expect(
      addTaskLink(linkPool(state), owner, taskId, 1, 'link-add-3', {
        ref: '#123',
        progress_id: null,
        title: '',
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'conflict_link_exists',
    });
  });
});

describe('removeTaskLink', () => {
  it('throws not_found when the link is not attached to the task', async () => {
    const state = seedState(null);

    await expect(
      removeTaskLink(
        linkPool(state),
        owner,
        taskId,
        linkId,
        1,
        'link-remove-1',
      ),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'not_found' });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.tasks SET version=version+1'),
      ),
    ).toBe(false);
  });

  it('deletes the link, bumps the task version and returns the removed link', async () => {
    const state = seedState(makeLinkRow());

    const result = await removeTaskLink(
      linkPool(state),
      owner,
      taskId,
      linkId,
      1,
      'link-remove-2',
    );

    expect(result.replayed).toBe(false);
    expect(result.value.id).toBe(linkId);
    expect(state.link).toBeNull();
    expect(state.task.version).toBe(2);
    const deleteQuery = state.queries.find((query) =>
      query.sql.startsWith('DELETE FROM public.task_external_links'),
    );
    expect(deleteQuery?.sql).toContain("kind IN ('pull_request','commit')");
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.tasks SET version=version+1'),
      ),
    ).toBe(true);
  });
});

describe('readGitHubStatus', () => {
  const fullCommit = '0123456789abcdef0123456789abcdef01234567';
  const otherCommit = 'fedcba9876543210fedcba9876543210fedcba98';

  it('retains a matching provider commit for a pull request', async () => {
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({
        state: 'open',
        draft: false,
        merged: false,
        merged_at: null,
        number: 42,
        head: { sha: fullCommit },
      }),
    );

    const status = await readGitHubStatus(
      {
        kind: 'pull_request',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '42',
      },
      undefined,
      fetchFn,
    );

    expect(status.commit).toBe(fullCommit);
    expect(status.state).toBe('open');
  });

  it('leaves the commit unknown when the pull request number does not match', async () => {
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({ state: 'open', number: 43, head: { sha: fullCommit } }),
    );

    const status = await readGitHubStatus(
      {
        kind: 'pull_request',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '42',
      },
      undefined,
      fetchFn,
    );

    expect(status.commit).toBeNull();
  });

  it('only retains a commit revision the provider confirms exactly', async () => {
    const matching = recordingFetch(() => jsonResponse({ sha: fullCommit }));
    const exact = await readGitHubStatus(
      {
        kind: 'commit',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: fullCommit,
      },
      undefined,
      matching.fetchFn,
    );
    expect(exact.commit).toBe(fullCommit);

    const shortRef = recordingFetch(() => jsonResponse({ sha: fullCommit }));
    const partial = await readGitHubStatus(
      {
        kind: 'commit',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '0123456',
      },
      undefined,
      shortRef.fetchFn,
    );
    expect(partial.commit).toBeNull();

    const mismatched = recordingFetch(() => jsonResponse({ sha: otherCommit }));
    const conflicting = await readGitHubStatus(
      {
        kind: 'commit',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: fullCommit,
      },
      undefined,
      mismatched.fetchFn,
    );
    expect(conflicting.commit).toBeNull();
  });

  it('reports unavailable provenance instead of an authored value', async () => {
    const { fetchFn } = recordingFetch(() => jsonResponse({}, 503));

    await expect(
      readGitHubStatus(
        {
          kind: 'commit',
          repo_owner: 'abbottis',
          repo_name: 'ArkeBraid',
          external_ref: fullCommit,
        },
        undefined,
        fetchFn,
      ),
    ).rejects.toBeInstanceOf(DomainError);
  });
});

describe('syncTaskLinkStatus', () => {
  it('fetches the pull request with the GitHub headers and maps a draft', async () => {
    const state = seedState(
      makeLinkRow({ external_ref: '42', cached_state: null, title: '' }),
    );
    const { fetchFn, calls } = recordingFetch(() =>
      jsonResponse({
        state: 'open',
        draft: true,
        merged: false,
        merged_at: null,
        title: 'WIP PR',
      }),
    );

    const result = await syncTaskLinkStatus(
      linkPool(state),
      owner,
      taskId,
      linkId,
      { fetchFn },
    );

    expect(result.cached_state).toBe('draft');
    const select = state.queries.find((query) =>
      query.sql.includes(
        'FROM public.task_external_links WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4',
      ),
    );
    expect(select?.sql).toContain("kind IN ('pull_request','commit')");
    const update = state.queries.find((query) =>
      query.sql.startsWith('UPDATE public.task_external_links'),
    );
    expect(update?.sql).toContain("kind IN ('pull_request','commit')");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://api.github.com/repos/abbottis/ArkeBraid/pulls/42',
    );
    const headers = headersOf(calls[0]);
    expect(headers.Accept).toBe('application/vnd.github+json');
    expect(headers.Authorization).toBeUndefined();
  });

  it('sends the bearer token when one is configured', async () => {
    const state = seedState(makeLinkRow({ external_ref: '42' }));
    const { fetchFn, calls } = recordingFetch(() =>
      jsonResponse({
        state: 'open',
        draft: false,
        merged: false,
        merged_at: null,
        title: 'Open PR',
      }),
    );

    await syncTaskLinkStatus(linkPool(state), owner, taskId, linkId, {
      githubToken: 'ghp_test',
      fetchFn,
    });

    expect(headersOf(calls[0]).Authorization).toBe('Bearer ghp_test');
  });

  it('maps a merged pull request to merged', async () => {
    const state = seedState(makeLinkRow({ external_ref: '42' }));
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({
        state: 'closed',
        draft: false,
        merged: true,
        merged_at: '2026-12-16T00:00:00Z',
        title: 'Done PR',
      }),
    );

    const result = await syncTaskLinkStatus(
      linkPool(state),
      owner,
      taskId,
      linkId,
      { fetchFn },
    );

    expect(result.cached_state).toBe('merged');
  });

  it('fails closed with service_unavailable on an HTTP 500', async () => {
    const state = seedState(makeLinkRow({ external_ref: '42' }));
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({ message: 'boom' }, 500),
    );

    await expect(
      syncTaskLinkStatus(linkPool(state), owner, taskId, linkId, { fetchFn }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'service_unavailable',
    });
  });

  it('fails closed with service_unavailable when the request rejects', async () => {
    const state = seedState(makeLinkRow({ external_ref: '42' }));
    const { fetchFn } = recordingFetch(() => {
      throw new Error('timeout');
    });

    await expect(
      syncTaskLinkStatus(linkPool(state), owner, taskId, linkId, { fetchFn }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'service_unavailable',
    });
  });

  it('never updates tasks or claims while syncing', async () => {
    const state = seedState(makeLinkRow({ external_ref: '42' }));
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({
        state: 'open',
        draft: false,
        merged: false,
        merged_at: null,
        title: 'Open PR',
      }),
    );

    await syncTaskLinkStatus(linkPool(state), owner, taskId, linkId, {
      fetchFn,
    });

    expect(
      state.queries.filter((query) => /UPDATE public\.tasks\b/.test(query.sql)),
    ).toEqual([]);
    expect(
      state.queries.filter((query) =>
        /\b(INSERT|UPDATE|DELETE)\b[^;]*\bclaims\b/.test(query.sql),
      ),
    ).toEqual([]);
    expect(state.task.version).toBe(1);
  });
});

describe('listTaskLinks', () => {
  it('returns the links attached to the task', async () => {
    const state = seedState(makeLinkRow());

    const result = await listTaskLinks(linkPool(state), owner, taskId);

    expect(result.returned).toBe(1);
    expect(result.links[0]?.id).toBe(linkId);
  });

  it('never returns CI-run or HTTPS artifact rows from the legacy projection', async () => {
    const state = seedState(
      makeLinkRow({
        kind: 'ci_run',
        external_ref: '99',
        url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
      }),
    );

    const result = await listTaskLinks(linkPool(state), owner, taskId);

    expect(result.returned).toBe(0);
    expect(result.links).toEqual([]);
  });

  it('scopes the legacy read to pull requests and commits', async () => {
    const state = seedState(makeLinkRow());

    await listTaskLinks(linkPool(state), owner, taskId);

    const select = state.queries.find(
      (query) =>
        query.sql.includes(
          'FROM public.task_external_links WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3',
        ) && query.sql.includes('ORDER BY'),
    );
    expect(select?.sql).toContain("kind IN ('pull_request','commit')");
  });
});
