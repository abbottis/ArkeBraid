import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  REMINDER_STALE_PROGRESS_MS,
  getReminderPreferences,
  reminderSuppressionCode,
  runReminderPass,
  updateReminderPreferences,
} from './reminders.js';
import type { Actor } from './context.js';
import type { ReminderKind } from '@arkebraid/contracts';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const recipientA = '00000000-0000-4000-8000-000000000010';
const recipientB = '00000000-0000-4000-8000-000000000011';
const recipientC = '00000000-0000-4000-8000-000000000012';
const projectA = '00000000-0000-4000-8000-000000000020';
const taskId = '00000000-0000-4000-8000-000000000030';
const questionId = '00000000-0000-4000-8000-000000000031';
const reviewId = '00000000-0000-4000-8000-000000000032';
const notificationId = '00000000-0000-4000-8000-000000000040';
const generation = '9';

interface Candidate {
  kind: ReminderKind;
  subject_id: string;
  project_id: string;
  task_id: string | null;
  question_id: string | null;
  review_request_id: string | null;
  claim_generation: string | null;
  source_version: number | null;
  task_version: number | null;
  expected_task_version: number | null;
  request_task_version: number | null;
  recipient_id?: string;
}

interface Recipient {
  workspace_id: string;
  principal_id: string;
  timezone: string;
  locale: 'en' | 'de' | 'es' | 'fr';
  due_tasks: boolean;
  unanswered_questions: boolean;
  review_pending: boolean;
  stale_progress: boolean;
}

interface State {
  recipients: Recipient[];
  candidates: Partial<Record<ReminderKind, Candidate[]>>;
  occurrences: Map<string, string | null>;
  notifications: Array<Record<string, unknown>>;
  channels: Array<{ channel: 'email' | 'telegram'; binding_id: string }>;
  deliveries: Array<Record<string, unknown>>;
  suppression: string | null;
  lastSuppressionSql: string;
}

function recipient(
  principalId: string,
  all = true,
  projectId = projectA,
): Recipient {
  return {
    workspace_id: workspaceId,
    principal_id: principalId,
    timezone: 'UTC',
    locale: 'en',
    due_tasks: all,
    unanswered_questions: all,
    review_pending: all,
    stale_progress: all,
    ...(projectId === projectA ? {} : {}),
  };
}

function candidate(kind: ReminderKind, projectId = projectA): Candidate {
  return {
    kind,
    subject_id:
      kind === 'due_tasks'
        ? taskId
        : kind === 'unanswered_questions'
          ? questionId
          : kind === 'review_pending'
            ? reviewId
            : generation,
    project_id: projectId,
    task_id:
      kind === 'unanswered_questions'
        ? null
        : kind === 'review_pending'
          ? taskId
          : taskId,
    question_id: kind === 'unanswered_questions' ? questionId : null,
    review_request_id: kind === 'review_pending' ? reviewId : null,
    claim_generation: kind === 'stale_progress' ? generation : null,
    source_version: 3,
    task_version: kind === 'review_pending' ? 5 : 4,
    expected_task_version: kind === 'review_pending' ? 4 : null,
    request_task_version: kind === 'review_pending' ? 4 : null,
    recipient_id: recipientA,
  };
}

function occurrenceKey(
  kind: ReminderKind,
  subjectId: string,
  localDate: string,
) {
  return `${kind}:${subjectId}:${localDate}`;
}

function stateWith(
  candidates: Partial<Record<ReminderKind, Candidate[]>>,
): State {
  return {
    recipients: [recipient(recipientA)],
    candidates,
    occurrences: new Map(),
    notifications: [],
    channels: [],
    deliveries: [],
    suppression: null,
    lastSuppressionSql: '',
  };
}

function sqlKind(sql: string): ReminderKind {
  const match = sql.match(/'([a-z_]+)' AS kind/);
  if (match === null) throw new Error(`candidate SQL omits kind: ${sql}`);
  return match[1] as ReminderKind;
}

