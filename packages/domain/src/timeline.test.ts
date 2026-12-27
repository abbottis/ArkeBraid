import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import { DomainError } from './context.js';
import { TIMELINE_EDGE_LIMIT } from '@arkebraid/contracts';
import { listTimeline } from './timeline.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const otherProjectId = '00000000-0000-4000-8000-000000000004';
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

interface TimelineRow {
  kind: 'task' | 'milestone';
  id: string;
  day: string;
  title: string;
  number: number | null;
  lifecycle: string | null;
}

interface FakeTask {
  id: string;
  number: number;
  title: string;
  lifecycle: string;
  due_date: string | null;
  trashed_at: string | null;
}

interface FakeMilestone {
  id: string;
  name: string;
  target_date: string | null;
  state: 'active' | 'archived';
}

interface FakeState {
  tasks: FakeTask[];
  milestones: FakeMilestone[];
  dependencies: { dependent: string; prerequisite: string }[];
  access: 'read' | 'write' | null;
  statements: string[];
}

function task(
  n: number,
  due: string | null,
  overrides: Partial<FakeTask> = {},
): FakeTask {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    number: n,
    title: `Task ${n}`,
    lifecycle: 'open',
    due_date: due,
    trashed_at: null,
    ...overrides,
  };
}

function milestone(
  n: number,
  target: string | null,
  overrides: Partial<FakeMilestone> = {},
): FakeMilestone {
  return {
    id: `00000000-0000-4000-8000-${String(1_000 + n).padStart(12, '0')}`,
    name: `Milestone ${n}`,
    target_date: target,
    state: 'active',
    ...overrides,
  };
}

const rank = (kind: string): number => (kind === 'milestone' ? 0 : 1);
const empty = { rows: [] as Record<string, unknown>[], rowCount: 0 };

