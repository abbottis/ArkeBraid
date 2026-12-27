import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import { listTaskActivity } from './activity.js';
import { claimTask } from './execution.js';
import { handoffTask } from './questions.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const progressId = '00000000-0000-4000-8000-000000000005';
const generation = '00000000-0000-4000-8000-000000000006';
const acknowledgedHandoffId = '00000000-0000-4000-8000-000000000007';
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

interface HandoffState {
  project: Record<string, unknown>;
  task: Record<string, unknown>;
  progress: Record<string, unknown> | null;
  receiptFound: boolean;
  activity: Record<string, unknown>[];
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

function makeState(
  projectOverrides: Record<string, unknown> = {},
  taskOverrides: Record<string, unknown> = {},
  receiptFound = false,
): HandoffState {
  return {
    project: makeProjectRow(projectOverrides),
    task: makeTaskRow(taskOverrides),
    progress: null,
    receiptFound,
    activity: [],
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
  state: HandoffState,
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

  if (sql.includes('DELETE FROM public.idempotency_records')) return empty;

  if (
    sql.includes(
      'FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation=$3 AND key_hash=$4 FOR UPDATE',
    )
  )
    return empty;

  if (sql.includes('INSERT INTO public.idempotency_records'))
    return { rows: [], rowCount: 1 };

  if (
    sql.includes('SELECT id FROM public.task_progress') &&
    sql.includes("kind='handoff'")
  )
    return state.receiptFound
      ? { rows: [{ id: acknowledgedHandoffId }], rowCount: 1 }
      : empty;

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
      handoff_receipt:
        params[9] === null ? null : JSON.parse(String(params[9])),
      created_at: progressCreatedAt,
    };
    state.progress = row;
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.claims')) {
    const claimGeneration = String(params[0]);
    const acknowledged = params[7] === null ? null : String(params[7]);
    state.task = {
      ...state.task,
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: claimGeneration,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_last_progress_at: null,
      claim_acknowledged_handoff_id: acknowledged,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    };
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.claims SET last_progress_at=$6'))
    return { rows: [], rowCount: 1 };

  if (sql.startsWith("UPDATE public.claims SET state='released'"))
    return { rows: [{ generation: params[3] }], rowCount: 1 };

  if (sql.startsWith('UPDATE public.claims SET state='))
    return { rows: [{ generation: params[3] }], rowCount: 1 };

  if (sql.startsWith('UPDATE public.tasks SET lifecycle='))
    return { rows: [{ id: taskId }], rowCount: 1 };

  if (sql.startsWith('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  if (
    sql.includes("left(a.metadata->>'project_id',37)=$2") &&
    sql.includes('ORDER BY a.created_at DESC NULLS LAST')
  )
    return { rows: state.activity, rowCount: state.activity.length };

  // WP14 context-snapshot capture reads the exact claim this fixture acquired
  // and observes empty bounded sections with no cross-project edge.
  if (sql.includes('SELECT acknowledged_handoff_id FROM public.claims'))
    return {
      rows: [
        {
          acknowledged_handoff_id:
            state.task.claim_acknowledged_handoff_id ?? null,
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

  throw new Error(`Unrouted handoff SQL: ${sql}`);
}

class FakeHandoffClient {
  constructor(private readonly state: HandoffState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function handoffPool(state: HandoffState): Pool {
  return {
    connect: async () => new FakeHandoffClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const receipt = {
  summary: 'Done step 1',
  open_items: ['Check edge case'],
  blockers: [],
  suggested_next_actor_id: null,
};

describe('handoffTask receipts', () => {
  it('persists the serialized receipt and keeps authored text out of audit metadata', async () => {
    const state = makeState({}, claimedTask());

    const result = await handoffTask(
      handoffPool(state),
      owner,
      taskId,
      1,
      'handoff-receipt-1',
      { generation, note: '', release: false, receipt },
    );

    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_progress'),
    );
    expect(insert).toBeDefined();
    expect(insert?.params[9]).toBe(JSON.stringify(receipt));
    expect(result.value.progress.handoff_receipt).toEqual(receipt);

    const auditInsert = state.queries.find(
      (query) =>
        query.sql.includes('INSERT INTO public.activity_log') &&
        query.params[2] === 'task_handed_off',
    );
    expect(auditInsert).toBeDefined();
    const metadata = JSON.parse(String(auditInsert?.params[4])) as Record<
      string,
      unknown
    >;
    expect(metadata).toMatchObject({ has_receipt: true });
    expect(String(auditInsert?.params[4])).not.toContain('Done step 1');
    expect(String(auditInsert?.params[4])).not.toContain('Check edge case');
  });
});

describe('claimTask acknowledged handoff', () => {
  it('rejects an unknown handoff receipt without inserting a claim', async () => {
    const state = makeState();

    const promise = claimTask(
      handoffPool(state),
      owner,
      taskId,
      1,
      'claim-unknown-handoff-1',
      { acknowledged_handoff_id: acknowledgedHandoffId },
    );

    await expect(promise).rejects.toBeInstanceOf(DomainError);
    await expect(promise).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('INSERT INTO public.claims'),
      ),
    ).toBe(false);
  });

  it('stores the acknowledged handoff on the claim, audit and active claim', async () => {
    const state = makeState({}, {}, true);

    const result = await claimTask(
      handoffPool(state),
      owner,
      taskId,
      1,
      'claim-known-handoff-1',
      { acknowledged_handoff_id: acknowledgedHandoffId },
    );

    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.claims'),
    );
    expect(insert).toBeDefined();
    expect(insert?.params[7]).toBe(acknowledgedHandoffId);

    const auditInsert = state.queries.find(
      (query) =>
        query.sql.includes('INSERT INTO public.activity_log') &&
        query.params[2] === 'task_claimed',
    );
    expect(auditInsert).toBeDefined();
    expect(JSON.parse(String(auditInsert?.params[4]))).toMatchObject({
      acknowledged_handoff_id: acknowledgedHandoffId,
    });

    expect(result.value.active_claim).not.toBeNull();
    expect(result.value.active_claim?.acknowledged_handoff_id).toBe(
      acknowledgedHandoffId,
    );
  });
});

describe('listTaskActivity', () => {
  it('returns the task timeline with a cursor when more rows exist', async () => {
    const state = makeState();
    state.activity = [1, 2, 3].map((index) => ({
      id: `00000000-0000-4000-8000-00000000001${index}`,
      project_id: projectId,
      event: 'task_created',
      subject_id: taskId,
      subject_kind: 'task',
      actor: { id: ownerId, kind: 'human', display_name: 'Owner' },
      created_at: `2026-12-16T00:00:0${index}.000Z`,
    }));

    const result = await listTaskActivity(handoffPool(state), owner, taskId, {
      limit: 2,
    });

    expect(result.returned).toBe(2);
    expect(result.activity).toHaveLength(2);
    expect(result.next_cursor).not.toBeNull();

    const query = state.queries.find((entry) =>
      entry.sql.includes("left(a.metadata->>'project_id',37)=$2"),
    );
    expect(query?.params[6]).toBe(3);
  });
});
