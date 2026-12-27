import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import {
  editRecurrenceSeries,
  reauthorizeRecurrenceSeries,
  resumeRecurrenceSeries,
  runRecurrencePass,
} from './recurrence.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const authorizerA = '00000000-0000-4000-8000-000000000010';
const writerB = '00000000-0000-4000-8000-000000000011';
const seriesOne = '00000000-0000-4000-8000-000000000020';
const seriesTwo = '00000000-0000-4000-8000-000000000021';
const fixedNow = new Date('2024-01-10T12:00:00.000Z');
const sessionHash = 'a'.repeat(64);

interface State {
  projects: Array<Record<string, unknown>>;
  series: Array<Record<string, unknown>>;
  revisions: Array<Record<string, unknown>>;
  principals: Array<Record<string, unknown>>;
  memberships: Array<Record<string, unknown>>;
  access: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  tasks: Array<Record<string, unknown>>;
  occurrences: Array<Record<string, unknown>>;
  activity: Array<Record<string, unknown>>;
  nextTaskNumber: number;
  failSeriesUpdate: boolean;
}

function project(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'Recurring',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: 'main',
    repo_monorepo_dir: null,
    status: 'active',
    readiness_policy: {
      mode: 'advisory',
      require_description: false,
      require_acceptance_criteria: false,
    },
    version: 1,
    created_at: '2024-01-01T00:00:00.000Z',
    updated_at: '2024-01-01T00:00:00.000Z',
  };
}

function series(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    project_id: projectId,
    state: 'active',
    version: 1,
    current_revision: 1,
    next_local_date: '2024-01-08',
    skipped_through_local_date: null,
    ...overrides,
  };
}

function revision(
  seriesId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    workspace_id: workspaceId,
    project_id: projectId,
    series_id: seriesId,
    template_revision: 1,
    cadence: 'daily',
    interval: 1,
    weekday: null,
    month_day: null,
    start_local_date: '2024-01-01',
    end_local_date: null,
    timezone: 'UTC',
    due_date_offset_days: 0,
    planned: { title: 'Daily task' },
    created_by_id: authorizerA,
    ...overrides,
  };
}

function baseState(): State {
  return {
    projects: [project()],
    series: [],
    revisions: [],
    principals: [
      {
        workspace_id: workspaceId,
        id: authorizerA,
        kind: 'human',
        status: 'active',
      },
      {
        workspace_id: workspaceId,
        id: writerB,
        kind: 'human',
        status: 'active',
      },
    ],
    memberships: [
      { workspace_id: workspaceId, principal_id: authorizerA, role: 'member' },
      { workspace_id: workspaceId, principal_id: writerB, role: 'member' },
    ],
    access: [
      {
        workspace_id: workspaceId,
        project_id: projectId,
        principal_id: authorizerA,
        level: 'write',
        role: 'contributor',
        pull_enabled: true,
        preset: null,
      },
      {
        workspace_id: workspaceId,
        project_id: projectId,
        principal_id: writerB,
        level: 'write',
        role: 'contributor',
        pull_enabled: true,
        preset: null,
      },
    ],
    sessions: [
      {
        workspace_id: workspaceId,
        principal_id: authorizerA,
        session_hash: sessionHash,
        credential_version: 1,
      },
      {
        workspace_id: workspaceId,
        principal_id: writerB,
        session_hash: sessionHash,
        credential_version: 1,
      },
    ],
    tasks: [],
    occurrences: [],
    activity: [],
    nextTaskNumber: 1,
    failSeriesUpdate: false,
  };
}

function sessionActor(principalId: string): Actor {
  return {
    workspaceId,
    principalId,
    proof: {
      kind: 'session',
      credentialVersion: 1,
      sessionHash,
      generation: '1',
    },
  };
}

