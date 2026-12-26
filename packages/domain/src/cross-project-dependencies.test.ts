import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  DomainError,
  lockProjects,
  projectLockKey,
  type Actor,
} from './context.js';
import { addTaskDependency, listTaskDependencies } from './dependencies.js';
import { exportProject } from './portability-export.js';
import { bumpDependentTasks } from './readiness.js';

const workspaceId = '10000000-0000-4000-a000-00000000ac01';
const ownerId = '10000001-0000-4001-a001-00000001ac02';
// Ascending UUID order: projectA < projectB < projectC.
const projectA = '10000010-0000-4100-a010-00000010ac03';
const projectB = '20000020-0000-4200-a020-00000020ac04';
const projectC = '50000050-0000-4500-a050-00000050ac05';
const dependentTaskId = '30000030-0000-4300-a030-00000030ac06';
const prerequisiteTaskId = '40000040-0000-4400-a040-00000040ac07';
const externalPrerequisiteId = '60000060-0000-4600-a060-00000060ac08';
const localDependentId = '70000070-0000-4700-a070-00000070ac09';
const sameProjectPrerequisiteId = '80000080-0000-4800-a080-00000080ac0a';
const sameProjectDependentId = '90000090-0000-4900-a090-00000090ac0b';

const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';
const dependencyKey = 'cross-project-dependency-1';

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

interface FakeState {
  projects: Map<string, Record<string, unknown>>;
  tasks: Map<string, Record<string, unknown>>;
  listDependencyRows: Record<string, unknown>[];
  exportDependencyRows: Record<string, unknown>[];
  dependencyTargets: Record<string, unknown>[];
  cycleDetected: boolean;
  waitCycleDetected: boolean;
  labels: Record<string, unknown>[];
  ideas: Record<string, unknown>[];
  exportTasks: Record<string, unknown>[];
  manualBlockers: Record<string, unknown>[];
  taskCompletions: Record<string, unknown>[];
  questions: Record<string, unknown>[];
  answerRevisions: Record<string, unknown>[];
  questionEvents: Record<string, unknown>[];
  taskProgress: Record<string, unknown>[];
  comments: Record<string, unknown>[];
  externalLinks: Record<string, unknown>[];
  participants: Record<string, unknown>[];
  queries: RecordedQuery[];
}

function makeState(): FakeState {
  return {
    projects: new Map(),
    tasks: new Map(),
    listDependencyRows: [],
    exportDependencyRows: [],
    dependencyTargets: [],
    cycleDetected: false,
    waitCycleDetected: false,
    labels: [],
    ideas: [],
    exportTasks: [],
    manualBlockers: [],
    taskCompletions: [],
    questions: [],
    answerRevisions: [],
    questionEvents: [],
    taskProgress: [],
    comments: [],
    externalLinks: [],
    participants: [],
    queries: [],
  };
}

function makeProjectRow(
  id: string,
  status: 'active' | 'paused' | 'archived',
): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    name: 'Fixture project',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    status,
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
  id: string,
  projectId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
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
    claim_acknowledged_handoff_id: null,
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

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function result(rows: Record<string, unknown>[]): QueryResult {
  return { rows, rowCount: rows.length };
}

