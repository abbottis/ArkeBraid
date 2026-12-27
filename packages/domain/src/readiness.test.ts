import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import { claimTask } from './execution.js';
import { handoffTask, saveTaskResult } from './questions.js';
import {
  ECMASCRIPT_WHITESPACE,
  evaluateTaskReadiness,
  hasNonWhitespace,
} from './readiness.js';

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
  // WP09 review kernel reads: no policy revision and no pending request means
  // the unchanged direct mode.
  if (sql.includes('FROM public.task_review_pending')) return empty;
  if (sql.includes('FROM public.project_review_policies')) return empty;
  if (sql.includes('FROM public.task_reviews')) return empty;
  if (sql.startsWith('SELECT review_required,review_policy_revision_id'))
    return empty;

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

  if (sql.startsWith('UPDATE public.tasks SET lifecycle=')) {
    state.task = {
      ...state.task,
      lifecycle: params[3],
      assignee_id: params[4],
      assignee_name: params[4] === null ? null : 'Owner',
      assignee_kind: params[4] === null ? null : 'human',
      version: Number(state.task.version) + 1,
    };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  // WP14 context-snapshot capture reads the exact claim this fixture acquired
  // and observes empty bounded sections with no cross-project edge.
  if (sql.includes('SELECT acknowledged_handoff_id FROM public.claims'))
    return {
      rows: [
        {
          principal_id: ownerId,
          acquired_at: instant,
          acknowledged_handoff_id: null,
        },
      ],
      rowCount: 1,
    };
  if (sql.startsWith('SELECT EXISTS ('))
    return { rows: [{ present: false }], rowCount: 1 };
  if (sql.startsWith('SELECT id, revision FROM public.decisions')) return empty;
  if (sql.startsWith('SELECT d.prerequisite_task_id AS prerequisite_task_id'))
    return empty;
  if (sql.startsWith('SELECT id FROM public.task_external_links')) return empty;
  if (sql.startsWith('SELECT id FROM public.task_evidence')) return empty;
  // The default-off context policy means no text is retained.
  if (sql.startsWith('SELECT id,mode,revision_version,actor_id,created_at'))
    return empty;
  if (sql.startsWith('INSERT INTO public.context_snapshots'))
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

describe('hasNonWhitespace', () => {
  it('defines the exact ECMAScript whitespace code points', () => {
    expect([...ECMASCRIPT_WHITESPACE].map((c) => c.codePointAt(0))).toEqual([
      0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
      0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028,
      0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
    ]);
  });

  it('agrees with /\\S/u on ECMAScript whitespace and substantive edges', () => {
    const whitespace = [
      '',
      ' ',
      '\t',
      '\n',
      '\r',
      '\u000b',
      '\u000c',
      '\u00a0',
      '\u1680',
      '\u2000',
      '\u2003',
      '\u200a',
      '\u2028',
      '\u2029',
      '\u202f',
      '\u205f',
      '\u3000',
      '\ufeff',
    ];
    const substantive = [
      '\u0085',
      '\u200b',
      'a',
      '\u{1f600}',
      '\u0085\u200b',
      ' a ',
    ];
    for (const value of [...whitespace, ...substantive]) {
      expect(hasNonWhitespace(value)).toBe(/\S/u.test(value));
    }
    for (const value of whitespace) expect(hasNonWhitespace(value)).toBe(false);
    for (const value of substantive) expect(hasNonWhitespace(value)).toBe(true);
  });
});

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

  it('enforces only the flags the policy enables', () => {
    const descriptionOnly = {
      ...activeProject,
      readiness_policy: {
        mode: 'strict' as const,
        require_description: true,
        require_acceptance_criteria: false,
      },
    };
    const blankDescription = readiness(
      { ...leaf, description: '' },
      descriptionOnly,
    );
    expect(blankDescription.missing).toContain('description');
    expect(blankDescription.missing).not.toContain('acceptance_criteria');

    const criteriaOnly = {
      ...activeProject,
      readiness_policy: {
        mode: 'strict' as const,
        require_description: false,
        require_acceptance_criteria: true,
      },
    };
    const blankCriteria = readiness(
      { ...leaf, acceptance_criteria: '' },
      criteriaOnly,
    );
    expect(blankCriteria.missing).toContain('acceptance_criteria');
    expect(blankCriteria.missing).not.toContain('description');

    const neither = {
      ...activeProject,
      readiness_policy: {
        mode: 'strict' as const,
        require_description: false,
        require_acceptance_criteria: false,
      },
    };
    expect(
      readiness({ ...leaf, description: '', acceptance_criteria: '' }, neither)
        .ready_for_handoff,
    ).toBe(true);
  });

  it('uses the exact ECMAScript whitespace set for both requirements', () => {
    const strict = {
      ...activeProject,
      readiness_policy: {
        mode: 'strict' as const,
        require_description: true,
        require_acceptance_criteria: true,
      },
    };
    const whitespace = [
      '',
      ' ',
      '\t',
      '\n',
      '\r',
      '\u000b',
      '\u000c',
      '\u00a0',
      '\u1680',
      '\u2003',
      '\u2028',
      '\u2029',
      '\u202f',
      '\u205f',
      '\u3000',
      '\ufeff',
    ];
    const substantive = ['\u0085', '\u200b', 'a', '\u{1f600}'];
    for (const value of whitespace) {
      expect(
        readiness(
          { ...leaf, description: value, acceptance_criteria: value },
          strict,
        ).ready_for_handoff,
      ).toBe(false);
    }
    for (const value of substantive) {
      expect(
        readiness(
          { ...leaf, description: value, acceptance_criteria: value },
          strict,
        ).ready_for_handoff,
      ).toBe(true);
    }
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
  const strictPolicy = {
    mode: 'strict' as const,
    require_description: true,
    require_acceptance_criteria: false,
  };

  it('rejects an unready task in strict mode without inserting a claim', async () => {
    const state = makeState(
      { readiness_policy: strictPolicy },
      {
        description: '',
        lifecycle: 'open',
        project_readiness_policy: strictPolicy,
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

  it('rejects only the requirement the policy enables', async () => {
    const cases = [
      {
        policy: {
          mode: 'strict' as const,
          require_description: true,
          require_acceptance_criteria: false,
        },
        blank: 'description',
      },
      {
        policy: {
          mode: 'strict' as const,
          require_description: false,
          require_acceptance_criteria: true,
        },
        blank: 'acceptance_criteria',
      },
    ];
    for (const { policy, blank } of cases) {
      const state = makeState(
        { readiness_policy: policy },
        {
          [blank]: '',
          lifecycle: 'open',
          project_readiness_policy: policy,
        },
      );
      const promise = claimTask(
        readinessPool(state),
        owner,
        taskId,
        1,
        `claim-${blank}`,
        {},
      );
      await expect(promise).rejects.toMatchObject({
        code: 'not_ready_for_handoff',
      });
      expect(
        state.queries.some((query) =>
          query.sql.startsWith('INSERT INTO public.claims'),
        ),
      ).toBe(false);
    }
  });

  it('treats ECMAScript whitespace as blank and substantive characters as present', async () => {
    const blank = [' ', '\t', '\n', '\u00a0', '\ufeff', '\u2003', '\u2028'];
    for (const description of blank) {
      const state = makeState(
        { readiness_policy: strictPolicy },
        {
          description,
          lifecycle: 'open',
          project_readiness_policy: strictPolicy,
        },
      );
      await expect(
        claimTask(
          readinessPool(state),
          owner,
          taskId,
          1,
          `claim-blank-${description.codePointAt(0)}`,
          {},
        ),
      ).rejects.toMatchObject({ code: 'not_ready_for_handoff' });
    }
    const substantive = ['\u0085', '\u200b', 'a', '\u{1f600}'];
    for (const description of substantive) {
      const state = makeState(
        { readiness_policy: strictPolicy },
        {
          description,
          lifecycle: 'open',
          project_readiness_policy: strictPolicy,
        },
      );
      const result = await claimTask(
        readinessPool(state),
        owner,
        taskId,
        1,
        `claim-present-${description.codePointAt(0)}`,
        {},
      );
      expect(result.value).toMatchObject({ id: taskId });
      expect(
        state.queries.some((query) =>
          query.sql.startsWith('INSERT INTO public.claims'),
        ),
      ).toBe(true);
    }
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