function taskRowFrom(task: Record<string, unknown>): Record<string, unknown> {
  return {
    id: task.id,
    workspace_id: task.workspace_id,
    project_id: task.project_id,
    number: task.number,
    title: task.title,
    description: task.description,
    acceptance_criteria: task.acceptance_criteria,
    lifecycle: 'open',
    assignee_id: null,
    pull_enabled: false,
    priority: task.priority,
    position: task.position,
    parent_id: null,
    origin_idea_id: null,
    due_date: task.due_date,
    version: 1,
    created_by_id: task.created_by_id,
    trashed_at: null,
    trashed_by_id: null,
    created_at: '2024-01-01T00:00:00.000Z',
    updated_at: '2024-01-01T00:00:00.000Z',
    cursor_created_at: '2024-01-01T00:00:00.000000Z',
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
    external_link_count: 0,
    child_count: 0,
    open_child_count: 0,
    blocking_prerequisite_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: false,
      require_acceptance_criteria: false,
    },
    labels: [],
  };
}

class FakeDb {
  state: State;
  private snapshots: State[] = [];

  constructor(state: State) {
    this.state = state;
  }

  route(
    rawSql: string,
    params: readonly unknown[],
  ): {
    rows: Array<Record<string, unknown>>;
    rowCount: number;
  } {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    const empty = { rows: [] as Array<Record<string, unknown>>, rowCount: 0 };
    const s = this.state;

    if (sql === 'BEGIN') {
      this.snapshots.push(structuredClone(s));
      return empty;
    }
    if (sql === 'COMMIT') {
      this.snapshots.pop();
      return empty;
    }
    if (sql === 'ROLLBACK') {
      const snapshot = this.snapshots.pop();
      // Restore in place so external references to the state object observe
      // the rolled-back arrays rather than the pre-rollback mutations.
      if (snapshot !== undefined) Object.assign(this.state, snapshot);
      return empty;
    }
    if (sql.startsWith('SET LOCAL')) return empty;
    if (sql.includes('pg_advisory_xact_lock')) return empty;
    if (sql.startsWith('SELECT clock_timestamp()'))
      return { rows: [{ now: fixedNow }], rowCount: 1 };

    // Pass selection keyset.
    if (sql.includes('FROM public.task_series') && sql.includes('LIMIT $4')) {
      const after = [
        params[0] as string,
        params[1] as string,
        params[2] as string,
      ];
      const limit = Number(params[3]);
      const rows = s.series
        .filter(
          (row) =>
            row.state === 'active' &&
            row.current_revision !== null &&
            row.next_local_date !== null,
        )
        .filter(
          (row) =>
            [
              row.workspace_id as string,
              row.project_id as string,
              row.id as string,
            ].join('|') > after.join('|'),
        )
        .sort((left, right) =>
          [
            left.workspace_id as string,
            left.project_id as string,
            left.id as string,
          ].join('|') <
          [
            right.workspace_id as string,
            right.project_id as string,
            right.id as string,
          ].join('|')
            ? -1
            : 1,
        )
        .slice(0, limit)
        .map((row) => ({
          workspace_id: row.workspace_id,
          project_id: row.project_id,
          series_id: row.id,
        }));
      return { rows, rowCount: rows.length };
    }

    // loadProject / authorizedProject.
    if (sql.includes('FROM public.projects AS p')) {
      const rows = s.projects.filter(
        (row) => row.workspace_id === params[0] && row.id === params[1],
      );
      return { rows, rowCount: rows.length };
    }
    // loadSeriesForUpdate.
    if (sql.includes('FROM public.task_series') && sql.includes('FOR UPDATE')) {
      const rows = s.series.filter(
        (row) =>
          row.workspace_id === params[0] &&
          row.project_id === params[1] &&
          row.id === params[2],
      );
      return { rows, rowCount: rows.length };
    }
    // loadRevision.
    if (sql.includes('FROM public.task_series_revisions')) {
      const rows = s.revisions.filter(
        (row) =>
          row.workspace_id === params[0] &&
          row.project_id === params[1] &&
          row.series_id === params[2] &&
          row.template_revision === Number(params[3]),
      );
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO public.task_series_revisions')) {
      const row = {
        workspace_id: params[0],
        project_id: params[1],
        series_id: params[2],
        template_revision: Number(params[3]),
        cadence: params[4],
        interval: Number(params[5]),
        weekday: params[6],
        month_day: params[7],
        start_local_date: params[8],
        end_local_date: params[9],
        timezone: params[10],
        due_date_offset_days: Number(params[11]),
        planned: JSON.parse(String(params[12])),
        created_by_id: params[13],
      };
      s.revisions.push(row);
      return {
        rows: [{ template_revision: row.template_revision }],
        rowCount: 1,
      };
    }
    if (sql.startsWith('INSERT INTO public.task_series')) {
      s.series.push({
        id: params[0],
        workspace_id: params[1],
        project_id: params[2],
        state: params[3],
        version: 1,
        current_revision: params[4],
        next_local_date: params[5],
        skipped_through_local_date: params[6],
      });
      return { rows: [], rowCount: 1 };
    }

    // recheckAuthority / fenceActor.
    if (sql.includes('FROM public.principals WHERE workspace_id')) {
      const rows = s.principals.filter(
        (row) => row.workspace_id === params[0] && row.id === params[1],
      );
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('SELECT role FROM public.memberships')) {
      const rows = s.memberships.filter(
        (row) =>
          row.workspace_id === params[0] && row.principal_id === params[1],
      );
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('SELECT level FROM public.project_access')) {
      const rows = s.access.filter(
        (row) =>
          row.workspace_id === params[0] &&
          row.project_id === params[1] &&
          row.principal_id === params[2],
      );
      return { rows, rowCount: rows.length };
    }
    if (
      sql.includes(
        'SELECT level, role, pull_enabled, preset FROM public.project_access',
      )
    ) {
      const rows = s.access.filter(
        (row) =>
          row.workspace_id === params[0] &&
          row.project_id === params[1] &&
          row.principal_id === params[2],
      );
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM public.auth_accounts WHERE workspace_id')) {
      return { rows: [{ id: 'account' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.sessions')) {
      return { rows: [{ session_hash: sessionHash }], rowCount: 1 };
    }
    if (sql.includes('SELECT a.id FROM public.auth_accounts AS a'))
      return { rows: [{ id: 'account' }], rowCount: 1 };

    // Idempotency.
    if (sql.includes('FROM public.idempotency_records')) return empty;
    if (sql.startsWith('DELETE FROM public.idempotency_records')) return empty;
    if (sql.startsWith('INSERT INTO public.idempotency_records')) return empty;
    if (sql.includes('WITH expired AS')) return empty;

    // Task creation.
    if (sql.includes('UPDATE public.projects SET next_task_number')) {
      const number = s.nextTaskNumber;
      s.nextTaskNumber += 1;
      return { rows: [{ number }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO public.tasks')) {
      const task = {
        id: '00000000-0000-4000-8000-0000000000ff',
        workspace_id: params[0],
        project_id: params[1],
        number: params[2],
        title: params[3],
        description: params[4],
        acceptance_criteria: params[5],
        priority: params[8],
        position: params[9],
        due_date: params[10],
        created_by_id: params[11],
      };
      s.tasks.push(task);
      return { rows: [{ id: task.id }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO public.activity_log')) {
      // The system-attributed form is `($1,NULL,$2,$3,$4::jsonb)`; the human
      // form is `($1,$2,$3,$4,$5::jsonb)`. Record the projected event, subject
      // and metadata so a durable park marker can be observed.
      const offset = sql.includes('$1,NULL') ? 1 : 2;
      s.activity.push({
        event: params[offset],
        subject_id: params[offset + 1],
        metadata: params[offset + 2] ?? null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("event='recurrence_authority_lost'")) {
      const hit = s.activity.find((row) => {
        if (row.event !== 'recurrence_authority_lost') return false;
        if (row.subject_id !== params[2]) return false;
        if (typeof row.metadata !== 'string') return false;
        const meta = JSON.parse(row.metadata) as Record<string, unknown>;
        return (
          meta.project_id === params[1] &&
          Number(meta.series_revision) === Number(params[3])
        );
      });
      return hit === undefined
        ? empty
        : { rows: [{ parked: '1' }], rowCount: 1 };
    }
    if (sql.includes('FROM public.tasks AS t JOIN public.projects AS p')) {
      const task = s.tasks[s.tasks.length - 1];
      return task === undefined
        ? empty
        : { rows: [taskRowFrom(task)], rowCount: 1 };
    }
    if (sql.includes('FROM public.webhook_endpoints')) return empty;
    if (sql.startsWith('INSERT INTO public.recurrence_occurrences')) {
      s.occurrences.push({
        workspace_id: params[0],
        project_id: params[1],
        series_id: params[2],
        local_date: params[3],
        series_revision: params[4],
        task_id: params[5],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT MAX(local_date)::text')) {
      const dates = s.occurrences
        .filter(
          (row) =>
            row.workspace_id === params[0] &&
            row.project_id === params[1] &&
            row.series_id === params[2],
        )
        .map((row) => row.local_date as string)
        .sort();
      return {
        rows: [{ max: dates[dates.length - 1] ?? null }],
        rowCount: 1,
      };
    }

    // task_series mutations.
    if (
      sql.includes('UPDATE public.task_series SET next_local_date=$1::date')
    ) {
      if (s.failSeriesUpdate) return empty;
      const row = s.series.find(
        (entry) =>
          entry.workspace_id === params[2] &&
          entry.project_id === params[3] &&
          entry.id === params[4],
      );
      if (row === undefined) return empty;
      row.next_local_date = params[0];
      row.skipped_through_local_date = params[1];
      row.version = (row.version as number) + 1;
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes("SET state='paused'")) {
      const row = s.series.find(
        (entry) =>
          entry.workspace_id === params[0] &&
          entry.project_id === params[1] &&
          entry.id === params[2],
      );
      if (row === undefined || row.state !== 'active') return empty;
      row.state = 'paused';
      row.next_local_date = null;
      row.version = (row.version as number) + 1;
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes("SET state='active'")) {
      const row = s.series.find(
        (entry) =>
          entry.workspace_id === params[2] &&
          entry.project_id === params[3] &&
          entry.id === params[4],
      );
      if (row === undefined || row.version !== Number(params[5])) return empty;
      row.state = 'active';
      row.next_local_date = params[0];
      row.skipped_through_local_date = params[1];
      row.version = (row.version as number) + 1;
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('SET state=$1')) {
      const row = s.series.find(
        (entry) =>
          entry.workspace_id === params[2] &&
          entry.project_id === params[3] &&
          entry.id === params[4],
      );
      if (row === undefined || row.version !== Number(params[5])) return empty;
      row.state = params[0];
      row.next_local_date = params[1];
      row.version = (row.version as number) + 1;
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('SET current_revision=$1')) {
      const isEdit = sql.includes('next_local_date=$2::date');
      const row = s.series.find(
        (entry) =>
          entry.workspace_id === params[isEdit ? 2 : 1] &&
          entry.project_id === params[isEdit ? 3 : 2] &&
          entry.id === params[isEdit ? 4 : 3],
      );
      if (row === undefined || row.version !== Number(params[isEdit ? 5 : 4]))
        return empty;
      row.current_revision = Number(params[0]);
      if (isEdit) row.next_local_date = params[1];
      row.version = (row.version as number) + 1;
      return { rows: [row], rowCount: 1 };
    }

    throw new Error(`unrouted SQL: ${sql}`);
  }

  pool(): Pool {
    return {
      query: async (sql: string, params?: readonly unknown[]) =>
        this.route(sql, params ?? []),
      connect: async () =>
        ({
          query: async (sql: string, params?: readonly unknown[]) =>
            this.route(sql, params ?? []),
          release: () => {},
          on: () => {},
          off: () => {},
        }) as unknown as PoolClient,
    } as unknown as Pool;
  }
}

describe('WP12 bounded recurrence pass', () => {
  it('materialises one latest eligible date per series and advances a compact watermark', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    const db = new FakeDb(state);

    const result = await runRecurrencePass(db.pool(), { now: fixedNow });

    expect(result.materialised).toBe(1);
    expect(result.blocked).toBe(0);
    expect(state.tasks).toHaveLength(1);
    expect(state.occurrences).toEqual([
      {
        workspace_id: workspaceId,
        project_id: projectId,
        series_id: seriesOne,
        local_date: '2024-01-10',
        series_revision: 1,
        task_id: '00000000-0000-4000-8000-0000000000ff',
      },
    ]);
    // The two missed dates 01-08 and 01-09 advance a compact watermark rather
    // than producing one row per missed day.
    expect(state.occurrences).toHaveLength(1);
    const updated = state.series[0]!;
    expect(updated.next_local_date).toBe('2024-01-11');
    expect(updated.skipped_through_local_date).toBe('2024-01-09');
  });

  it('preserves the cursor when the materialised cap stops before the page is consumed', async () => {
    const state = baseState();
    state.series.push(series(seriesOne), series(seriesTwo));
    state.revisions.push(revision(seriesOne), revision(seriesTwo));
    const db = new FakeDb(state);

    const first = await runRecurrencePass(db.pool(), {
      now: fixedNow,
      limits: { materialised: 1 },
    });
    expect(first.materialised).toBe(1);
    expect(first.cursor).not.toBeNull();

    const second = await runRecurrencePass(db.pool(), {
      now: fixedNow,
      limits: { materialised: 1 },
      cursor: first.cursor,
    });
    expect(second.materialised).toBe(1);
    expect(state.tasks).toHaveLength(2);
  });

  it('rolls back the task, counter and occurrence when the cursor compare-and-swap fails', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    state.failSeriesUpdate = true;
    const db = new FakeDb(state);

    const result = await runRecurrencePass(db.pool(), { now: fixedNow });

    expect(result.materialised).toBe(0);
    expect(result.blocked_reasons).toEqual({ revision_stale: 1 });
    expect(state.tasks).toHaveLength(0);
    expect(state.occurrences).toHaveLength(0);
    expect(state.activity).toHaveLength(0);
    expect(state.nextTaskNumber).toBe(1);
    expect(state.series[0]!.next_local_date).toBe('2024-01-08');
  });

  it('parks a series on authority loss and does not reactivate it after a bare regrant', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    const access = state.access.find(
      (row) => row.principal_id === authorizerA,
    )!;
    // Revoke the authoriser's in-project write before the pass runs.
    state.access = state.access.filter(
      (row) => row.principal_id !== authorizerA,
    );
    const db = new FakeDb(state);

    const lost = await runRecurrencePass(db.pool(), { now: fixedNow });
    expect(lost.blocked_reasons).toEqual({ authority_lost: 1 });
    expect(state.tasks).toHaveLength(0);
    expect(state.series[0]!.state).toBe('paused');
    expect(state.series[0]!.next_local_date).toBeNull();

    // A bare regrant of the same role must not implicitly resume the series.
    state.access.push(access);
    const regranted = await runRecurrencePass(db.pool(), { now: fixedNow });
    expect(regranted.visited).toBe(0);
    expect(state.tasks).toHaveLength(0);
    expect(state.series[0]!.state).toBe('paused');

    // Nor may an explicit resume reuse the old revoked revision.
    await expect(
      resumeRecurrenceSeries(
        db.pool(),
        sessionActor(authorizerA),
        'resume-key',
        {
          project_id: projectId,
          series_id: seriesOne,
          version: state.series[0]!.version as number,
        },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.series[0]!.state).toBe('paused');
    expect(state.tasks).toHaveLength(0);
  });
});

describe('WP12 recurrence authority', () => {
  it('refuses an edit by a writer who is not the current revision authoriser', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    const db = new FakeDb(state);

    await expect(
      editRecurrenceSeries(db.pool(), sessionActor(writerB), 'edit-key', {
        project_id: projectId,
        series_id: seriesOne,
        version: 1,
        planned: { title: 'Rewritten' },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.revisions).toHaveLength(1);
  });

  it('refuses to resume on a stale authorisation', async () => {
    const state = baseState();
    state.series.push(series(seriesOne, { state: 'paused' }));
    state.revisions.push(revision(seriesOne));
    // The current revision authoriser has lost in-project write access.
    state.access = state.access.filter(
      (row) => row.principal_id !== authorizerA,
    );
    const db = new FakeDb(state);

    await expect(
      resumeRecurrenceSeries(db.pool(), sessionActor(writerB), 'resume-key', {
        project_id: projectId,
        series_id: seriesOne,
        version: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.series[0]!.state).toBe('paused');
  });

  it('preserves a manually paused state across an explicit reauthorisation', async () => {
    const state = baseState();
    state.series.push(series(seriesOne, { state: 'paused' }));
    state.revisions.push(revision(seriesOne));
    const db = new FakeDb(state);

    await reauthorizeRecurrenceSeries(
      db.pool(),
      sessionActor(writerB),
      'reauthorize-key',
      { project_id: projectId, series_id: seriesOne, version: 1 },
    );

    expect(state.series[0]!.state).toBe('paused');
    expect(state.series[0]!.next_local_date).toBe('2024-01-08');
    expect(state.revisions).toHaveLength(2);
    expect(state.revisions[1]!.created_by_id).toBe(writerB);
  });

  it('refuses an edit of a revision parked by an authority loss', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    const access = state.access.find(
      (row) => row.principal_id === authorizerA,
    )!;
    state.access = state.access.filter(
      (row) => row.principal_id !== authorizerA,
    );
    const db = new FakeDb(state);
    await runRecurrencePass(db.pool(), { now: fixedNow });

    // The authoriser is regranted, yet the parked revision stays frozen.
    state.access.push(access);
    await expect(
      editRecurrenceSeries(db.pool(), sessionActor(authorizerA), 'edit-key', {
        project_id: projectId,
        series_id: seriesOne,
        version: state.series[0]!.version as number,
        planned: { title: 'Rewritten' },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.revisions).toHaveLength(1);
  });

  it('keeps a parked series paused through reauthorisation and resumes on the new revision', async () => {
    const state = baseState();
    state.series.push(series(seriesOne));
    state.revisions.push(revision(seriesOne));
    const access = state.access.find(
      (row) => row.principal_id === authorizerA,
    )!;
    state.access = state.access.filter(
      (row) => row.principal_id !== authorizerA,
    );
    const db = new FakeDb(state);
    const lost = await runRecurrencePass(db.pool(), { now: fixedNow });
    expect(lost.blocked_reasons).toEqual({ authority_lost: 1 });
    state.access.push(access);

    // An explicit scoped reauthorisation is the only way past the park.
    await reauthorizeRecurrenceSeries(
      db.pool(),
      sessionActor(writerB),
      'reauthorize-key',
      {
        project_id: projectId,
        series_id: seriesOne,
        version: state.series[0]!.version as number,
      },
    );
    expect(state.series[0]!.state).toBe('paused');
    expect(state.revisions).toHaveLength(2);
    expect(state.revisions[1]!.created_by_id).toBe(writerB);

    // A separate prospective resume now runs on the newly authorised revision.
    await resumeRecurrenceSeries(
      db.pool(),
      sessionActor(writerB),
      'resume-key',
      {
        project_id: projectId,
        series_id: seriesOne,
        version: state.series[0]!.version as number,
      },
    );
    expect(state.series[0]!.state).toBe('active');
    expect(state.series[0]!.next_local_date).toBe('2024-01-11');
    expect(state.series[0]!.skipped_through_local_date).toBe('2024-01-10');
  });
});