function route(
  state: FakeState,
  sql: string,
  params: readonly unknown[],
): { rows: Record<string, unknown>[]; rowCount: number } {
  state.statements.push(sql);
  if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return empty;
  if (sql.startsWith('SET LOCAL')) return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;

  if (sql.includes("kind = 'api_token'"))
    return { rows: [{ id: params[0] }], rowCount: 1 };
  if (sql.includes("kind = 'password' AND version = $3"))
    return { rows: [{ id: ownerId }], rowCount: 1 };
  const isAgent = String(params[1]) === agent.principalId;
  if (sql.includes('SELECT kind, status FROM public.principals'))
    return {
      rows: [{ kind: isAgent ? 'agent' : 'human', status: 'active' }],
      rowCount: 1,
    };
  if (sql.includes('SELECT role FROM public.memberships'))
    return {
      rows: [{ role: isAgent ? 'member' : 'owner' }],
      rowCount: 1,
    };
  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return { rows: [{ session_hash: sessionHash }], rowCount: 1 };
  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('FROM public.projects AS p')) {
    if (String(params[1]) !== projectId) return empty;
    return {
      rows: [
        {
          id: projectId,
          workspace_id: workspaceId,
          name: 'ArkeBraid',
          status: 'active',
          version: 1,
          created_at: instant,
          updated_at: instant,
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
          role: state.access === 'write' ? 'contributor' : 'viewer',
          pull_enabled: false,
          preset: null,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('WITH scoped AS')) {
    const [from, to, cursorDate, cursorRank, cursorId, limit, lifecycle] = [
      String(params[2]),
      String(params[3]),
      params[4] === null ? null : String(params[4]),
      params[5] === null ? null : Number(params[5]),
      params[6] === null ? null : String(params[6]),
      Number(params[7]),
      params[8] === null ? null : String(params[8]),
    ];
    const rows: TimelineRow[] = [];
    for (const item of state.tasks) {
      if (item.trashed_at !== null || item.due_date === null) continue;
      if (lifecycle !== null && item.lifecycle !== lifecycle) continue;
      if (item.due_date < from || item.due_date > to) continue;
      rows.push({
        kind: 'task',
        id: item.id,
        day: item.due_date,
        title: item.title,
        number: item.number,
        lifecycle: item.lifecycle,
      });
    }
    for (const item of state.milestones) {
      if (item.state !== 'active' || item.target_date === null) continue;
      if (item.target_date < from || item.target_date > to) continue;
      rows.push({
        kind: 'milestone',
        id: item.id,
        day: item.target_date,
        title: item.name,
        number: null,
        lifecycle: null,
      });
    }
    rows.sort((left, right) => {
      if (left.day !== right.day) return left.day < right.day ? -1 : 1;
      if (rank(left.kind) !== rank(right.kind))
        return rank(left.kind) - rank(right.kind);
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    const after =
      cursorDate === null
        ? rows
        : rows.filter((row) => {
            if (row.day !== cursorDate) return row.day > cursorDate;
            if (rank(row.kind) !== cursorRank)
              return rank(row.kind) > Number(cursorRank);
            return row.id > String(cursorId);
          });
    return {
      rows: after.slice(0, limit) as unknown as Record<string, unknown>[],
      rowCount: Math.min(after.length, limit),
    };
  }

  if (sql.includes('FROM public.task_dependencies')) {
    const taskIds = params[2] as string[];
    const visible = new Set(taskIds);
    if (sql.includes('SELECT EXISTS')) {
      // Off-page same-project prerequisites of the visible page.
      const present = state.dependencies.some(
        (edge) =>
          visible.has(edge.dependent) && !visible.has(edge.prerequisite),
      );
      return { rows: [{ present }], rowCount: 1 };
    }
    const limit = Number(params[3]);
    const edges = state.dependencies
      .filter(
        (edge) => visible.has(edge.dependent) && visible.has(edge.prerequisite),
      )
      .sort((left, right) =>
        left.dependent === right.dependent
          ? left.prerequisite < right.prerequisite
            ? -1
            : left.prerequisite > right.prerequisite
              ? 1
              : 0
          : left.dependent < right.dependent
            ? -1
            : 1,
      );
    const rows = edges.slice(0, limit).map((edge) => ({
      dependent_task_id: edge.dependent,
      prerequisite_task_id: edge.prerequisite,
    }));
    return {
      rows: rows as unknown as Record<string, unknown>[],
      rowCount: Math.min(edges.length, limit),
    };
  }

  if (
    sql.includes(
      'FROM public.tasks WHERE workspace_id = $1 AND project_id = $2 AND trashed_at IS NULL AND due_date IS NULL',
    )
  ) {
    const lifecycle = params[2] === null ? null : String(params[2]);
    const present = state.tasks.some(
      (item) =>
        item.trashed_at === null &&
        item.due_date === null &&
        (lifecycle === null || item.lifecycle === lifecycle),
    );
    return { rows: [{ present }], rowCount: 1 };
  }

  throw new Error(`Unexpected statement: ${sql.slice(0, 120)}`);
}

function timelinePool(state: FakeState): Pool {
  const client = {
    on: () => undefined,
    off: () => undefined,
    release: () => undefined,
    query: async (sql: string, params: readonly unknown[]) =>
      route(state, sql.replace(/\s+/g, ' ').trim(), params),
  };
  return {
    connect: async () => client as unknown as PoolClient,
  } as unknown as Pool;
}

function seed(): FakeState {
  return {
    tasks: [],
    milestones: [],
    dependencies: [],
    access: 'read',
    statements: [],
  };
}

const query = {
  from_date: '2028-03-01',
  to_date: '2028-03-31',
  limit: 50,
};

describe('listTimeline', () => {
  it('pages a same-day mixed list in day, milestone, id order without gaps', async () => {
    const state = seed();
    state.milestones = [milestone(2, '2028-03-04'), milestone(1, '2028-03-04')];
    state.tasks = [
      task(2, '2028-03-04'),
      task(1, '2028-03-04'),
      task(3, '2028-03-05'),
    ];
    const pool = timelinePool(state);

    const first = await listTimeline(pool, owner, projectId, {
      ...query,
      limit: 2,
    });
    expect(first.entries.map((entry) => [entry.kind, entry.id])).toEqual([
      ['milestone', state.milestones[1]?.id],
      ['milestone', state.milestones[0]?.id],
    ]);
    expect(first.has_undated_tasks).toBe(false);
    expect(first.dependencies_incomplete).toBe(false);
    expect(first.next_cursor).toBeTypeOf('string');

    const second = await listTimeline(pool, owner, projectId, {
      ...query,
      limit: 2,
      cursor: first.next_cursor ?? '',
    });
    expect(second.entries.map((entry) => entry.kind)).toEqual(['task', 'task']);

    const third = await listTimeline(pool, owner, projectId, {
      ...query,
      limit: 2,
      cursor: second.next_cursor ?? '',
    });
    expect(third.entries).toEqual([
      {
        kind: 'task',
        id: state.tasks[2]?.id,
        date: '2028-03-05',
        title: 'Task 3',
        number: 3,
        lifecycle: 'open',
        prerequisite_ids: [],
      },
    ]);
    expect(third.next_cursor).toBeNull();

    const all = [...first.entries, ...second.entries, ...third.entries].map(
      (entry) => entry.id,
    );
    expect(new Set(all).size).toBe(5);
  });

  it('keeps a visible same-page edge when off-page prerequisites exist', async () => {
    const state = seed();
    const visible = task(1, '2028-03-04');
    const visiblePeer = task(2, '2028-03-04');
    const offPage = task(3, '2028-02-01');
    state.tasks = [visible, visiblePeer, offPage];
    // An off-page prerequisite that sorts before the visible edge must not
    // crowd the visible edge out of the bounded edge list.
    state.dependencies = [
      { dependent: visible.id, prerequisite: offPage.id },
      { dependent: visible.id, prerequisite: visiblePeer.id },
    ];
    const result = await listTimeline(timelinePool(state), owner, projectId, {
      ...query,
      limit: 50,
    });
    const first = result.entries.find((entry) => entry.id === visible.id);
    expect(first).toMatchObject({
      prerequisite_ids: [visiblePeer.id],
    });
    expect(result.dependencies_incomplete).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(offPage.id);
  });

  it('reports incomplete visibility when the visible edge set is clipped', async () => {
    const state = seed();
    const count = 24;
    for (let index = 1; index <= count; index += 1) {
      state.tasks.push(task(index, '2028-03-04'));
    }
    // Every ordered pair of the visible tasks is an edge, far beyond the
    // bounded visible edge list.
    for (const dependent of state.tasks) {
      for (const prerequisite of state.tasks) {
        if (dependent.id === prerequisite.id) continue;
        state.dependencies.push({
          dependent: dependent.id,
          prerequisite: prerequisite.id,
        });
      }
    }
    expect(count * (count - 1)).toBeGreaterThan(TIMELINE_EDGE_LIMIT);
    const result = await listTimeline(timelinePool(state), owner, projectId, {
      ...query,
      limit: 100,
    });
    expect(result.entries).toHaveLength(count);
    expect(result.dependencies_incomplete).toBe(true);
    for (const entry of result.entries) {
      if (entry.kind !== 'task') continue;
      expect(entry.prerequisite_ids.length).toBeLessThanOrEqual(100);
    }
    const total = result.entries.reduce(
      (sum, entry) =>
        sum + (entry.kind === 'task' ? entry.prerequisite_ids.length : 0),
      0,
    );
    expect(total).toBeLessThanOrEqual(TIMELINE_EDGE_LIMIT);
  });

  it('binds the cursor to caller, project, range and lifecycle filter', async () => {
    const state = seed();
    state.milestones = [milestone(1, '2028-03-04')];
    const pool = timelinePool(state);
    const page = await listTimeline(pool, owner, projectId, {
      ...query,
      limit: 1,
    });
    expect(page.next_cursor).toBeNull();
    state.tasks = [task(1, '2028-03-04')];
    const withTask = await listTimeline(pool, owner, projectId, {
      ...query,
      limit: 1,
    });
    const cursor = withTask.next_cursor ?? '';
    expect(cursor).not.toBe('');

    await expect(
      listTimeline(pool, owner, otherProjectId, { ...query, cursor }),
    ).rejects.toBeInstanceOf(DomainError);
    await expect(
      listTimeline(pool, owner, projectId, {
        ...query,
        from_date: '2028-03-02',
        cursor,
      }),
    ).rejects.toBeInstanceOf(DomainError);
    await expect(
      listTimeline(pool, owner, projectId, {
        ...query,
        lifecycle: 'open',
        cursor,
      }),
    ).rejects.toBeInstanceOf(DomainError);
    await expect(
      listTimeline(pool, owner, projectId, { ...query, cursor: 'AAAA' }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('applies the lifecycle filter and contrasts trashed, terminal and undated rows', async () => {
    const state = seed();
    state.tasks = [
      task(1, '2028-03-04'),
      task(2, '2028-03-04', { lifecycle: 'done' }),
      task(3, '2028-03-04', { lifecycle: 'cancelled' }),
      task(4, '2028-03-04', { trashed_at: instant }),
      task(5, null),
    ];
    state.milestones = [
      milestone(1, '2028-03-04'),
      milestone(2, '2028-03-04', { state: 'archived' }),
      milestone(3, null),
    ];
    const pool = timelinePool(state);
    const all = await listTimeline(pool, owner, projectId, { ...query });
    expect(all.entries.map((entry) => entry.kind)).toEqual([
      'milestone',
      'task',
      'task',
      'task',
    ]);
    expect(
      all.entries
        .filter((entry) => entry.kind === 'task')
        .map((entry) => (entry.kind === 'task' ? entry.lifecycle : null)),
    ).toEqual(['open', 'done', 'cancelled']);
    expect(all.has_undated_tasks).toBe(true);

    const openOnly = await listTimeline(pool, owner, projectId, {
      ...query,
      lifecycle: 'open',
    });
    expect(openOnly.entries.map((entry) => entry.kind)).toEqual([
      'milestone',
      'task',
    ]);
    expect(
      openOnly.entries.find((entry) => entry.kind === 'task'),
    ).toMatchObject({ lifecycle: 'open' });
  });

  it('re-checks access on every page and refuses a denied caller', async () => {
    const state = seed();
    state.tasks = [task(1, '2028-03-04'), task(2, '2028-03-05')];
    const pool = timelinePool(state);
    const first = await listTimeline(pool, agent, projectId, {
      ...query,
      limit: 1,
    });
    const cursor = first.next_cursor ?? '';
    state.access = null;
    await expect(
      listTimeline(pool, agent, projectId, { ...query, cursor }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects missing, reversed and over-long ranges before touching SQL', async () => {
    const state = seed();
    const pool = timelinePool(state);
    await expect(
      listTimeline(pool, owner, projectId, { to_date: '2028-03-01' }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      listTimeline(pool, owner, projectId, {
        from_date: '2028-03-02',
        to_date: '2028-03-01',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      listTimeline(pool, owner, projectId, {
        from_date: '2028-01-01',
        to_date: '2029-01-01',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(state.statements).toEqual([]);
  });

  it('writes nothing: no audit, insert, update or delete statement runs', async () => {
    const state = seed();
    state.tasks = [task(1, '2028-03-04')];
    state.milestones = [milestone(1, '2028-03-04')];
    state.dependencies = [
      {
        dependent: state.tasks[0]?.id ?? '',
        prerequisite: state.milestones[0]?.id ?? '',
      },
    ];
    await listTimeline(timelinePool(state), owner, projectId, query);
    expect(
      state.statements.filter((sql) =>
        /insert into|update |delete from|activity|notification|outbox/iu.test(
          sql,
        ),
      ),
    ).toEqual([]);
  });
});