function route(state: State, rawSql: string, params: readonly unknown[]) {
  const sql = rawSql.replace(/\s+/g, ' ').trim();
  const empty = { rows: [] as Record<string, unknown>[], rowCount: 0 };
  if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return empty;
  if (sql.startsWith('SET LOCAL')) return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.startsWith('SELECT clock_timestamp()'))
    return {
      rows: [{ now: new Date('2026-12-16T00:00:00.000Z') }],
      rowCount: 1,
    };

  if (sql.startsWith('SELECT rp.workspace_id')) {
    const afterWorkspace = params[0] as string | null;
    const afterPrincipal = params[1] as string | null;
    const limit = Number(params[2]);
    const rows = state.recipients
      .filter(
        (entry) =>
          afterWorkspace === null ||
          entry.workspace_id > afterWorkspace ||
          (entry.workspace_id === afterWorkspace &&
            entry.principal_id > (afterPrincipal ?? '')),
      )
      .sort((a, b) =>
        a.workspace_id === b.workspace_id
          ? a.principal_id.localeCompare(b.principal_id)
          : a.workspace_id.localeCompare(b.workspace_id),
      )
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }

  if (
    sql.includes('FROM public.tasks t') &&
    sql.includes('JOIN public.projects p') &&
    sql.includes('ORDER BY t.due_date')
  ) {
    return {
      rows: (state.candidates.due_tasks ?? [])
        .filter(
          (entry) =>
            (entry.recipient_id ?? recipientA) === params[1] &&
            state.occurrences.get(
              occurrenceKey(entry.kind, entry.subject_id, String(params[2])),
            ) === undefined,
        )
        .map((entry) => ({ ...entry, kind: sqlKind(sql) })),
      rowCount: state.candidates.due_tasks?.length ?? 0,
    };
  }
  if (
    sql.includes('FROM public.questions q') &&
    sql.includes('ORDER BY q.created_at')
  ) {
    return {
      rows: (state.candidates.unanswered_questions ?? [])
        .filter(
          (entry) =>
            (entry.recipient_id ?? recipientA) === params[1] &&
            state.occurrences.get(
              occurrenceKey(entry.kind, entry.subject_id, String(params[2])),
            ) === undefined,
        )
        .map((entry) => ({ ...entry, kind: sqlKind(sql) })),
      rowCount: state.candidates.unanswered_questions?.length ?? 0,
    };
  }
  if (
    sql.includes('FROM public.task_review_pending q') &&
    sql.includes('JOIN public.task_reviews r') &&
    sql.includes('ORDER BY q.created_at')
  ) {
    return {
      rows: (state.candidates.review_pending ?? [])
        .filter(
          (entry) =>
            (entry.recipient_id ?? recipientA) === params[1] &&
            state.occurrences.get(
              occurrenceKey(entry.kind, entry.subject_id, String(params[2])),
            ) === undefined,
        )
        .map((entry) => ({ ...entry, kind: sqlKind(sql) })),
      rowCount: state.candidates.review_pending?.length ?? 0,
    };
  }
  if (
    sql.includes('FROM public.claims c') &&
    sql.includes('ORDER BY last_activity')
  ) {
    return {
      rows: (state.candidates.stale_progress ?? [])
        .filter(
          (entry) =>
            (entry.recipient_id ?? recipientA) === params[1] &&
            state.occurrences.get(
              occurrenceKey(entry.kind, entry.subject_id, String(params[2])),
            ) === undefined,
        )
        .map((entry) => ({ ...entry, kind: sqlKind(sql) })),
      rowCount: state.candidates.stale_progress?.length ?? 0,
    };
  }

  if (sql.includes('SELECT rp.due_tasks,rp.unanswered_questions')) {
    const row = state.recipients.find(
      (entry) => entry.principal_id === params[1],
    );
    return row === undefined
      ? empty
      : {
          rows: [
            {
              due_tasks: row.due_tasks,
              unanswered_questions: row.unanswered_questions,
              review_pending: row.review_pending,
              stale_progress: row.stale_progress,
              locale: row.locale,
              timezone: row.timezone,
            },
          ],
          rowCount: 1,
        };
  }
  if (sql.includes('FROM public.memberships m') && sql.includes('AS read'))
    return {
      rows: [{ role: 'owner', read: true, write: true, maintainer: true }],
      rowCount: 1,
    };
  if (sql.startsWith('SELECT status FROM public.projects'))
    return { rows: [{ status: 'active' }], rowCount: 1 };

  if (sql.includes('SELECT t.version FROM public.tasks t'))
    return { rows: [{ version: 4 }], rowCount: 1 };
  if (sql.includes('SELECT q.version FROM public.questions q'))
    return { rows: [{ version: 3 }], rowCount: 1 };
  if (sql.includes('SELECT r.request_version'))
    return {
      rows: [
        {
          request_version: 3,
          request_task_version: 4,
          expected_task_version: 4,
          pending_expected_task_version: 4,
          requested_by_id: recipientB,
          restored: false,
          current_task_version: 5,
          lifecycle: 'open',
          trashed_at: null,
        },
      ],
      rowCount: 1,
    };
  if (sql.includes('SELECT state,last_progress_at,acquired_at'))
    return {
      rows: [
        {
          state: 'active',
          last_progress_at: new Date('2026-12-01T00:00:00.000Z'),
          acquired_at: new Date('2026-12-01T00:00:00.000Z'),
          task_id: taskId,
          project_id: projectA,
        },
      ],
      rowCount: 1,
    };
  if (sql.includes('SELECT version,lifecycle,trashed_at FROM public.tasks'))
    return {
      rows: [{ version: 4, lifecycle: 'in_progress', trashed_at: null }],
      rowCount: 1,
    };
  if (sql.includes('SELECT task_id FROM public.task_review_pending'))
    return empty;

  if (sql.startsWith('WITH eligible AS')) {
    // The system actor label is constant and must stay a typed parameter so
    // jsonb_build_object can resolve it at PREPARE time.
    if (!sql.includes("'actorName',$8::text"))
      throw new Error(
        'reminder delivery payload must cast the system actor label',
      );
    if (params[7] !== 'ArkeBraid')
      throw new Error(
        'reminder delivery payload must keep the system actor label',
      );
    const delivered = state.channels.map((channel) => ({
      notification_id: params[3],
      channel: channel.channel,
      binding_id: channel.binding_id,
      locale: params[4],
    }));
    state.deliveries.push(...delivered);
    return { rows: [], rowCount: delivered.length };
  }
  if (
    sql.includes('AS code') &&
    sql.includes('FROM public.reminder_occurrences o')
  ) {
    state.lastSuppressionSql = sql;
    return {
      rows: state.suppression === null ? [] : [{ code: state.suppression }],
      rowCount: state.suppression === null ? 0 : 1,
    };
  }
  if (sql.startsWith('INSERT INTO public.reminder_occurrences')) {
    const key = occurrenceKey(
      String(params[3]) as ReminderKind,
      String(params[4]),
      String(params[10]),
    );
    if (state.occurrences.has(key)) return empty;
    state.occurrences.set(key, null);
    return { rows: [{ notification_id: null }], rowCount: 1 };
  }
  if (sql.startsWith('INSERT INTO public.notifications')) {
    const row = {
      id: `00000000-0000-4000-8000-${String(
        state.notifications.length + 1,
      ).padStart(12, '0')}`,
      project_id: params[1],
      question_id: params[2],
      task_id: params[3],
      recipient_id: params[4],
      actor_id: null,
      event: params[5],
      question_version: params[6],
      task_version: params[7],
      locale: params[8],
    };
    state.notifications.push(row);
    return { rows: [{ id: row.id }], rowCount: 1 };
  }
  if (sql.startsWith('UPDATE public.reminder_occurrences')) {
    const key = occurrenceKey(
      String(params[4]) as ReminderKind,
      String(params[5]),
      String(params[6]),
    );
    if (!state.occurrences.has(key)) return empty;
    state.occurrences.set(key, String(params[0]));
    return { rows: [], rowCount: 1 };
  }
  throw new Error(`Unrouted reminder SQL: ${sql}`);
}

