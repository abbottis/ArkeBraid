import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import {
  createMilestone,
  getMilestone,
  getTaskMilestone,
  listMilestones,
  setMilestoneArchived,
  setTaskMilestone,
  updateMilestone,
} from './milestones.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';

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
  principalId: '00000000-0000-4000-8000-0000000000aa',
  proof: {
    kind: 'api_token',
    tokenId: '00000000-0000-4000-8000-0000000000ab',
    tokenHash: 'b'.repeat(64),
  },
};

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface StoredIdempotency {
  request_hash: string;
  response: unknown;
  project_id: string | null;
  resource_id: string;
  response_status: number;
}

interface FakeState {
  project: Record<string, unknown>;
  tasks: Record<string, unknown>[];
  milestones: Record<string, unknown>[];
  links: Record<string, unknown>[];
  idempotency: Map<string, StoredIdempotency>;
  activity: Array<{ event: string; subject: string; metadata: unknown }>;
  access: 'read' | 'write' | null;
  principalKind: 'human' | 'agent';
  membershipRole: 'owner' | 'member';
  sessionRevoked: boolean;
  archivedProject: boolean;
  projectMissing: boolean;
  nextMilestoneId: number;
}

function makeProject(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'ArkeBraid',
    description: 'A project',
    objective: 'Ship it',
    working_rules: 'Be careful',
    repo_url: null,
    repo_default_branch: null,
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

function fullTask(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    project_id: projectId,
    number: 1,
    title: `Task ${id}`,
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    parent_id: null,
    origin_idea_id: null,
    child_count: 0,
    open_child_count: 0,
    assignee_id: null,
    pull_enabled: false,
    priority: 'normal',
    position: 0,
    due_date: null,
    version: 1,
    created_by_id: ownerId,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    external_link_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    trashed_at: null,
    assignee_name: null,
    assignee_kind: null,
    claim_generation: null,
    claim_principal_id: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    claim_acquired_at: null,
    claim_last_progress_at: null,
    claim_acknowledged_handoff_id: null,
    completion_id: null,
    completion_generation: null,
    completion_author_id: null,
    completion_result: null,
    completion_created_at: null,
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

function milestone(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    project_id: projectId,
    name: `Milestone ${id}`,
    description: '',
    target_date: null,
    state: 'active',
    version: 1,
    created_by_id: ownerId,
    created_at: instant,
    updated_at: instant,
    archived_at: null,
    archived_by_id: null,
    cursor_created_at: instant.replace('Z', '000000Z'),
    ...overrides,
  };
}

function seed(): FakeState {
  return {
    project: makeProject(),
    tasks: [],
    milestones: [],
    links: [],
    idempotency: new Map(),
    activity: [],
    access: 'write',
    principalKind: 'human',
    membershipRole: 'owner',
    sessionRevoked: false,
    archivedProject: false,
    projectMissing: false,
    nextMilestoneId: 100,
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function generatedId(state: FakeState): string {
  state.nextMilestoneId += 1;
  return `00000000-0000-4000-8000-${String(state.nextMilestoneId).padStart(12, '0')}`;
}

const empty: QueryResult = { rows: [], rowCount: 0 };

function route(
  state: FakeState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('DELETE FROM public.idempotency_records AS r USING expired'))
    return empty;

  // --- fence / proof ---
  if (sql.includes("kind = 'api_token'"))
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: params[0] }], rowCount: 1 };
  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  )
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: ownerId }], rowCount: 1 };
  if (sql.includes('SELECT kind, status FROM public.principals'))
    return {
      rows: [{ kind: state.principalKind, status: 'active' }],
      rowCount: 1,
    };
  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: state.membershipRole }], rowCount: 1 };
  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return state.sessionRevoked
      ? empty
      : { rows: [{ session_hash: sessionHash }], rowCount: 1 };
  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: ownerId }], rowCount: 1 };

  // --- project scope ---
  if (sql.includes('FROM public.projects AS p')) {
    if (state.projectMissing || String(params[1]) !== projectId) return empty;
    return {
      rows: [
        {
          ...state.project,
          status: state.archivedProject ? 'archived' : 'active',
        },
      ],
      rowCount: 1,
    };
  }
  if (sql.includes('FROM public.project_access')) {
    if (state.access === null) return empty;
    return {
      rows: [
        {
          level: state.access,
          role: state.access === 'write' ? 'contributor' : 'viewer-test',
          pull_enabled: false,
          preset: null,
        },
      ],
      rowCount: 1,
    };
  }

  // --- idempotency ---
  if (
    sql.includes('DELETE FROM public.idempotency_records WHERE principal_id=$1')
  )
    return empty;
  if (
    sql.includes(
      'FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation=$3 AND key_hash=$4 FOR UPDATE',
    )
  ) {
    const saved = state.idempotency.get(
      `${String(params[2])}:${String(params[3])}`,
    );
    return saved === undefined
      ? empty
      : { rows: [saved as unknown as Record<string, unknown>], rowCount: 1 };
  }
  if (sql.includes('INSERT INTO public.idempotency_records')) {
    state.idempotency.set(`${String(params[2])}:${String(params[3])}`, {
      request_hash: String(params[4]),
      response: JSON.parse(String(params[8])),
      project_id: params[5] === null ? null : String(params[5]),
      resource_id: String(params[6]),
      response_status: Number(params[7]),
    });
    return empty;
  }

  // --- task read / ETag ---
  if (sql.includes('SELECT project_id FROM public.tasks')) {
    const row = state.tasks.find((entry) => entry.id === params[1]);
    return row === undefined
      ? empty
      : { rows: [{ project_id: row.project_id }], rowCount: 1 };
  }
  if (sql.includes('count(*) FILTER (WHERE t.lifecycle')) {
    const assigned = state.links.filter(
      (link) => link.milestone_id === params[2],
    );
    const live = assigned
      .map((link) => state.tasks.find((task) => task.id === link.task_id))
      .filter(
        (task): task is Record<string, unknown> =>
          task !== undefined && task.trashed_at === null,
      );
    const count = (lifecycle: string) =>
      live.filter((task) => task.lifecycle === lifecycle).length;
    const open = count('open');
    const inProgress = count('in_progress');
    const done = count('done');
    const cancelled = count('cancelled');
    return {
      rows: [
        {
          total: open + inProgress + done,
          open,
          in_progress: inProgress,
          done,
          cancelled,
        },
      ],
      rowCount: 1,
    };
  }
  if (sql.includes('FROM public.tasks AS t')) {
    const row = state.tasks.find(
      (entry) => entry.id === params[2] && entry.trashed_at === null,
    );
    return row === undefined ? empty : { rows: [row], rowCount: 1 };
  }
  if (sql.includes('UPDATE public.tasks SET version = version + 1')) {
    const row = state.tasks.find(
      (entry) =>
        entry.id === params[2] && Number(entry.version) === Number(params[3]),
    );
    if (row === undefined) return empty;
    row.version = Number(row.version) + 1;
    row.updated_at = '2026-12-16T00:00:02.000000Z';
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // --- membership link ---
  if (sql.includes('SELECT milestone_id FROM public.task_milestone_links')) {
    const row = state.links.find((link) => link.task_id === params[2]);
    return row === undefined
      ? empty
      : { rows: [{ milestone_id: row.milestone_id }], rowCount: 1 };
  }
  if (sql.includes('INSERT INTO public.task_milestone_links')) {
    const existing = state.links.findIndex(
      (link) => link.task_id === params[2],
    );
    const row = {
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      milestone_id: params[3],
      created_by_id: params[4],
      created_at: '2026-12-16T00:00:02.000000Z',
    };
    if (existing >= 0) state.links[existing] = row;
    else state.links.push(row);
    return empty;
  }
  if (sql.includes('DELETE FROM public.task_milestone_links')) {
    state.links = state.links.filter((link) => link.task_id !== params[2]);
    return empty;
  }

  // --- milestones ---
  if (sql.includes('INSERT INTO public.project_milestones')) {
    const row = milestone(generatedId(state), {
      name: params[2],
      description: params[3],
      target_date: params[4],
      created_by_id: params[5],
    });
    state.milestones.push(row);
    return { rows: [row], rowCount: 1 };
  }
  if (sql.includes('UPDATE public.project_milestones SET name = $4')) {
    const row = state.milestones.find((entry) => entry.id === params[2]);
    if (row === undefined || Number(row.version) !== Number(params[6]))
      return empty;
    row.name = params[3];
    row.description = params[4];
    row.target_date = params[5];
    row.version = Number(row.version) + 1;
    row.updated_at = '2026-12-16T00:00:02.000000Z';
    return { rows: [row], rowCount: 1 };
  }
  if (sql.includes('UPDATE public.project_milestones SET state = $4')) {
    const row = state.milestones.find((entry) => entry.id === params[2]);
    if (row === undefined || Number(row.version) !== Number(params[6]))
      return empty;
    row.state = params[3];
    row.archived_at = params[4];
    row.archived_by_id = params[5];
    row.version = Number(row.version) + 1;
    row.updated_at = '2026-12-16T00:00:02.000000Z';
    return { rows: [row], rowCount: 1 };
  }
  if (
    sql.includes('FROM public.project_milestones') &&
    sql.includes('ORDER BY created_at DESC NULLS LAST, id DESC NULLS LAST')
  ) {
    const archived = params[2] === true;
    const afterAt = params[3] === null ? null : String(params[3]);
    const afterId = params[4] === null ? null : String(params[4]);
    const limit = Number(params[5]);
    const rows = state.milestones
      .filter((row) => archived || row.state === 'active')
      .filter(
        (row) =>
          afterAt === null ||
          String(row.cursor_created_at) < afterAt ||
          (afterId !== null &&
            String(row.cursor_created_at) === afterAt &&
            String(row.id) < afterId),
      )
      .sort((left, right) => {
        const at = String(right.cursor_created_at).localeCompare(
          String(left.cursor_created_at),
        );
        return at !== 0 ? at : String(right.id).localeCompare(String(left.id));
      })
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }
  if (sql.includes('FROM public.project_milestones')) {
    const row = state.milestones.find(
      (entry) => entry.id === params[2] && entry.project_id === params[1],
    );
    return row === undefined ? empty : { rows: [row], rowCount: 1 };
  }
  if (sql.includes('SELECT state FROM public.project_milestones')) {
    const row = state.milestones.find(
      (entry) => entry.id === params[2] && entry.project_id === params[1],
    );
    return row === undefined
      ? empty
      : { rows: [{ state: row.state }], rowCount: 1 };
  }

  // --- audit ---
  if (sql.includes('INSERT INTO public.activity_log')) {
    state.activity.push({
      event: String(params[2]),
      subject: String(params[3]),
      metadata: JSON.parse(String(params[4])),
    });
    return empty;
  }

  throw new Error(`Unrouted milestone SQL: ${sql}`);
}

