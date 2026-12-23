import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  artifactReferenceListResponseSchema,
  type ArtifactReference,
} from '@arkebraid/contracts';
import { DomainError, type Actor } from './context.js';
import {
  addTaskArtifactReference,
  listProjectArtifactReferences,
  listTaskArtifactReferences,
  removeTaskArtifactReference,
  summarizeProjectArtifactReferences,
} from './artifacts.js';
import { encode, fingerprint } from './pagination.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const otherTaskId = '00000000-0000-4000-8000-000000000005';
const referenceId = '00000000-0000-4000-8000-000000000006';
const progressId = '00000000-0000-4000-8000-000000000007';
const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';
const repoUrl = 'https://github.com/abbottis/ArkeBraid';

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

interface ArtifactState {
  project: Record<string, unknown>;
  task: Record<string, unknown>;
  references: Record<string, unknown>[];
  insertError: unknown;
  listRows: Record<string, unknown>[] | null;
  summaryRows: Record<string, unknown>[];
  progressIds: string[];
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

function makeTaskRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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
    ...overrides,
  };
}

function makeReferenceRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: referenceId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    progress_id: null,
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '123',
    url: 'https://github.com/abbottis/ArkeBraid/pull/123',
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    cursor_at: '2026-12-16T00:00:00.000000Z',
    created_by_id: ownerId,
    created_at: instant,
    ...overrides,
  };
}