function fakePool(state: State): Pool {
  return {
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, sql, params ?? []),
    connect: async () =>
      ({
        query: async (sql: string, params?: readonly unknown[]) =>
          route(state, sql, params ?? []),
        release: () => {},
        on: () => {},
        off: () => {},
      }) as unknown as PoolClient,
  } as unknown as Pool;
}

const now = new Date('2026-12-16T00:00:00.000Z');

describe('bounded reminder pass', () => {
  it('emits one inbox record per source with no actor and no silent delivery', async () => {
    const state = stateWith({
      due_tasks: [candidate('due_tasks')],
      unanswered_questions: [candidate('unanswered_questions')],
      review_pending: [candidate('review_pending')],
      stale_progress: [candidate('stale_progress')],
    });
    const result = await runReminderPass(fakePool(state), { now });
    expect(result.emitted).toBe(4);
    expect(result.recipients).toBe(1);
    expect(state.notifications.map((row) => row.event).sort()).toEqual([
      'question_unanswered_reminder',
      'task_due_reminder',
      'task_progress_stale_reminder',
      'task_review_pending_reminder',
    ]);
    expect(state.notifications.every((row) => row.actor_id === null)).toBe(
      true,
    );
    expect(state.occurrences.size).toBe(4);
    // No verified channel means the reminder stays inbox-only.
    expect(state.deliveries).toEqual([]);
    const review = state.notifications.find(
      (row) => row.event === 'task_review_pending_reminder',
    );
    expect(review?.task_version).toBe(5);
  });

  it('uses one fixed 168-hour staleness threshold across a daylight-saving boundary', async () => {
    // America/New_York springs forward on 2026-03-08: seven local calendar
    // days from 07:00 EST is 167 elapsed hours. Calendar-day arithmetic would
    // mark a 167-hour-old progress entry stale; the fixed threshold does not.
    const lastProgress = new Date('2026-03-08T12:00:00.000Z');
    const nextSunday = new Date('2026-03-15T11:00:00.000Z');
    expect(nextSunday.getTime() - lastProgress.getTime()).toBe(167 * 3_600_000);
    expect(nextSunday.getTime() - lastProgress.getTime()).toBeLessThan(
      REMINDER_STALE_PROGRESS_MS,
    );
    const state = stateWith({});
    await reminderSuppressionCode(fakePool(state), workspaceId, notificationId);
    expect(state.lastSuppressionSql).toContain("INTERVAL '168 hours'");
    expect(state.lastSuppressionSql).not.toContain("INTERVAL '7 days'");
  });

  it('queues one bounded delivery per verified enabled channel', async () => {
    const state = stateWith({ due_tasks: [candidate('due_tasks')] });
    state.channels = [
      { channel: 'email', binding_id: 'email-binding' },
      { channel: 'telegram', binding_id: 'telegram-binding' },
    ];
    const result = await runReminderPass(fakePool(state), { now });
    expect(result.emitted).toBe(1);
    expect(state.deliveries.map((delivery) => delivery.channel).sort()).toEqual(
      ['email', 'telegram'],
    );
    expect(state.deliveries.every((delivery) => delivery.binding_id)).toBe(
      true,
    );
  });

  it('returns typed suppression reasons only from a live occurrence', async () => {
    const state = stateWith({});
    const pool = fakePool(state);
    expect(
      await reminderSuppressionCode(pool, workspaceId, notificationId),
    ).toBe('reminder_source_ineligible');
    state.suppression = 'reminder_optout';
    expect(
      await reminderSuppressionCode(pool, workspaceId, notificationId),
    ).toBe('reminder_optout');
  });

  it('stops between candidates when the shutdown signal aborts', async () => {
    const state = stateWith({
      due_tasks: [
        candidate('due_tasks'),
        {
          ...candidate('due_tasks'),
          subject_id: '00000000-0000-4000-8000-000000000033',
        },
      ],
    });
    const base = fakePool(state);
    const controller = new AbortController();
    const pool = {
      ...base,
      connect: async () => {
        const client = await base.connect();
        return {
          ...client,
          query: async (sql: string, params?: readonly unknown[]) => {
            const result = await client.query(sql, (params ?? []) as unknown[]);
            if (sql.includes('INSERT INTO public.notifications'))
              controller.abort();
            return result;
          },
        };
      },
    } as Pool;
    const result = await runReminderPass(pool, {
      now,
      signal: controller.signal,
      limits: { total: 10, perKind: 2 },
    });
    expect(result.emitted).toBe(1);
    // The recipient is not marked visited, so the next tick starts before it.
    expect(result.cursor).toBeNull();
    expect(state.notifications).toHaveLength(1);
  });

  it('selects the exact known kind in every candidate SQL branch', async () => {
    const state = stateWith({
      due_tasks: [candidate('due_tasks')],
      unanswered_questions: [candidate('unanswered_questions')],
      review_pending: [candidate('review_pending')],
      stale_progress: [candidate('stale_progress')],
    });
    const base = fakePool(state);
    const queries: string[] = [];
    const pool = {
      ...base,
      query: async (sql: string, params?: readonly unknown[]) => {
        queries.push(sql);
        return base.query(sql, (params ?? []) as unknown[]);
      },
    } as Pool;
    await runReminderPass(pool, { now });
    for (const kind of [
      'due_tasks',
      'unanswered_questions',
      'review_pending',
      'stale_progress',
    ])
      expect(queries.some((query) => query.includes(`'${kind}' AS kind`))).toBe(
        true,
      );
  });

  it('does not let two zero-emission recipients hide a later recipient', async () => {
    const target = candidate('due_tasks');
    target.recipient_id = recipientC;
    const state = stateWith({ due_tasks: [target] });
    state.recipients = [
      recipient(recipientA),
      recipient(recipientB),
      recipient(recipientC),
    ];
    const pool = fakePool(state);
    const limits = { recipients: 1, recipientPages: 1, perKind: 1, total: 10 };

    const first = await runReminderPass(pool, { now, limits });
    expect(first.emitted).toBe(0);
    expect(first.cursor).toEqual({
      workspace_id: workspaceId,
      principal_id: recipientA,
    });

    const second = await runReminderPass(pool, {
      now,
      limits,
      cursor: first.cursor,
    });
    expect(second.emitted).toBe(0);
    expect(second.cursor?.principal_id).toBe(recipientB);

    const third = await runReminderPass(pool, {
      now,
      limits,
      cursor: second.cursor,
    });
    expect(third.emitted).toBe(1);
    expect(state.notifications[0]?.recipient_id).toBe(recipientC);
  });

  it('keeps a recipient when the total cap is reached mid-recipient', async () => {
    const state = stateWith({
      due_tasks: [candidate('due_tasks')],
      unanswered_questions: [candidate('unanswered_questions')],
    });
    const pool = fakePool(state);
    const limits = { total: 1, perKind: 1 };

    const first = await runReminderPass(pool, { now, limits });
    expect(first.emitted).toBe(1);
    expect(first.cursor).toBeNull();

    const second = await runReminderPass(pool, {
      now,
      limits,
      cursor: first.cursor,
    });
    expect(second.emitted).toBe(1);
    expect(state.notifications.map((row) => row.event).sort()).toEqual([
      'question_unanswered_reminder',
      'task_due_reminder',
    ]);
  });

  it('deduplicates the same source and local day across ticks', async () => {
    const state = stateWith({ due_tasks: [candidate('due_tasks')] });
    const pool = fakePool(state);
    const first = await runReminderPass(pool, { now });
    const second = await runReminderPass(pool, { now, cursor: first.cursor });
    expect(first.emitted).toBe(1);
    expect(second.emitted).toBe(0);
    expect(state.notifications).toHaveLength(1);
    expect(state.occurrences.size).toBe(1);
  });
});