class FakeMilestoneClient {
  private snapshot: FakeState | undefined;

  constructor(private readonly state: FakeState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    const normalized = normalize(sql);
    if (normalized === 'BEGIN') {
      const result = await route(this.state, normalized, params ?? []);
      this.snapshot = JSON.parse(JSON.stringify(this.state)) as FakeState;
      this.snapshot.idempotency = new Map(
        [...this.state.idempotency].map(([key, value]) => [key, { ...value }]),
      );
      return result;
    }
    if (normalized === 'ROLLBACK') {
      const result = await route(this.state, normalized, params ?? []);
      if (this.snapshot !== undefined) Object.assign(this.state, this.snapshot);
      return result;
    }
    return route(this.state, normalized, params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function milestonePool(state: FakeState): Pool {
  return {
    connect: async () =>
      new FakeMilestoneClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const milestoneId = '00000000-0000-4000-8000-0000000000b1';
const otherMilestoneId = '00000000-0000-4000-8000-0000000000b2';
const taskId = '00000000-0000-4000-8000-000000000011';
const childTaskId = '00000000-0000-4000-8000-000000000012';
const otherTaskId = '00000000-0000-4000-8000-000000000013';

function scopedState(): FakeState {
  const state = seed();
  state.milestones = [milestone(milestoneId)];
  state.tasks = [fullTask(taskId)];
  return state;
}

describe('milestone create/read/list', () => {
  it('creates a scoped milestone, audits it and replays the same key', async () => {
    const state = scopedState();
    const pool = milestonePool(state);
    const first = await createMilestone(pool, owner, projectId, 'milestone-1', {
      name: 'Launch',
      description: 'First release',
      target_date: '2026-12-31',
    });
    expect(first.replayed).toBe(false);
    expect(first.value.state).toBe('active');
    expect(first.value.target_date).toBe('2026-12-31');
    expect(first.value.version).toBe(1);
    expect(first.value.progress).toEqual({
      total: 0,
      open: 0,
      in_progress: 0,
      done: 0,
      cancelled: 0,
      complete: false,
    });
    expect(state.milestones).toHaveLength(2);
    expect(state.activity).toEqual([
      {
        event: 'milestone_created',
        subject: first.value.id,
        metadata: { project_id: projectId, version: 1 },
      },
    ]);

    const replayed = await createMilestone(
      pool,
      owner,
      projectId,
      'milestone-1',
      {
        name: 'Launch',
        description: 'First release',
        target_date: '2026-12-31',
      },
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.value.id).toBe(first.value.id);
    expect(state.milestones).toHaveLength(2);

    await expect(
      createMilestone(pool, owner, projectId, 'milestone-1', {
        name: 'Different',
        description: '',
        target_date: null,
      }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' });
  });

  it('lists active only by default and archived on request with a bounded cursor', async () => {
    const state = scopedState();
    state.milestones = [
      milestone(milestoneId, {
        cursor_created_at: '2026-12-16T00:00:02.000000Z',
      }),
      milestone(otherMilestoneId, {
        state: 'archived',
        archived_at: instant,
        archived_by_id: ownerId,
        cursor_created_at: '2026-12-16T00:00:01.000000Z',
      }),
    ];
    const pool = milestonePool(state);
    const active = await listMilestones(pool, owner, projectId, {});
    expect(active.milestones.map((row) => row.id)).toEqual([milestoneId]);
    const all = await listMilestones(pool, owner, projectId, {
      archived: true,
    });
    expect(all.milestones).toHaveLength(2);
    const firstPage = await listMilestones(pool, owner, projectId, {
      archived: true,
      limit: 1,
    });
    expect(firstPage.milestones).toHaveLength(1);
    expect(firstPage.next_cursor).not.toBeNull();
    const secondPage = await listMilestones(pool, owner, projectId, {
      archived: true,
      limit: 1,
      cursor: firstPage.next_cursor ?? undefined,
    });
    expect(secondPage.milestones).toHaveLength(1);
    expect(secondPage.milestones[0]?.id).not.toBe(firstPage.milestones[0]?.id);
  });

  it('reads a milestone with derived progress and rejects a foreign scope', async () => {
    const state = scopedState();
    state.tasks = [
      fullTask(taskId, { lifecycle: 'done' }),
      fullTask(childTaskId, { lifecycle: 'open' }),
      fullTask(otherTaskId, { lifecycle: 'cancelled' }),
    ];
    state.links = [
      { task_id: taskId, milestone_id: milestoneId },
      { task_id: childTaskId, milestone_id: milestoneId },
      { task_id: otherTaskId, milestone_id: milestoneId },
    ];
    const pool = milestonePool(state);
    const record = await getMilestone(pool, owner, projectId, milestoneId);
    expect(record.progress).toEqual({
      total: 2,
      open: 1,
      in_progress: 0,
      done: 1,
      cancelled: 1,
      complete: false,
    });
    await expect(
      getMilestone(
        pool,
        owner,
        projectId,
        '00000000-0000-4000-8000-0000000000ff',
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('milestone progress semantics', () => {
  it('distinguishes complete from empty and treats cancelled separately', async () => {
    const state = scopedState();
    state.milestones = [milestone(milestoneId), milestone(otherMilestoneId)];
    state.tasks = [
      fullTask(taskId, { lifecycle: 'done' }),
      fullTask(childTaskId, { lifecycle: 'cancelled' }),
      fullTask(otherTaskId, { lifecycle: 'open', trashed_at: instant }),
    ];
    state.links = [
      { task_id: taskId, milestone_id: milestoneId },
      { task_id: childTaskId, milestone_id: milestoneId },
      { task_id: otherTaskId, milestone_id: milestoneId },
      { task_id: otherTaskId, milestone_id: otherMilestoneId },
    ];
    const pool = milestonePool(state);
    const complete = await getMilestone(pool, owner, projectId, milestoneId);
    expect(complete.progress).toEqual({
      total: 1,
      open: 0,
      in_progress: 0,
      done: 1,
      cancelled: 1,
      complete: true,
    });
    const emptyGroup = await getMilestone(
      pool,
      owner,
      projectId,
      otherMilestoneId,
    );
    expect(emptyGroup.progress).toEqual({
      total: 0,
      open: 0,
      in_progress: 0,
      done: 0,
      cancelled: 0,
      complete: false,
    });
  });

  it('counts a parent and its child as standalone assigned rows and a reopened task stays counted', async () => {
    const state = scopedState();
    state.tasks = [
      fullTask(taskId, { lifecycle: 'open' }),
      fullTask(childTaskId, { lifecycle: 'open', parent_id: taskId }),
    ];
    state.links = [
      { task_id: taskId, milestone_id: milestoneId },
      { task_id: childTaskId, milestone_id: milestoneId },
    ];
    const pool = milestonePool(state);
    const open = await getMilestone(pool, owner, projectId, milestoneId);
    expect(open.progress.total).toBe(2);
    // Reopen is the existing task transition: done -> open keeps the task in
    // the denominator.
    state.tasks[0]!.lifecycle = 'done';
    state.tasks[1]!.lifecycle = 'done';
    const done = await getMilestone(pool, owner, projectId, milestoneId);
    expect(done.progress.complete).toBe(true);
    state.tasks[0]!.lifecycle = 'open';
    const reopened = await getMilestone(pool, owner, projectId, milestoneId);
    expect(reopened.progress).toEqual({
      total: 2,
      open: 1,
      in_progress: 0,
      done: 1,
      cancelled: 0,
      complete: false,
    });
  });
});

describe('milestone update and archive', () => {
  it('edits metadata with an optimistic version and clears a target', async () => {
    const state = scopedState();
    state.milestones = [milestone(milestoneId, { target_date: '2026-12-31' })];
    const pool = milestonePool(state);
    const updated = await updateMilestone(pool, owner, projectId, milestoneId, {
      expected_version: 1,
      name: 'Renamed',
      target_date: null,
    });
    expect(updated.name).toBe('Renamed');
    expect(updated.target_date).toBeNull();
    expect(updated.version).toBe(2);
    expect(state.activity[0]?.event).toBe('milestone_metadata_updated');

    await expect(
      updateMilestone(pool, owner, projectId, milestoneId, {
        expected_version: 1,
        name: 'Stale',
      }),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
  });

  it('archives, restores and treats the already-desired state as a no-op', async () => {
    const state = scopedState();
    const pool = milestonePool(state);
    const archived = await setMilestoneArchived(
      pool,
      owner,
      projectId,
      milestoneId,
      { expected_version: 1, archived: true },
    );
    expect(archived.state).toBe('archived');
    expect(archived.archived_by_id).toBe(ownerId);
    expect(archived.version).toBe(2);
    expect(state.activity[0]?.event).toBe('milestone_archived');

    const noop = await setMilestoneArchived(
      pool,
      owner,
      projectId,
      milestoneId,
      { expected_version: 2, archived: true },
    );
    expect(noop.version).toBe(2);
    expect(state.activity).toHaveLength(1);

    const restored = await setMilestoneArchived(
      pool,
      owner,
      projectId,
      milestoneId,
      { expected_version: 2, archived: false },
    );
    expect(restored.state).toBe('active');
    expect(restored.archived_at).toBeNull();
    expect(restored.archived_by_id).toBeNull();
    expect(restored.version).toBe(3);
    expect(state.activity[1]?.event).toBe('milestone_restored');
  });
});

describe('task membership', () => {
  it('assigns a milestone, advances the task ETag once and replays', async () => {
    const state = scopedState();
    const pool = milestonePool(state);
    const result = await setTaskMilestone(pool, owner, taskId, 1, 'assign-1', {
      milestone_id: milestoneId,
    });
    expect(result.replayed).toBe(false);
    expect(result.value).toEqual({
      task_id: taskId,
      project_id: projectId,
      milestone_id: milestoneId,
      task_version: 2,
    });
    expect(state.tasks[0]?.version).toBe(2);
    expect(state.links).toEqual([
      expect.objectContaining({ task_id: taskId, milestone_id: milestoneId }),
    ]);
    expect(state.activity).toEqual([
      {
        event: 'task_milestone_assigned',
        subject: taskId,
        metadata: {
          project_id: projectId,
          task_id: taskId,
          milestone_id: milestoneId,
          version: 2,
        },
      },
    ]);

    const replayed = await setTaskMilestone(
      pool,
      owner,
      taskId,
      1,
      'assign-1',
      { milestone_id: milestoneId },
    );
    expect(replayed.replayed).toBe(true);
    expect(state.tasks[0]?.version).toBe(2);

    const noop = await setTaskMilestone(pool, owner, taskId, 2, 'assign-2', {
      milestone_id: milestoneId,
    });
    expect(noop.replayed).toBe(false);
    expect(noop.value.task_version).toBe(2);
    expect(state.tasks[0]?.version).toBe(2);
    expect(state.activity).toHaveLength(1);
  });

  it('clears a membership and reads it back, including an archived milestone', async () => {
    const state = scopedState();
    state.milestones = [
      milestone(milestoneId, {
        state: 'archived',
        archived_at: instant,
        archived_by_id: ownerId,
      }),
    ];
    state.links = [{ task_id: taskId, milestone_id: milestoneId }];
    const pool = milestonePool(state);
    const read = await getTaskMilestone(pool, owner, taskId);
    expect(read.milestone_id).toBe(milestoneId);
    expect(read.task_version).toBe(1);

    const cleared = await setTaskMilestone(pool, owner, taskId, 1, 'clear-01', {
      milestone_id: null,
    });
    expect(cleared.value.milestone_id).toBeNull();
    expect(cleared.value.task_version).toBe(2);
    expect(state.links).toHaveLength(0);
    expect(state.tasks[0]?.version).toBe(2);
    expect(state.activity[0]?.event).toBe('task_milestone_cleared');

    const clearAgain = await setTaskMilestone(
      pool,
      owner,
      taskId,
      2,
      'clear-02',
      { milestone_id: null },
    );
    expect(clearAgain.value.milestone_id).toBeNull();
    expect(state.tasks[0]?.version).toBe(2);
    expect(state.activity).toHaveLength(1);
  });

  it('rejects a stale task version, a foreign milestone and an archived target', async () => {
    const state = scopedState();
    state.milestones = [
      milestone(milestoneId),
      milestone(otherMilestoneId, {
        state: 'archived',
        archived_at: instant,
        archived_by_id: ownerId,
      }),
    ];
    const pool = milestonePool(state);
    await expect(
      setTaskMilestone(pool, owner, taskId, 9, 'stale-01', {
        milestone_id: milestoneId,
      }),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
    await expect(
      setTaskMilestone(pool, owner, taskId, 1, 'foreign-1', {
        milestone_id: '00000000-0000-4000-8000-0000000000ff',
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      setTaskMilestone(pool, owner, taskId, 1, 'archived-1', {
        milestone_id: otherMilestoneId,
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition' });
    expect(state.tasks[0]?.version).toBe(1);
    expect(state.links).toHaveLength(0);
    expect(state.activity).toHaveLength(0);
  });

  it('denies viewers and agents, and reads for a named read grant', async () => {
    const state = scopedState();
    const pool = milestonePool(state);
    state.access = 'read';
    state.membershipRole = 'member';
    await expect(
      createMilestone(pool, owner, projectId, 'viewer-1', {
        name: 'Nope',
        description: '',
        target_date: null,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      setTaskMilestone(pool, owner, taskId, 1, 'viewer-2', {
        milestone_id: milestoneId,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const read = await getMilestone(pool, owner, projectId, milestoneId);
    expect(read.id).toBe(milestoneId);

    state.access = 'write';
    state.principalKind = 'agent';
    state.membershipRole = 'member';
    await expect(
      createMilestone(pool, agent, projectId, 'agent-01', {
        name: 'Nope',
        description: '',
        target_date: null,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      setTaskMilestone(pool, agent, taskId, 1, 'agent-02', {
        milestone_id: milestoneId,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('does not touch task lifecycle, claims or blockers on a real assignment', async () => {
    const state = scopedState();
    state.tasks = [
      fullTask(taskId, {
        lifecycle: 'in_progress',
        claim_generation: '00000000-0000-4000-8000-0000000000c4',
        claim_principal_id: ownerId,
        claim_principal_name: 'Owner',
        claim_principal_kind: 'human',
        claim_acquired_at: instant,
        claim_last_progress_at: instant,
        claim_acknowledged_handoff_id: null,
      }),
    ];
    const pool = milestonePool(state);
    await setTaskMilestone(pool, owner, taskId, 1, 'assign-3', {
      milestone_id: milestoneId,
    });
    const task = state.tasks[0] as Record<string, unknown>;
    expect(task.lifecycle).toBe('in_progress');
    expect(task.claim_generation).toBe('00000000-0000-4000-8000-0000000000c4');
    expect(task.claim_principal_id).toBe(ownerId);
    expect(task.version).toBe(2);
  });
});