function route(
  state: FakeState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push({ sql, params });
  const empty: QueryResult = { rows: [], rowCount: 0 };

  if (
    sql === 'BEGIN' ||
    sql.startsWith('BEGIN ') ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.startsWith('WITH expired AS')) return empty;
  // WP09 slice 2: no fixture here has a pending review, so the scoped fence
  // always resolves to "no pending request".
  if (sql.includes('FROM public.task_review_pending')) return empty;

  if (sql.startsWith('SELECT project_id FROM public.tasks')) {
    const task = state.tasks.get(String(params[1]));
    return task === undefined
      ? empty
      : result([{ project_id: task.project_id }]);
  }

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  )
    return result([{ id: ownerId }]);
  if (sql.includes('SELECT kind, status FROM public.principals'))
    return result([{ kind: 'human', status: 'active' }]);
  if (sql.includes('SELECT role FROM public.memberships'))
    return result([{ role: 'owner' }]);
  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return result([{ session_hash: sessionHash }]);
  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return result([{ id: ownerId }]);

  // The task projection also contains `FROM public.projects AS p`, so it must
  // be routed before the project selector.
  if (sql.includes('FROM public.tasks AS t JOIN public.projects AS p')) {
    const task = state.tasks.get(String(params[2]));
    return task === undefined ? empty : result([task]);
  }

  if (sql.startsWith('WITH RECURSIVE reached'))
    return state.cycleDetected ? result([{ one: 1 }]) : empty;
  if (sql.startsWith('WITH RECURSIVE unfinished_tasks'))
    return state.waitCycleDetected ? result([{ one: 'wait-cycle' }]) : empty;

  if (sql.includes('AS project_status')) return result(state.dependencyTargets);

  if (sql.includes('INSERT INTO public.task_dependencies'))
    return { rows: [], rowCount: 1 };
  if (sql.includes('DELETE FROM public.task_dependencies'))
    return { rows: [], rowCount: 1 };
  if (sql.includes('UPDATE public.tasks SET version=version+1'))
    return { rows: [], rowCount: (params[2] as readonly unknown[]).length };
  if (sql.includes('INSERT INTO public.activity_log')) return empty;
  if (sql.includes('idempotency_records')) return empty;

  if (sql === 'SELECT clock_timestamp() AS now')
    return result([{ now: instant }]);

  if (sql.includes('FROM public.project_labels')) return result(state.labels);
  if (sql.includes('FROM public.ideas i')) return result(state.ideas);
  if (sql.includes('FROM public.tasks t LEFT JOIN'))
    return result(state.exportTasks);
  if (sql.includes('peer_accessible')) return result(state.listDependencyRows);
  if (
    sql.includes('FROM public.task_dependencies d') &&
    sql.includes('prerequisite_project_id')
  )
    return result(state.exportDependencyRows);
  if (sql.includes('id = ANY($2::uuid[])')) return result(state.participants);
  if (sql.includes('FROM public.manual_blockers'))
    return result(state.manualBlockers);
  if (sql.includes('FROM public.task_completions'))
    return result(state.taskCompletions);
  if (sql.includes('FROM public.questions')) return result(state.questions);
  if (sql.includes('FROM public.answer_revisions'))
    return result(state.answerRevisions);
  if (sql.includes('FROM public.question_events'))
    return result(state.questionEvents);
  if (sql.includes('FROM public.task_progress'))
    return result(state.taskProgress);
  if (sql.includes('FROM public.comments')) return result(state.comments);
  if (sql.includes('FROM public.task_external_links'))
    return result(state.externalLinks);

  if (sql.includes('FROM public.projects AS p')) {
    const project = state.projects.get(String(params[1]));
    return project === undefined ? empty : result([project]);
  }

  throw new Error(`Unrouted cross-project SQL: ${sql}`);
}