interface PreferenceState {
  row: {
    due_tasks: boolean;
    unanswered_questions: boolean;
    review_pending: boolean;
    stale_progress: boolean;
    version: number;
  } | null;
  sessionValid: boolean[];
  sessionCalls: number;
  inserted: boolean;
}

function settingsPool(state: PreferenceState): Pool {
  const empty = { rows: [] as Record<string, unknown>[], rowCount: 0 };
  const query = (sql: string, params: readonly unknown[] = []) => {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK')
      return empty;
    if (text.startsWith('SET LOCAL')) return empty;
    if (text.includes('pg_advisory_xact_lock')) return empty;
    if (text.includes('FROM public.auth_accounts WHERE workspace_id'))
      return { rows: [{ id: 'credential' }], rowCount: 1 };
    if (text.includes('SELECT kind, status FROM public.principals'))
      return { rows: [{ kind: 'human', status: 'active' }], rowCount: 1 };
    if (text.includes('SELECT role FROM public.memberships'))
      return { rows: [{ role: 'owner' }], rowCount: 1 };
    if (text.includes('FROM public.sessions WHERE session_hash'))
      return { rows: [{ session_hash: params[0] }], rowCount: 1 };
    if (text.includes('JOIN public.sessions AS s')) {
      const valid = state.sessionValid[state.sessionCalls++] ?? true;
      return valid ? { rows: [{ id: 'credential' }], rowCount: 1 } : empty;
    }
    if (text.includes('FROM public.reminder_preferences')) {
      if (state.row === null) return empty;
      return { rows: [{ ...state.row }], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO public.reminder_preferences')) {
      state.inserted = true;
      state.row = {
        due_tasks: Boolean(params[2]),
        unanswered_questions: Boolean(params[3]),
        review_pending: Boolean(params[4]),
        stale_progress: Boolean(params[5]),
        version: 1,
      };
      return { rows: [{ ...state.row }], rowCount: 1 };
    }
    if (text.startsWith('UPDATE public.reminder_preferences')) {
      if (state.row === null) return empty;
      state.row = {
        due_tasks: Boolean(params[2]),
        unanswered_questions: Boolean(params[3]),
        review_pending: Boolean(params[4]),
        stale_progress: Boolean(params[5]),
        version: state.row.version + 1,
      };
      return { rows: [{ ...state.row }], rowCount: 1 };
    }
    throw new Error(`Unrouted settings SQL: ${text}`);
  };
  return {
    query: async (sql: string, params?: readonly unknown[]) =>
      query(sql, params),
    connect: async () =>
      ({
        query: async (sql: string, params?: readonly unknown[]) =>
          query(sql, params),
        release: () => {},
        on: () => {},
        off: () => {},
      }) as unknown as PoolClient,
  } as unknown as Pool;
}

const settingsActor: Actor = {
  workspaceId,
  principalId: recipientA,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash: 'a'.repeat(64),
    generation: '1',
  },
};