function seedState(references: Record<string, unknown>[] = []): ArtifactState {
  return {
    project: makeProjectRow(),
    task: makeTaskRow(),
    references,
    insertError: null,
    listRows: null,
    summaryRows: [],
    progressIds: [],
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function route(
  state: ArtifactState,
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

  if (
    sql.includes(
      'SELECT id FROM public.task_progress\n              WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4',
    ) ||
    sql.includes(
      'SELECT id FROM public.task_progress WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4',
    )
  ) {
    const found = state.progressIds.includes(String(params[3]));
    return found ? { rows: [{ id: params[3] }], rowCount: 1 } : empty;
  }

  if (sql.startsWith('INSERT INTO public.task_external_links')) {
    if (state.insertError !== null) throw state.insertError;
    const row = makeReferenceRow({
      id: referenceId,
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      progress_id: params[3],
      provider: params[4],
      kind: params[5],
      repo_owner: params[6],
      repo_name: params[7],
      external_ref: params[8],
      url: params[9],
      title: params[10],
      label: params[11],
      source: params[12],
      revision: params[13],
      commit: params[14],
      version: params[15],
      created_by_id: params[16],
    });
    state.references = [...state.references, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('DELETE FROM public.task_external_links')) {
    const index = state.references.findIndex((row) => row.id === params[3]);
    if (index === -1) return empty;
    const [removed] = state.references.splice(index, 1);
    if (removed === undefined) return empty;
    return { rows: [removed], rowCount: 1 };
  }

  if (sql.includes('WITH scoped AS')) {
    const rows = state.listRows ?? state.references;
    const limitParam = Number(params[params.length - 1]);
    return { rows: rows.slice(0, limitParam), rowCount: rows.length };
  }

  if (sql.includes('GROUP BY kind, provider'))
    return { rows: state.summaryRows, rowCount: state.summaryRows.length };

  if (sql.startsWith('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  throw new Error(`Unrouted artifact SQL: ${sql}`);
}

class FakeArtifactClient {
  constructor(private readonly state: ArtifactState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function artifactPool(state: ArtifactState): Pool {
  return {
    connect: async () => new FakeArtifactClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const baseCreate = {
  progress_id: null,
  title: '',
  label: null,
  source: 'user',
  revision: null,
  commit: null,
  version: null,
} as const;

describe('addTaskArtifactReference', () => {
  it('normalizes a CI run URL and records GitHub provider metadata', async () => {
    const state = seedState();
    const result = await addTaskArtifactReference(
      artifactPool(state),
      owner,
      taskId,
      1,
      'reference-add-1',
      {
        ...baseCreate,
        kind: 'ci_run',
        url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
      },
    );

    expect(result.value).toMatchObject({
      provider: 'github',
      kind: 'ci_run',
      repo_owner: 'abbottis',
      repo_name: 'ArkeBraid',
      external_ref: '99',
      url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
    });
    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_external_links'),
    );
    expect(insert?.params.slice(4, 16)).toEqual([
      'github',
      'ci_run',
      'abbottis',
      'ArkeBraid',
      '99',
      'https://github.com/abbottis/ArkeBraid/actions/runs/99',
      '',
      null,
      'user',
      null,
      null,
      null,
    ]);
    expect(state.task.version).toBe(2);
  });

  it('normalizes a plain document URL and persists optional metadata', async () => {
    const state = seedState();
    const result = await addTaskArtifactReference(
      artifactPool(state),
      owner,
      taskId,
      1,
      'reference-add-2',
      {
        kind: 'document_url',
        url: 'https://example.com/spec',
        label: 'Spec',
        source: 'agent',
        revision: 'r-12',
        version: 'v3',
        commit: null,
        progress_id: null,
        title: 'Spec v3',
      },
    );

    expect(result.value).toMatchObject({
      provider: 'https',
      kind: 'document_url',
      url: 'https://example.com/spec',
      label: 'Spec',
      source: 'agent',
      revision: 'r-12',
      version: 'v3',
      repo_owner: null,
      external_ref: null,
    });
  });

  it('rejects query strings and fragments in document and report URLs', async () => {
    const state = seedState();
    for (const kind of ['document_url', 'report_url'] as const) {
      await expect(
        addTaskArtifactReference(
          artifactPool(state),
          owner,
          taskId,
          1,
          `reference-${kind}-query`,
          { ...baseCreate, kind, url: 'https://example.com/spec?version=3' },
        ),
      ).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(
        addTaskArtifactReference(
          artifactPool(state),
          owner,
          taskId,
          1,
          `reference-${kind}-fragment`,
          { ...baseCreate, kind, url: 'https://example.com/spec#section' },
        ),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
  });

  it('rejects query strings and credentials in generic references', async () => {
    const state = seedState();
    await expect(
      addTaskArtifactReference(
        artifactPool(state),
        owner,
        taskId,
        1,
        'reference-3',
        {
          ...baseCreate,
          kind: 'generic_reference',
          url: 'https://example.com/a?token=secret',
        },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      addTaskArtifactReference(
        artifactPool(state),
        owner,
        taskId,
        1,
        'reference-4',
        {
          ...baseCreate,
          kind: 'generic_reference',
          url: 'https://user:pass@example.com/a',
        },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('INSERT INTO public.task_external_links'),
      ),
    ).toBe(false);
  });

  it('rejects a GitHub kind when the normalized kind differs', async () => {
    const state = seedState();
    await expect(
      addTaskArtifactReference(
        artifactPool(state),
        owner,
        taskId,
        1,
        'reference-5',
        {
          ...baseCreate,
          kind: 'commit',
          url: 'https://github.com/abbottis/ArkeBraid/pull/7',
        },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('requires the referenced progress to belong to the same task', async () => {
    const state = seedState();
    await expect(
      addTaskArtifactReference(
        artifactPool(state),
        owner,
        taskId,
        1,
        'reference-6',
        {
          ...baseCreate,
          kind: 'ci_run',
          url: 'https://github.com/abbottis/ArkeBraid/actions/runs/9',
          progress_id: progressId,
        },
      ),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'not_found' });
  });

  it('accepts a progress that belongs to the task', async () => {
    const state = seedState();
    state.progressIds = [progressId];
    const result = await addTaskArtifactReference(
      artifactPool(state),
      owner,
      taskId,
      1,
      'reference-add-6',
      {
        ...baseCreate,
        kind: 'ci_run',
        url: 'https://github.com/abbottis/ArkeBraid/actions/runs/9',
        progress_id: progressId,
      },
    );
    expect(result.value.progress_id).toBe(progressId);
  });

  it('maps a unique violation to conflict_link_exists', async () => {
    const state = seedState();
    state.insertError = { code: '23505' };
    await expect(
      addTaskArtifactReference(
        artifactPool(state),
        owner,
        taskId,
        1,
        'reference-8',
        {
          ...baseCreate,
          kind: 'document_url',
          url: 'https://example.com/report',
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict_link_exists' });
  });

  it('audits identifiers only, never URLs or titles', async () => {
    const state = seedState();
    await addTaskArtifactReference(
      artifactPool(state),
      owner,
      taskId,
      1,
      'reference-9',
      {
        ...baseCreate,
        kind: 'document_url',
        url: 'https://example.com/private-report',
        title: 'Secret title',
        label: 'Secret label',
      },
    );
    const audit = state.queries.find((query) =>
      query.sql.includes('INSERT INTO public.activity_log'),
    );
    expect(audit?.params).not.toContain('https://example.com/private-report');
    expect(audit?.params).not.toContain('Secret title');
    expect(audit?.params).toContain('task_reference_added');
  });
});

describe('removeTaskArtifactReference', () => {
  it('removes any kind including CI runs', async () => {
    const state = seedState([
      makeReferenceRow({
        kind: 'ci_run',
        url: 'https://github.com/abbottis/ArkeBraid/actions/runs/11',
        external_ref: '11',
      }),
    ]);

    const result = await removeTaskArtifactReference(
      artifactPool(state),
      owner,
      taskId,
      referenceId,
      1,
      'reference-remove-1',
    );

    expect(result.value.kind).toBe('ci_run');
    expect(state.references).toHaveLength(0);
    expect(state.task.version).toBe(2);
  });
});

describe('artifact reference listing', () => {
  const row = (id: string, created: string): Record<string, unknown> =>
    makeReferenceRow({ id, created_at: created });
  const micro = '2026-12-16T00:00:00.000000Z';

  it('returns pages and a continuation cursor when overflow exists', async () => {
    const state = seedState();
    state.listRows = [
      row('00000000-0000-4000-8000-000000000011', micro),
      row('00000000-0000-4000-8000-000000000012', micro),
      row('00000000-0000-4000-8000-000000000013', micro),
    ];

    const first = await listTaskArtifactReferences(
      artifactPool(state),
      owner,
      taskId,
      { limit: 2 },
    );

    expect(first.returned).toBe(2);
    expect(first.next_cursor).not.toBeNull();

    const second = await listTaskArtifactReferences(
      artifactPool(state),
      owner,
      taskId,
      { limit: 2, cursor: first.next_cursor ?? undefined },
    );
    expect(second.returned).toBe(2);
  });

  it('filters duplicate fingerprints before applying LIMIT', async () => {
    const state = seedState();
    await listTaskArtifactReferences(artifactPool(state), owner, taskId, {
      limit: 1,
    });
    const scoped = state.queries.find((query) =>
      query.sql.includes('WITH scoped AS'),
    );
    expect(scoped?.sql).toContain('DISTINCT ON');
    expect(scoped?.sql.indexOf('DISTINCT ON')).toBeLessThan(
      scoped?.sql.indexOf('LIMIT') ?? -1,
    );
  });

  it('binds cursors to the task/project scope and rejects foreign cursors', async () => {
    const state = seedState();
    const foreignBound = fingerprint(owner, projectId, 'project_references', [
      null,
      null,
    ]);
    const foreignCursor = encode({
      f: foreignBound,
      at: '2026-12-16T00:00:00.000000Z',
      id: referenceId,
    });

    await expect(
      listTaskArtifactReferences(artifactPool(state), owner, taskId, {
        limit: 5,
        cursor: foreignCursor,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('supports project-wide kind and q filters', async () => {
    const state = seedState();
    state.listRows = [row(referenceId, instant)];
    const result = await listProjectArtifactReferences(
      artifactPool(state),
      owner,
      projectId,
      { limit: 5, kind: 'document_url', q: 'Spec' },
    );
    expect(result.references).toHaveLength(1);
    const scoped = state.queries.find((query) =>
      query.sql.includes('WITH scoped AS'),
    );
    expect(scoped?.sql).toContain('l.kind=$3');
    expect(scoped?.params).toContain('spec');
  });

  it('summarizes by kind and provider', async () => {
    const state = seedState();
    state.summaryRows = [
      { kind: 'ci_run', provider: 'github', count: 2 },
      { kind: 'document_url', provider: 'https', count: 1 },
    ];
    const result = await summarizeProjectArtifactReferences(
      artifactPool(state),
      owner,
      projectId,
    );
    expect(result.summary).toEqual({
      total: 3,
      by_kind: { ci_run: 2, document_url: 1 },
      by_provider: { github: 2, https: 1 },
    });
  });
});
