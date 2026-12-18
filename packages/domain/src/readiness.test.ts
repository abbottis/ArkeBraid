import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import { claimTask } from './execution.js';
import { handoffTask, saveTaskResult } from './questions.js';
import { evaluateTaskReadiness } from './readiness.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const progressId = '00000000-0000-4000-8000-000000000005';
const generation = '00000000-0000-4000-8000-000000000006';
const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';
const progressCreatedAt = '2026-12-16T00:00:01.000Z';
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

interface ReadinessState {
  project: Record<string, unknown>;
  task: Record<string, unknown>;
  progress: Record<string, unknown> | null;
  queries: RecordedQuery[];
}

function makeProjectRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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
    ...overrides,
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
    description: 'Do the thing',
    acceptance_criteria: 'It works',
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
    claim_last_progress_at: null,
    claim_principal_name: null,
    claim_principal_kind: null,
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
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    ...overrides,
  };
}

function makeState(
  projectOverrides: Record<string, unknown> = {},
  taskOverrides: Record<string, unknown> = {},
): ReadinessState {
  return {
    project: makeProjectRow(projectOverrides),
    task: makeTaskRow(taskOverrides),
    progress: null,
    queries: [],
  };
}

/** An in-progress task already claimed by the owner, as execution expects it. */
function claimedTask(): Record<string, unknown> {
  return {
    lifecycle: 'in_progress',
    assignee_id: ownerId,
    assignee_name: 'Owner',
    assignee_kind: 'human',
    claim_generation: generation,
    claim_principal_id: ownerId,
    claim_acquired_at: instant,
    claim_principal_name: 'Owner',
    claim_principal_kind: 'human',
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function route(
  state: ReadinessState,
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

  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return { rows: [{ session_hash: sessionHash }], rowCount: 1 };

  // The task projection also contains `FROM public.projects AS p`, so it must
  // be routed before the project selector.
  if (sql.includes('FROM public.tasks AS t JOIN public.projects AS p'))
    return { rows: [state.task], rowCount: 1 };

  if (sql.includes('FROM public.projects AS p'))
    return { rows: [state.project], rowCount: 1 };

  if (sql.includes('FROM public.webhook_endpoints')) return empty;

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

  if (sql.startsWith('INSERT INTO public.task_progress')) {
    const row = {
      id: progressId,
      task_id: params[2],
      generation: params[3],
      author_id: params[4],
      kind: params[5],
      note: params[6],
      question_id: params[7],
      released: params[8],
      created_at: progressCreatedAt,
    };
    state.progress = row;
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.claims SET last_progress_at=$6'))
    return { rows: [], rowCount: 1 };

  if (sql.startsWith('UPDATE public.claims SET state='))
    return { rows: [{ generation: params[3] }], rowCount: 1 };

  if (sql.startsWith('INSERT INTO public.claims'))
    return { rows: [], rowCount: 1 };

  if (sql.startsWith('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  throw new Error(`Unrouted readiness SQL: ${sql}`);
}

class FakeReadinessClient {
  constructor(private readonly state: ReadinessState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function readinessPool(state: ReadinessState): Pool {
  return {
    connect: async () =>
      new FakeReadinessClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

function readiness(
  task: Parameters<typeof evaluateTaskReadiness>[0],
  project: Parameters<typeof evaluateTaskReadiness>[1],
) {
  return evaluateTaskReadiness(task, project);
}

describe('evaluateTaskReadiness', () => {
  const leaf = {
    description: 'Do the thing',
    acceptance_criteria: 'It works',
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    manual_blocker: null as unknown,
    child_count: 0,
    trashed_at: null as string | null,
    lifecycle: 'open',
  };

  const activeProject = {
    status: 'active' as const,
    readiness_policy: {
      mode: 'advisory' as const,
      require_description: true,
      require_acceptance_criteria: true,
    },
  };

  it('reports a complete open leaf as ready with no missing requirements', () => {
    expect(readiness(leaf, activeProject)).toEqual({
      ready_for_handoff: true,
      policy_mode: 'advisory',
      missing: [],
    });
  });

  it('requires a description only when the policy demands it', () => {
    const missing = readiness(
      { ...leaf, description: '' },
      {
        ...activeProject,
        readiness_policy: {
          ...activeProject.readiness_policy,
          require_description: true,
        },
      },
    );
    expect(missing.missing).toContain('description');
    expect(missing.ready_for_handoff).toBe(false);

    const ignored = readiness(
      { ...leaf, description: '' },
      {
        ...activeProject,
        readiness_policy: {
          ...activeProject.readiness_policy,
          require_description: false,
          require_acceptance_criteria: false,
        },
      },
    );
    expect(ignored.missing).not.toContain('description');
    expect(ignored.ready_for_handoff).toBe(true);
  });

  it('requires acceptance criteria when the policy demands it', () => {
    const result = readiness(
      { ...leaf, acceptance_criteria: '' },
      {
        ...activeProject,
        readiness_policy: {
          ...activeProject.readiness_policy,
          require_acceptance_criteria: true,
        },
      },
    );
    expect(result.missing).toContain('acceptance_criteria');
    expect(result.ready_for_handoff).toBe(false);
  });

  it('reports a blocking question', () => {
    const result = readiness(
      { ...leaf, blocking_question_count: 1 },
      activeProject,
    );
    expect(result.missing).toContain('blocking_question');
  });

  it('reports a blocking prerequisite', () => {
    const result = readiness(
      { ...leaf, blocking_prerequisite_count: 1 },
      activeProject,
    );
    expect(result.missing).toContain('blocking_prerequisite');
  });

  it('reports a manual blocker', () => {
    const result = readiness({ ...leaf, manual_blocker: {} }, activeProject);
    expect(result.missing).toContain('manual_blocker');
  });

  it('reports a task with children as not a leaf', () => {
    const result = readiness({ ...leaf, child_count: 1 }, activeProject);
    expect(result.missing).toContain('not_leaf');
  });

  it('reports an inactive project', () => {
    const result = readiness(leaf, {
      ...activeProject,
      status: 'paused',
    });
    expect(result.missing).toContain('project_inactive');
  });
});

describe('claimTask', () => {
  it('rejects an unready task in strict mode without inserting a claim', async () => {
    const state = makeState(
      {
        readiness_policy: {
          mode: 'strict',
          require_description: true,
          require_acceptance_criteria: false,
        },
      },
      {
        description: '',
        lifecycle: 'open',
        project_readiness_policy: {
          mode: 'strict',
          require_description: true,
          require_acceptance_criteria: false,
        },
      },
    );

    const promise = claimTask(
      readinessPool(state),
      owner,
      taskId,
      1,
      'claim-strict-1',
      {},
    );

    await expect(promise).rejects.toBeInstanceOf(DomainError);
    await expect(promise).rejects.toMatchObject({
      code: 'not_ready_for_handoff',
    });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('INSERT INTO public.claims'),
      ),
    ).toBe(false);
  });
});

describe('saveTaskResult', () => {
  it('writes the saved progress timestamp to the active claim', async () => {
    const state = makeState({}, claimedTask());

    const result = await saveTaskResult(
      readinessPool(state),
      owner,
      taskId,
      1,
      'result-key-1',
      { generation, result: 'Result text' },
    );

    expect(result.replayed).toBe(false);
    expect(result.value.progress.id).toBe(progressId);

    const update = state.queries.find((query) =>
      query.sql.startsWith('UPDATE public.claims SET last_progress_at=$6'),
    );
    expect(update).toBeDefined();
    expect(update?.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      ownerId,
      progressCreatedAt,
    ]);
  });
});

describe('handoffTask', () => {
  it('writes the saved progress timestamp to the active claim', async () => {
    const state = makeState({}, claimedTask());

    const result = await handoffTask(
      readinessPool(state),
      owner,
      taskId,
      1,
      'handoff-key-1',
      { generation, note: 'Handoff note', release: false },
    );

    expect(result.replayed).toBe(false);
    expect(result.value.progress.id).toBe(progressId);

    const update = state.queries.find((query) =>
      query.sql.startsWith('UPDATE public.claims SET last_progress_at=$6'),
    );
    expect(update).toBeDefined();
    expect(update?.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      ownerId,
      progressCreatedAt,
    ]);
  });
});