describe('human reminder opt-in settings', () => {
  it('returns version zero defaults when no row exists', async () => {
    const state: PreferenceState = {
      row: null,
      sessionValid: [],
      sessionCalls: 0,
      inserted: false,
    };
    const preferences = await getReminderPreferences(
      settingsPool(state),
      settingsActor,
    );
    expect(preferences).toEqual({
      reminders: {
        due_tasks: false,
        unanswered_questions: false,
        review_pending: false,
        stale_progress: false,
      },
      version: 0,
    });
  });

  it('creates the first row only from an explicit patch at version zero', async () => {
    const state: PreferenceState = {
      row: null,
      sessionValid: [],
      sessionCalls: 0,
      inserted: false,
    };
    const preferences = await updateReminderPreferences(
      settingsPool(state),
      settingsActor,
      0,
      { due_tasks: true },
    );
    expect(state.inserted).toBe(true);
    expect(preferences).toEqual({
      reminders: {
        due_tasks: true,
        unanswered_questions: false,
        review_pending: false,
        stale_progress: false,
      },
      version: 1,
    });
  });

  it('rejects a stale If-Match version before mutation', async () => {
    const state: PreferenceState = {
      row: {
        due_tasks: false,
        unanswered_questions: false,
        review_pending: false,
        stale_progress: false,
        version: 2,
      },
      sessionValid: [],
      sessionCalls: 0,
      inserted: false,
    };
    await expect(
      updateReminderPreferences(settingsPool(state), settingsActor, 1, {
        due_tasks: true,
      }),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
  });

  it('rechecks the session under the preference row lock', async () => {
    const state: PreferenceState = {
      row: {
        due_tasks: false,
        unanswered_questions: false,
        review_pending: false,
        stale_progress: false,
        version: 1,
      },
      // fenceActor's currentProof succeeds; the locked-row recheck fails.
      sessionValid: [true, false],
      sessionCalls: 0,
      inserted: false,
    };
    await expect(
      updateReminderPreferences(settingsPool(state), settingsActor, 1, {
        due_tasks: true,
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(state.row?.due_tasks).toBe(false);
  });
});