class FakeClient {
  constructor(private readonly state: FakeState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  on(): void {}
  off(): void {}
  release(): void {}
}

function fakePool(state: FakeState): Pool {
  return {
    connect: async () => new FakeClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

function projectLockKeys(state: FakeState): string[] {
  return state.queries
    .filter((query) => query.sql.includes('pg_advisory_xact_lock'))
    .map((query) => String(query.params[0]))
    .filter((key) => key.startsWith('arkebraid:project:'));
}

function versionBumps(state: FakeState): RecordedQuery[] {
  return state.queries.filter((query) =>
    query.sql.startsWith('UPDATE public.tasks SET version=version+1'),
  );
}

function seedActiveProjects(
  state: FakeState,
  dependentProject: string,
  prerequisiteProject: string,
): void {
  state.projects.set(
    dependentProject,
    makeProjectRow(dependentProject, 'active'),
  );
  state.projects.set(
    prerequisiteProject,
    makeProjectRow(prerequisiteProject, 'active'),
  );
  state.tasks.set(
    dependentTaskId,
    makeTaskRow(dependentTaskId, dependentProject),
  );
  state.tasks.set(
    prerequisiteTaskId,
    makeTaskRow(prerequisiteTaskId, prerequisiteProject),
  );
}

describe('canonical multi-project locking', () => {
  it('lockProjects acquires each project lock once in ascending UUID order', async () => {
    const state = makeState();
    const client = new FakeClient(state) as unknown as PoolClient;

    await lockProjects(client, [projectB, projectA, projectB]);

    expect(projectLockKeys(state)).toEqual([
      projectLockKey(projectA),
      projectLockKey(projectB),
    ]);
  });

  it('addTaskDependency locks both projects in ascending order and stores the prerequisite project', async () => {
    const state = makeState();
    seedActiveProjects(state, projectB, projectA);

    await addTaskDependency(
      fakePool(state),
      owner,
      dependentTaskId,
      1,
      dependencyKey,
      { prerequisite_task_id: prerequisiteTaskId, prerequisite_version: 1 },
    );

    expect(projectLockKeys(state)).toEqual([
      projectLockKey(projectA),
      projectLockKey(projectB),
    ]);

    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_dependencies'),
    );
    expect(insert).toBeDefined();
    expect(insert?.params[1]).toBe(projectB);
    expect(insert?.params[2]).toBe(projectA);
    expect(insert?.params[3]).toBe(dependentTaskId);
    expect(insert?.params[4]).toBe(prerequisiteTaskId);
  });
});

describe('workspace-wide cycle detection', () => {
  it('rejects a cross-project cycle with conflict_dependency_cycle', async () => {
    const state = makeState();
    seedActiveProjects(state, projectB, projectA);
    state.cycleDetected = true;

    const promise = addTaskDependency(
      fakePool(state),
      owner,
      dependentTaskId,
      1,
      dependencyKey,
      { prerequisite_task_id: prerequisiteTaskId, prerequisite_version: 1 },
    );

    await expect(promise).rejects.toBeInstanceOf(DomainError);
    await expect(promise).rejects.toMatchObject({
      code: 'conflict_dependency_cycle',
    });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('INSERT INTO public.task_dependencies'),
      ),
    ).toBe(false);
  });
});

describe('archived project immutability', () => {
  it('bumps the dependent but never the archived prerequisite project', async () => {
    const state = makeState();
    state.projects.set(projectB, makeProjectRow(projectB, 'active'));
    state.projects.set(projectA, makeProjectRow(projectA, 'archived'));
    state.tasks.set(dependentTaskId, makeTaskRow(dependentTaskId, projectB));
    state.tasks.set(
      prerequisiteTaskId,
      makeTaskRow(prerequisiteTaskId, projectA),
    );

    await addTaskDependency(
      fakePool(state),
      owner,
      dependentTaskId,
      1,
      dependencyKey,
      { prerequisite_task_id: prerequisiteTaskId, prerequisite_version: 1 },
    );

    const bumps = versionBumps(state);
    expect(
      bumps.some(
        (query) =>
          query.params[1] === projectB &&
          (query.params[2] as readonly unknown[]).includes(dependentTaskId),
      ),
    ).toBe(true);
    expect(bumps.some((query) => query.params[1] === projectA)).toBe(false);
  });

  it('bumpDependentTasks skips archived projects and bumps active and paused ones', async () => {
    const state = makeState();
    state.dependencyTargets = [
      {
        project_id: projectA,
        task_id: prerequisiteTaskId,
        project_status: 'archived',
      },
      {
        project_id: projectB,
        task_id: localDependentId,
        project_status: 'active',
      },
      {
        project_id: projectC,
        task_id: sameProjectDependentId,
        project_status: 'paused',
      },
    ];

    const live = await bumpDependentTasks(
      new FakeClient(state) as unknown as PoolClient,
      owner,
      projectA,
      prerequisiteTaskId,
    );

    expect(live.map((target) => target.project_id)).toEqual([
      projectB,
      projectC,
    ]);
    const bumps = versionBumps(state);
    expect(bumps.map((query) => query.params[1])).toEqual([projectB, projectC]);
    expect(bumps.some((query) => query.params[1] === projectA)).toBe(false);
  });
});

