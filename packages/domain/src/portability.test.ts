import { describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import type { ProjectExport } from '@arkebraid/contracts';
import {
  deterministicUuid,
  emptyImportCounts,
  importProjectCreate,
  importProjectMerge,
  sortTasksTopologically,
} from './portability-import.js';
import { type Actor } from './context.js';

const instant = '2026-11-16T17:00:00.000Z';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const participantId = '00000000-0000-4000-8000-000000000006';
const labelId = '00000000-0000-4000-8000-000000000007';
const rootTaskId = '00000000-0000-4000-8000-000000000008';
const childTaskId = '00000000-0000-4000-8000-000000000009';
const questionId = '00000000-0000-4000-8000-00000000000a';
const commentId = '00000000-0000-4000-8000-00000000000b';
const existingLabelId = '00000000-0000-4000-8000-00000000000c';
const existingTaskId = '00000000-0000-4000-8000-00000000000d';
const mergeTaskId = '00000000-0000-4000-8000-00000000000e';
const mergeQuestionId = '00000000-0000-4000-8000-00000000000f';
const mergeCommentId = '00000000-0000-4000-8000-000000000010';
const artifactReferenceId = '00000000-0000-4000-8000-000000000030';
const topoRootId = '00000000-0000-4000-8000-000000000020';
const topoChildId = '00000000-0000-4000-8000-000000000021';
const topoSiblingId = '00000000-0000-4000-8000-000000000022';
const topoGrandchildId = '00000000-0000-4000-8000-000000000023';

const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const key = 'import-key-0001';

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

const agent: Actor = {
  workspaceId,
  principalId: agentId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

type Task = ProjectExport['tasks'][number];

function makeTask(id: string, parentId: string | null, number: number): Task {
  return {
    id,
    number,
    title: `Task ${number}`,
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    priority: 'normal',
    position: 0,
    due_date: null,
    pull_enabled: false,
    parent_id: parentId,
    origin_idea_id: null,
    assignee_id: null,
    created_by_id: participantId,
    label_ids: [],
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
  };
}

function makeQuestion(
  id: string,
  taskId: string,
): ProjectExport['questions'][number] {
  return {
    id,
    task_id: taskId,
    requester_id: participantId,
    addressee_id: participantId,
    text: 'Is the scope final?',
    choices: ['yes', 'no'],
    blocking: false,
    state: 'open',
    version: 1,
    answer_revision: 0,
    created_at: instant,
    updated_at: instant,
  };
}

function makeComment(
  id: string,
  taskId: string,
): ProjectExport['comments'][number] {
  return {
    id,
    task_id: taskId,
    question_id: null,
    author_id: participantId,
    text: 'A comment',
    created_at: instant,
  };
}

function makeBundle(): ProjectExport {
  return {
    format: 'arkebraid.project.export',
    schema_version: 1,
    exported_at: instant,
    project: {
      id: projectId,
      name: 'Exported project',
      description: 'description',
      objective: 'objective',
      working_rules: 'rules',
      status: 'active',
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      created_at: instant,
      updated_at: instant,
    },
    participants: [{ id: participantId, kind: 'human', display_name: 'Ada' }],
    labels: [
      {
        id: labelId,
        name: 'bug',
        color: 'red',
        description: '',
        created_at: instant,
        updated_at: instant,
      },
    ],
    ideas: [],
    tasks: [
      makeTask(rootTaskId, null, 1),
      makeTask(childTaskId, rootTaskId, 2),
    ],
    dependencies: [
      {
        prerequisite_task_id: rootTaskId,
        dependent_task_id: childTaskId,
        created_by_id: participantId,
        created_at: instant,
      },
    ],
    external_dependencies: [
      {
        direction: 'prerequisite',
        local_task_id: rootTaskId,
        external_project_ref: null,
        external_task_ref: null,
        satisfied: false,
      },
    ],
    manual_blockers: [],
    task_completions: [],
    questions: [makeQuestion(questionId, childTaskId)],
    answer_revisions: [],
    question_events: [],
    task_progress: [],
    comments: [makeComment(commentId, childTaskId)],
    external_links: [],
  };
}

function makeMergeBundle(): ProjectExport {
  return {
    ...makeBundle(),
    tasks: [makeTask(mergeTaskId, null, 7)],
    dependencies: [],
    external_dependencies: [],
    questions: [makeQuestion(mergeQuestionId, mergeTaskId)],
    comments: [makeComment(mergeCommentId, mergeTaskId)],
  };
}

function cyclicBundle(): ProjectExport {
  const bundle = makeBundle();
  const root = bundle.tasks[0];
  const child = bundle.tasks[1];
  if (root === undefined || child === undefined) throw new Error('fixture');
  return {
    ...bundle,
    tasks: [
      { ...root, parent_id: child.id },
      { ...child, parent_id: root.id },
    ],
  };
}

function makeArtifactReferenceRow(
  taskId: string,
): Record<string, unknown> {
  return {
    id: artifactReferenceId,
    task_id: taskId,
    progress_id: null,
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '99',
    url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: participantId,
    created_at: instant,
  };
}

function makeV3Bundle(): ProjectExport {
  const base = makeBundle() as unknown as Record<string, unknown>;
  delete base.external_links;
  return {
    ...base,
    schema_version: 3,
    decisions: [],
    decision_revisions: [],
    decision_revision_links: [],
    decision_events: [],
    artifact_references: [makeArtifactReferenceRow(rootTaskId)],
  } as unknown as ProjectExport;
}

interface FakeState {
  members: string[];
  principals: { id: string; kind: 'human' | 'agent'; status: string }[];
  memberships: { principalId: string; role: 'owner' | 'member' }[];
  credentials: {
    id: string;
    principalId: string;
    kind: 'password' | 'api_token';
    version: number;
    secretHash: string | null;
  }[];
  sessions: {
    sessionHash: string;
    principalId: string;
    credentialVersion: number;
    generation: string;
  }[];
  project: Record<string, unknown>;
  labels: { id: string; name_key: string }[];
  ideas: { id: string }[];
  tasks: { id: string; number: number }[];
  dependencies: { prerequisite: string; dependent: string }[];
  blockers: { id: string; task_id: string; active: boolean }[];
  completions: { id: string }[];
  questions: { id: string }[];
  revisions: { id: string; question_id: string; revision: number }[];
  events: { id: string; question_id: string; question_version: number }[];
  progress: { id: string }[];
  comments: { id: string }[];
  externalLinks: {
    id: string;
    task_id: string;
    provider: string;
    kind: string;
    repo_owner: string;
    repo_name: string;
    external_ref: string;
    url?: string;
  }[];
  nextTaskNumber: number;
  queries: string[];
}

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

function projectRow(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'Target project',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    status: 'active',
    version: 1,
    created_at: new Date(instant),
    updated_at: new Date(instant),
  };
}

function seedState(): FakeState {
  return {
    members: [ownerId, agentId],
    principals: [
      { id: ownerId, kind: 'human', status: 'active' },
      { id: agentId, kind: 'agent', status: 'active' },
    ],
    memberships: [
      { principalId: ownerId, role: 'owner' },
      { principalId: agentId, role: 'member' },
    ],
    credentials: [
      {
        id: ownerId,
        principalId: ownerId,
        kind: 'password',
        version: 1,
        secretHash: null,
      },
      {
        id: tokenId,
        principalId: agentId,
        kind: 'api_token',
        version: 1,
        secretHash: tokenHash,
      },
    ],
    sessions: [
      {
        sessionHash,
        principalId: ownerId,
        credentialVersion: 1,
        generation: '1',
      },
    ],
    project: projectRow(),
    labels: [{ id: existingLabelId, name_key: 'bug' }],
    ideas: [],
    tasks: [{ id: existingTaskId, number: 7 }],
    dependencies: [],
    blockers: [],
    completions: [],
    questions: [{ id: mergeQuestionId }],
    revisions: [],
    events: [],
    progress: [],
    comments: [],
    externalLinks: [],
    nextTaskNumber: 100,
    queries: [],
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
  state.queries.push(sql);
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql.startsWith('BEGIN') ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('SELECT now()') || sql.includes('clock_timestamp() AS now'))
    return result([{ now: new Date(instant).toISOString() }]);

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === params[2],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes(
      "kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes(
      "kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL AND expires_at > clock_timestamp()",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[3] &&
        entry.principalId === params[1] &&
        entry.credentialVersion === params[2] &&
        entry.generation === params[4],
    );
    return row === undefined ? empty : result([{ id: row.sessionHash }]);
  }
  if (sql.includes('SELECT kind, status FROM public.principals')) {
    const row = state.principals.find((entry) => entry.id === params[1]);
    return row === undefined
      ? empty
      : result([{ kind: row.kind, status: row.status }]);
  }
  if (sql.includes('FROM public.principals')) return empty;
  if (sql.includes('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) => entry.principalId === params[1],
    );
    return row === undefined ? empty : result([{ role: row.role }]);
  }
  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find((entry) => entry.sessionHash === params[0]);
    return row === undefined
      ? empty
      : result([{ session_hash: row.sessionHash }]);
  }
  if (sql.includes('FROM public.projects AS p')) {
    return result([state.project]);
  }
  if (sql.includes('SELECT principal_id FROM public.memberships')) {
    return result(state.members.map((id) => ({ principal_id: id })));
  }
  if (sql.includes('FROM public.projects WHERE workspace_id=$1 AND id=$2')) {
    return result([{ next_task_number: state.nextTaskNumber }]);
  }
  if (sql.includes('FROM public.project_labels')) return result(state.labels);
  if (sql.includes('FROM public.ideas')) return result(state.ideas);
  if (sql.includes('FROM public.task_dependencies'))
    return result(state.dependencies);
  if (sql.includes('FROM public.manual_blockers'))
    return result(state.blockers);
  if (sql.includes('FROM public.task_completions'))
    return result(state.completions);
  if (sql.includes('FROM public.questions')) return result(state.questions);
  if (sql.includes('FROM public.answer_revisions'))
    return result(state.revisions);
  if (sql.includes('FROM public.question_events')) return result(state.events);
  if (sql.includes('FROM public.task_progress')) return result(state.progress);
  if (sql.includes('FROM public.comments')) return result(state.comments);
  if (sql.includes('FROM public.task_external_links'))
    return result(state.externalLinks);
  if (sql.includes('FROM public.decisions')) return empty;
  if (sql.includes('FROM public.decision_revisions')) return empty;
  if (sql.includes('FROM public.decision_revision_links')) return empty;
  if (sql.includes('FROM public.decision_events')) return empty;
  if (sql.includes('FROM public.tasks'))
    return result(state.tasks);
  throw new Error(`Unrouted SQL: ${sql}`);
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

