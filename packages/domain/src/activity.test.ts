import type { Pool, PoolClient } from 'pg';
import {
  activityEventSchema,
  evidenceActivityEventSchema,
} from '@arkebraid/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import { listProjectActivity, listTaskActivity } from './activity.js';
import { encode, fingerprint } from './pagination.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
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

interface ActivityState {
  rows: Record<string, unknown>[];
  queries: RecordedQuery[];
}

const empty: QueryResult = { rows: [], rowCount: 0 };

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
    acceptance_criteria: 'It works',
    lifecycle: 'open',
    assignee_id: null,
    pull_enabled: false,
    priority: 'normal',
    position: 7,
    parent_id: null,
    origin_idea_id: null,
    due_date: null,
    version: 5,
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

function activityRow(event: string): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    project_id: projectId,
    event,
    subject_id: taskId,
    subject_kind: 'task',
    actor: { id: ownerId, kind: 'human', display_name: 'Fixture owner' },
    created_at: instant,
  };
}

function route(state: ActivityState, sql: string, params: readonly unknown[]) {
  state.queries.push({ sql, params });
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET ')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (
    sql ===
    'SELECT project_id FROM public.tasks WHERE workspace_id=$1 AND id=$2'
  )
    return { rows: [{ project_id: projectId }], rowCount: 1 };
  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return { rows: [{ id: ownerId }], rowCount: 1 };
  if (sql.includes('FROM public.auth_accounts'))
    return { rows: [{ id: ownerId }], rowCount: 1 };
  if (sql.includes('SELECT kind, status FROM public.principals'))
    return { rows: [{ kind: 'human', status: 'active' }], rowCount: 1 };
  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: 'owner' }], rowCount: 1 };
  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return { rows: [{ session_hash: sessionHash }], rowCount: 1 };
  if (sql.includes('FROM public.projects AS p'))
    return { rows: [makeProjectRow()], rowCount: 1 };
  if (sql.includes('FROM public.project_access')) return empty;
  if (sql.includes('FROM public.tasks AS t'))
    return { rows: [makeTaskRow()], rowCount: 1 };
  if (sql.includes('FROM public.activity_log a'))
    return { rows: state.rows, rowCount: state.rows.length };
  throw new Error(`Unrouted activity SQL: ${sql}`);
}

class FakeActivityClient {
  constructor(private readonly state: ActivityState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, sql.replace(/\s+/g, ' ').trim(), params ?? []);
  }

  release(): void {}

  on(): void {}

  off(): void {}
}

function activityPool(state: ActivityState): Pool {
  return {
    connect: async () => new FakeActivityClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, sql.replace(/\s+/g, ' ').trim(), params ?? []),
  } as unknown as Pool;
}

function eventsParam(state: ActivityState): string[] {
  const query = state.queries.find((entry) =>
    entry.sql.includes('FROM public.activity_log a'),
  );
  return [...(query?.params[2] as string[])];
}

describe('listProjectActivity', () => {
  it('keeps the default event set and cursor domain unchanged', async () => {
    const state: ActivityState = {
      rows: [activityRow('task_created')],
      queries: [],
    };
    const result = await listProjectActivity(
      activityPool(state),
      owner,
      projectId,
      { limit: 5 },
    );

    expect(result.activity).toHaveLength(1);
    expect(eventsParam(state)).toEqual([...activityEventSchema.options]);
    expect(eventsParam(state)).not.toContain('task_evidence_recorded');
    expect(result.next_cursor).toBeNull();
  });

  it('opts into the evidence projection with a separate cursor domain', async () => {
    const state: ActivityState = {
      rows: [activityRow('task_created')],
      queries: [],
    };
    const result = await listProjectActivity(
      activityPool(state),
      owner,
      projectId,
      { limit: 5, evidence: true },
    );

    expect(result.activity).toHaveLength(1);
    const selected = eventsParam(state);
    expect(selected).toEqual([
      ...activityEventSchema.options,
      ...evidenceActivityEventSchema.options,
    ]);
    expect(selected).toContain('task_evidence_observed');
  });

  it('rejects a cursor minted for the other projection', async () => {
    const state: ActivityState = { rows: [], queries: [] };
    const evidenceBound = fingerprint(
      owner,
      projectId,
      'project-activity',
      'evidence',
    );
    const cursor = encode({
      f: evidenceBound,
      id: taskId,
      at: instant,
    });

    await expect(
      listProjectActivity(activityPool(state), owner, projectId, {
        limit: 5,
        cursor,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('accepts the string form of the opt-in flag on the HTTP query', async () => {
    const state: ActivityState = { rows: [], queries: [] };
    await listProjectActivity(activityPool(state), owner, projectId, {
      limit: 5,
      evidence: 'true',
    });
    expect(eventsParam(state)).toContain('task_submission_recorded');
  });
});

describe('listTaskActivity', () => {
  it('keeps the default event set and accepts the evidence opt-in', async () => {
    const state: ActivityState = {
      rows: [activityRow('task_created')],
      queries: [],
    };
    const result = await listTaskActivity(activityPool(state), owner, taskId, {
      limit: 5,
    });

    expect(result.activity).toHaveLength(1);
    expect(eventsParam(state)).toEqual([...activityEventSchema.options]);

    const opted: ActivityState = { rows: [], queries: [] };
    await listTaskActivity(activityPool(opted), owner, taskId, {
      limit: 5,
      evidence: true,
    });
    expect(eventsParam(opted)).toContain('task_evidence_verified');
  });
});