describe('listTaskDependencies read-scoped redaction', () => {
  function seedReadState(): FakeState {
    const state = makeState();
    state.projects.set(projectB, makeProjectRow(projectB, 'active'));
    state.tasks.set(dependentTaskId, makeTaskRow(dependentTaskId, projectB));
    return state;
  }

  it('redacts an inaccessible cross-project peer without leaking its fields', async () => {
    const state = seedReadState();
    state.listDependencyRows = [
      {
        prerequisite_task_id: externalPrerequisiteId,
        dependent_task_id: dependentTaskId,
        cross_project: true,
        peer_accessible: false,
        peer_id: externalPrerequisiteId,
        peer_project_id: projectA,
        peer_number: 42,
        peer_title: 'Secret peer title',
        peer_lifecycle: 'open',
        peer_version: 3,
        peer_trashed: false,
        satisfied: false,
      },
    ];

    const response = await listTaskDependencies(
      fakePool(state),
      owner,
      dependentTaskId,
      { direction: 'prerequisites', limit: 25 },
    );

    expect(response.items).toHaveLength(1);
    const item = response.items[0]!;
    expect(item.cross_project).toBe(true);
    expect(item.task).toEqual({ id: externalPrerequisiteId, redacted: true });

    const serialized = JSON.stringify(item);
    expect(serialized).not.toContain('Secret peer title');
    expect(serialized).not.toContain(projectA);
    expect(serialized).not.toContain('42');
    expect(serialized).not.toContain('"version"');
    expect(serialized).not.toContain('"lifecycle"');
  });

  it('returns the full peer for an accessible cross-project counterpart', async () => {
    const state = seedReadState();
    state.listDependencyRows = [
      {
        prerequisite_task_id: externalPrerequisiteId,
        dependent_task_id: dependentTaskId,
        cross_project: true,
        peer_accessible: true,
        peer_id: externalPrerequisiteId,
        peer_project_id: projectA,
        peer_number: 42,
        peer_title: 'Visible peer title',
        peer_lifecycle: 'open',
        peer_version: 3,
        peer_trashed: false,
        satisfied: true,
      },
    ];

    const response = await listTaskDependencies(
      fakePool(state),
      owner,
      dependentTaskId,
      { direction: 'prerequisites', limit: 25 },
    );

    const item = response.items[0]!;
    expect(item.cross_project).toBe(true);
    expect(item.task).toEqual({
      id: externalPrerequisiteId,
      project_id: projectA,
      number: 42,
      title: 'Visible peer title',
      lifecycle: 'open',
      version: 3,
      trashed: false,
    });
  });
});

describe('project export external dependencies', () => {
  it('separates same-project edges from cross-project external dependencies', async () => {
    const state = makeState();
    state.projects.set(projectB, makeProjectRow(projectB, 'active'));
    state.participants = [
      { id: ownerId, kind: 'human', display_name: 'Fixture Owner' },
    ];
    state.exportDependencyRows = [
      {
        prerequisite_task_id: sameProjectPrerequisiteId,
        dependent_task_id: sameProjectDependentId,
        prerequisite_project_id: projectB,
        created_by_id: ownerId,
        created_at: instant,
        satisfied: true,
      },
      {
        prerequisite_task_id: externalPrerequisiteId,
        dependent_task_id: localDependentId,
        prerequisite_project_id: projectA,
        created_by_id: ownerId,
        created_at: instant,
        satisfied: false,
      },
    ];

    const exported = await exportProject(fakePool(state), owner, projectB);

    expect(exported.dependencies).toEqual([
      {
        prerequisite_task_id: sameProjectPrerequisiteId,
        dependent_task_id: sameProjectDependentId,
        created_by_id: ownerId,
        created_at: instant,
      },
    ]);
    expect(exported.external_dependencies).toEqual([
      {
        direction: 'prerequisite',
        local_task_id: localDependentId,
        external_project_ref: projectA,
        external_task_ref: externalPrerequisiteId,
        satisfied: false,
      },
    ]);
  });
});