function writes(state: FakeState): string[] {
  return state.queries.filter((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql));
}

describe('deterministicUuid', () => {
  it('derives the identical RFC-4122 v4 UUID for the same seed', () => {
    const first = deterministicUuid('project:task:1');
    const second = deterministicUuid('project:task:1');
    expect(first).toBe(second);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('derives distinct UUIDs for distinct seeds', () => {
    const ids = new Set([
      deterministicUuid('seed-a'),
      deterministicUuid('seed-b'),
      deterministicUuid('seed-c'),
    ]);
    expect(ids.size).toBe(3);
  });
});

describe('sortTasksTopologically', () => {
  it('places children after their parents while keeping sibling order', () => {
    const root = makeTask(topoRootId, null, 1);
    const child = makeTask(topoChildId, topoRootId, 2);
    const sibling = makeTask(topoSiblingId, topoRootId, 3);
    const grandchild = makeTask(topoGrandchildId, topoChildId, 4);
    const sorted = sortTasksTopologically([grandchild, sibling, child, root]);
    expect(sorted.map((task) => task.id)).toEqual([
      topoRootId,
      topoSiblingId,
      topoChildId,
      topoGrandchildId,
    ]);
  });
});

describe('emptyImportCounts', () => {
  it('starts every one of the twelve counters at zero', () => {
    const counts = emptyImportCounts();
    expect(Object.keys(counts)).toHaveLength(12);
    expect(counts).toEqual({
      labels: 0,
      ideas: 0,
      tasks: 0,
      dependencies: 0,
      manual_blockers: 0,
      task_completions: 0,
      questions: 0,
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 0,
      external_links: 0,
    });
  });
});

describe('importProjectCreate', () => {
  it('rejects a cyclic bundle before opening a database connection', async () => {
    let connected = false;
    const pool = {
      connect: async () => {
        connected = true;
        throw new Error('connect must not be called');
      },
      query: async () => {
        connected = true;
        throw new Error('query must not be called');
      },
    } as unknown as Pool;

    await expect(
      importProjectCreate(pool, owner, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: cyclicBundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'validation_failed' });
    expect(connected).toBe(false);
  });

  it('rejects a non-owner agent API-token actor with forbidden', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), agent, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: makeBundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'forbidden' });
  });

  it('previews create_new without any write query', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      bundle: makeBundle(),
    });

    expect(outcome.replayed).toBe(false);
    expect(outcome.value.strategy).toBe('create_new');
    expect(outcome.value.dry_run).toBe(true);
    expect(outcome.value.project_id).toBeNull();
    expect(outcome.value.created).toEqual({
      labels: 1,
      ideas: 0,
      tasks: 2,
      dependencies: 1,
      manual_blockers: 0,
      task_completions: 0,
      questions: 1,
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 1,
      external_links: 0,
    });
    expect(outcome.value.skipped).toEqual(emptyImportCounts());
    expect(outcome.value.appended_history).toEqual({
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 0,
    });
    expect(outcome.value.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unmapped participant'),
        expect.stringContaining('External dependency'),
      ]),
    );
    expect(writes(state)).toEqual([]);
  });

  it('imports a V3 bundle with artifact references only, no legacy link collection', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      restore_decisions: true,
      bundle: makeV3Bundle(),
    });

    const value = outcome.value as Extract<
      typeof outcome.value,
      { schema_version: 3 }
    >;
    expect(value.schema_version).toBe(3);
    expect(value.created.external_links).toBe(0);
    expect(value.created.artifact_references).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('requires restore_decisions for a V3 bundle', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: makeV3Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects a non-owner agent API-token actor for V3 with forbidden', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), agent, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle: makeV3Bundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'forbidden' });
  });
});


describe('importProjectMerge', () => {
  it('previews merge_append_only without writes, skipping matches and appending the new comment', async () => {
    const state = seedState();
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        bundle: makeMergeBundle(),
      },
    );

    expect(outcome.replayed).toBe(false);
    expect(outcome.value.strategy).toBe('merge_append_only');
    expect(outcome.value.dry_run).toBe(true);
    expect(outcome.value.project_id).toBe(projectId);
    expect(outcome.value.created).toEqual(emptyImportCounts());
    expect(outcome.value.skipped).toEqual({
      ...emptyImportCounts(),
      labels: 1,
      tasks: 1,
      questions: 1,
    });
    expect(outcome.value.appended_history).toEqual({
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 1,
    });
    expect(writes(state)).toEqual([]);
  });
});
