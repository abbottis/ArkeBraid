import {
  canonicalTimezone,
  reminderPreferencesPatchSchema,
  reminderPreferencesResponseSchema,
  type ReminderKind,
  type ReminderPreferences,
  type ReminderPreferencesResponse,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import {
  asActor,
  currentProof,
  DomainError,
  lockProject,
  MAX_VERSION,
  positiveVersion,
  transaction,
  type Actor,
  type Pool,
} from './context.js';

/**
 * A saved progress entry older than this is stale. The threshold is a fixed
 * 168 elapsed hours (seven 24-hour days), not calendar days: `INTERVAL '7
 * days'` on a timestamptz is calendar arithmetic in the session zone and would
 * shift across a daylight-saving boundary. The same fixed interval is used in
 * selection and in delivery suppression so two workers make the same
 * observation; it is never inferred from the claim or treated as liveness.
 */
export const REMINDER_STALE_PROGRESS_MS = 7 * 24 * 60 * 60 * 1000;
const staleProgressInterval = '168 hours';

/**
 * A pass is deliberately small and positional. Recipients are selected in
 * stable `(workspace_id, principal_id)` keyset order, and the instance-local
 * cursor advances only over fully visited recipients, so a recipient with no
 * candidate cannot hide later recipients and a cap reached mid-recipient keeps
 * that recipient for the next tick. No database row or module-global state is
 * added.
 */
export const REMINDER_PASS_LIMITS = {
  recipients: 25,
  recipientPages: 4,
  perKind: 8,
  total: 100,
} as const;

const preferenceColumns =
  'due_tasks,unanswered_questions,review_pending,stale_progress,version';

const emptyPreferences: ReminderPreferences = {
  due_tasks: false,
  unanswered_questions: false,
  review_pending: false,
  stale_progress: false,
};

function asHuman<T>(
  pool: Pool,
  actor: Actor,
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  return asActor(pool, actor, undefined, (client, current) => {
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    return run(client, current);
  });
}

interface ReminderPreferenceRow extends ReminderPreferences {
  version: number;
}

function reminderResponse(
  row: ReminderPreferenceRow | undefined,
): ReminderPreferencesResponse {
  return reminderPreferencesResponseSchema.parse({
    reminders: row
      ? {
          due_tasks: row.due_tasks,
          unanswered_questions: row.unanswered_questions,
          review_pending: row.review_pending,
          stale_progress: row.stale_progress,
        }
      : emptyPreferences,
    version: row?.version ?? 0,
  });
}

export async function getReminderPreferences(
  pool: Pool,
  actor: Actor,
): Promise<ReminderPreferencesResponse> {
  return asHuman(pool, actor, async (client, current) => {
    const { rows } = await client.query<ReminderPreferenceRow>(
      `SELECT ${preferenceColumns} FROM public.reminder_preferences
      WHERE workspace_id=$1 AND principal_id=$2`,
      [current.workspaceId, current.principalId],
    );
    return reminderResponse(rows[0]);
  });
}

export async function updateReminderPreferences(
  pool: Pool,
  actor: Actor,
  expectedVersion: number,
  suppliedPatch: unknown,
): Promise<ReminderPreferencesResponse> {
  if (expectedVersion !== 0 && !positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const patch = reminderPreferencesPatchSchema.safeParse(suppliedPatch);
  if (!patch.success) throw new DomainError('validation_failed');
  return asHuman(pool, actor, async (client, current) => {
    const { rows } = await client.query<ReminderPreferenceRow>(
      `SELECT ${preferenceColumns} FROM public.reminder_preferences
      WHERE workspace_id=$1 AND principal_id=$2 FOR UPDATE`,
      [current.workspaceId, current.principalId],
    );
    const previous = rows[0];
    if ((previous?.version ?? 0) !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (expectedVersion === MAX_VERSION)
      throw new DomainError('service_unavailable');
    // The session is rechecked under the row lock, so a concurrent rotation
    // cannot update the opt-in with an already-revoked session.
    await currentProof(client, current);
    const next: ReminderPreferences = {
      due_tasks: patch.data.due_tasks ?? previous?.due_tasks ?? false,
      unanswered_questions:
        patch.data.unanswered_questions ??
        previous?.unanswered_questions ??
        false,
      review_pending:
        patch.data.review_pending ?? previous?.review_pending ?? false,
      stale_progress:
        patch.data.stale_progress ?? previous?.stale_progress ?? false,
    };
    if (previous === undefined) {
      const inserted = await client.query<ReminderPreferenceRow>(
        `INSERT INTO public.reminder_preferences
          (workspace_id,principal_id,due_tasks,unanswered_questions,review_pending,stale_progress,version)
        VALUES ($1,$2,$3,$4,$5,$6,1)
        ON CONFLICT (workspace_id,principal_id) DO NOTHING
        RETURNING ${preferenceColumns}`,
        [
          current.workspaceId,
          current.principalId,
          next.due_tasks,
          next.unanswered_questions,
          next.review_pending,
          next.stale_progress,
        ],
      );
      if (inserted.rows[0] === undefined)
        throw new DomainError('conflict_stale_version');
      return reminderResponse(inserted.rows[0]);
    }
    const updated = await client.query<ReminderPreferenceRow>(
      `UPDATE public.reminder_preferences
      SET due_tasks=$3,unanswered_questions=$4,review_pending=$5,stale_progress=$6,
        version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND principal_id=$2 AND version=$7
      RETURNING ${preferenceColumns}`,
      [
        current.workspaceId,
        current.principalId,
        next.due_tasks,
        next.unanswered_questions,
        next.review_pending,
        next.stale_progress,
        expectedVersion,
      ],
    );
    if (updated.rows[0] === undefined)
      throw new DomainError('conflict_stale_version');
    return reminderResponse(updated.rows[0]);
  });
}

/** The recipient's current local calendar day from server time, never a client value. */
export function reminderLocalDate(now: Date, timezone: string): string {
  const zone = canonicalTimezone(timezone) ?? 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

interface RecipientRow {
  workspace_id: string;
  principal_id: string;
  timezone: string;
  locale: 'en' | 'de' | 'es' | 'fr';
  due_tasks: boolean;
  unanswered_questions: boolean;
  review_pending: boolean;
  stale_progress: boolean;
}

interface CandidateRow {
  kind: ReminderKind;
  subject_id: string;
  project_id: string;
  task_id: string | null;
  question_id: string | null;
  review_request_id: string | null;
  claim_generation: string | null;
  source_version: number | null;
  task_version: number | null;
  /** Live pending-review pointer version; null for other kinds. */
  expected_task_version: number | null;
  /** Immutable request's task revision; null for other kinds. */
  request_task_version: number | null;
}

const candidateColumns = `'due_tasks' AS kind,t.id AS subject_id,t.project_id,
  t.id AS task_id,NULL::uuid AS question_id,NULL::uuid AS review_request_id,
  NULL::uuid AS claim_generation,t.version AS source_version,
  t.version AS task_version,NULL::integer AS expected_task_version,
  NULL::integer AS request_task_version`;

async function candidates(
  pool: Pool,
  workspaceId: string,
  recipientId: string,
  localDate: string,
  now: Date,
  kind: ReminderKind,
  limit: number,
): Promise<CandidateRow[]> {
  if (limit <= 0) return [];
  const guard = (rows: CandidateRow[]): CandidateRow[] => {
    // The SQL, not the caller's requested kind, is the source of this value.
    if (rows.some((row) => row.kind !== kind)) {
      throw new DomainError('service_unavailable');
    }
    return rows;
  };
  if (kind === 'due_tasks') {
    const { rows } = await pool.query<CandidateRow>(
      `SELECT ${candidateColumns}
      FROM public.tasks t
      JOIN public.projects p ON p.workspace_id=t.workspace_id AND p.id=t.project_id
      JOIN public.memberships m ON m.workspace_id=t.workspace_id AND m.principal_id=t.assignee_id
      JOIN public.principals pr ON pr.workspace_id=t.workspace_id AND pr.id=t.assignee_id
      WHERE t.workspace_id=$1 AND t.assignee_id=$2
        AND t.due_date IS NOT NULL AND t.due_date <= $3::date
        AND t.lifecycle IN ('open','in_progress') AND t.trashed_at IS NULL
        AND p.status='active' AND m.role IN ('owner','member')
        AND pr.kind='human' AND pr.status='active'
        AND (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
          WHERE pa.workspace_id=t.workspace_id AND pa.project_id=t.project_id
            AND pa.principal_id=t.assignee_id AND pa.level='write'))
        AND NOT EXISTS (SELECT 1 FROM public.reminder_occurrences o
          WHERE o.workspace_id=$1 AND o.project_id=t.project_id
            AND o.recipient_id=$2 AND o.kind='due_tasks'
            AND o.subject_id=t.id AND o.local_date=$3::date)
      ORDER BY t.due_date,t.project_id,t.id LIMIT $4`,
      [workspaceId, recipientId, localDate, limit],
    );
    return guard(rows);
  }
  if (kind === 'unanswered_questions') {
    const { rows } = await pool.query<CandidateRow>(
      `SELECT 'unanswered_questions' AS kind,q.id AS subject_id,q.project_id,
        NULL::uuid AS task_id,q.id AS question_id,NULL::uuid AS review_request_id,
        NULL::uuid AS claim_generation,q.version AS source_version,
        NULL::integer AS task_version,NULL::integer AS expected_task_version,
        NULL::integer AS request_task_version
      FROM public.questions q
      JOIN public.projects p ON p.workspace_id=q.workspace_id AND p.id=q.project_id
      JOIN public.memberships m ON m.workspace_id=q.workspace_id AND m.principal_id=q.addressee_id
      JOIN public.principals pr ON pr.workspace_id=q.workspace_id AND pr.id=q.addressee_id
      WHERE q.workspace_id=$1 AND q.addressee_id=$2 AND q.state='open'
        AND p.status='active' AND m.role IN ('owner','member')
        AND pr.kind='human' AND pr.status='active'
        AND (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
          WHERE pa.workspace_id=q.workspace_id AND pa.project_id=q.project_id
            AND pa.principal_id=q.addressee_id AND pa.level='write'))
        AND (q.task_id IS NULL OR EXISTS (SELECT 1 FROM public.tasks qt
          WHERE qt.workspace_id=q.workspace_id AND qt.project_id=q.project_id
            AND qt.id=q.task_id AND qt.trashed_at IS NULL
            AND qt.lifecycle IN ('open','in_progress')))
        AND NOT EXISTS (SELECT 1 FROM public.reminder_occurrences o
          WHERE o.workspace_id=$1 AND o.project_id=q.project_id
            AND o.recipient_id=$2 AND o.kind='unanswered_questions'
            AND o.subject_id=q.id AND o.local_date=$3::date)
      ORDER BY q.created_at,q.project_id,q.id LIMIT $4`,
      [workspaceId, recipientId, localDate, limit],
    );
    return guard(rows);
  }
  if (kind === 'review_pending') {
    const { rows } = await pool.query<CandidateRow>(
      `SELECT 'review_pending' AS kind,r.id AS subject_id,q.project_id,
        q.task_id,NULL::uuid AS question_id,r.id AS review_request_id,
        NULL::uuid AS claim_generation,r.request_version AS source_version,
        t.version AS task_version,q.expected_task_version,
        r.task_version AS request_task_version
      FROM public.task_review_pending q
      JOIN public.task_reviews r ON r.workspace_id=q.workspace_id AND r.id=q.request_id
      JOIN public.tasks t ON t.workspace_id=q.workspace_id AND t.project_id=q.project_id AND t.id=q.task_id
      JOIN public.projects p ON p.workspace_id=q.workspace_id AND p.id=q.project_id
      JOIN public.memberships m ON m.workspace_id=q.workspace_id AND m.principal_id=$2
      JOIN public.principals pr ON pr.workspace_id=q.workspace_id AND pr.id=$2
      WHERE q.workspace_id=$1 AND r.requested_by_id <> $2 AND r.restored=false
        AND t.lifecycle IN ('open','in_progress') AND t.trashed_at IS NULL
        AND p.status='active' AND pr.kind='human' AND pr.status='active'
        AND (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
          WHERE pa.workspace_id=q.workspace_id AND pa.project_id=q.project_id
            AND pa.principal_id=$2 AND pa.level='write' AND pa.role='maintainer'))
        AND NOT EXISTS (SELECT 1 FROM public.reminder_occurrences o
          WHERE o.workspace_id=$1 AND o.project_id=q.project_id
            AND o.recipient_id=$2 AND o.kind='review_pending'
            AND o.subject_id=r.id AND o.local_date=$3::date)
      ORDER BY q.created_at,q.project_id,r.id LIMIT $4`,
      [workspaceId, recipientId, localDate, limit],
    );
    return guard(rows);
  }
  const { rows } = await pool.query<CandidateRow & { last_activity: Date }>(
    `SELECT 'stale_progress' AS kind,c.generation AS subject_id,c.project_id,
      c.task_id,NULL::uuid AS question_id,NULL::uuid AS review_request_id,
      c.generation AS claim_generation,NULL::integer AS source_version,
      t.version AS task_version,NULL::integer AS expected_task_version,
      NULL::integer AS request_task_version,
      COALESCE(c.last_progress_at,c.acquired_at) AS last_activity
    FROM public.claims c
    JOIN public.tasks t ON t.workspace_id=c.workspace_id AND t.project_id=c.project_id AND t.id=c.task_id
    JOIN public.projects p ON p.workspace_id=c.workspace_id AND p.id=c.project_id
    JOIN public.memberships m ON m.workspace_id=c.workspace_id AND m.principal_id=$2
    JOIN public.principals pr ON pr.workspace_id=c.workspace_id AND pr.id=$2
    WHERE c.workspace_id=$1 AND c.state='active'
      AND t.lifecycle='in_progress' AND t.trashed_at IS NULL
      AND p.status='active' AND pr.kind='human' AND pr.status='active'
      AND (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
        WHERE pa.workspace_id=c.workspace_id AND pa.project_id=c.project_id
          AND pa.principal_id=$2 AND pa.level='write' AND pa.role='maintainer'))
      AND NOT EXISTS (SELECT 1 FROM public.task_review_pending rp
        WHERE rp.workspace_id=c.workspace_id AND rp.project_id=c.project_id
          AND rp.task_id=c.task_id)
      AND NOT EXISTS (SELECT 1 FROM public.reminder_occurrences o
        WHERE o.workspace_id=$1 AND o.project_id=c.project_id
          AND o.recipient_id=$2 AND o.kind='stale_progress'
          AND o.subject_id=c.generation AND o.local_date=$3::date)
      AND COALESCE(c.last_progress_at,c.acquired_at) <= $4::timestamptz - $5::interval
    ORDER BY last_activity,c.project_id,c.generation LIMIT $6`,
    [
      workspaceId,
      recipientId,
      localDate,
      now.toISOString(),
      staleProgressInterval,
      limit,
    ],
  );
  return guard(rows);
}

interface EligibleRow {
  role: 'owner' | 'member';
  read: boolean;
  write: boolean;
  maintainer: boolean;
}

async function eligibleRecipient(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  recipientId: string,
): Promise<EligibleRow | undefined> {
  const { rows } = await client.query<EligibleRow>(
    `SELECT m.role,
      (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
        WHERE pa.workspace_id=m.workspace_id AND pa.project_id=$3
          AND pa.principal_id=m.principal_id)) AS read,
      (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
        WHERE pa.workspace_id=m.workspace_id AND pa.project_id=$3
          AND pa.principal_id=m.principal_id AND pa.level='write')) AS write,
      EXISTS (SELECT 1 FROM public.project_access pa
        WHERE pa.workspace_id=m.workspace_id AND pa.project_id=$3
          AND pa.principal_id=m.principal_id AND pa.level='write'
          AND pa.role='maintainer') AS maintainer
    FROM public.memberships m
    JOIN public.principals p ON p.workspace_id=m.workspace_id AND p.id=m.principal_id
    WHERE m.workspace_id=$1 AND m.principal_id=$2
      AND p.kind='human' AND p.status='active'
    FOR SHARE OF m,p`,
    [workspaceId, recipientId, projectId],
  );
  return rows[0];
}

interface OptInRow extends ReminderPreferences {
  locale: 'en' | 'de' | 'es' | 'fr';
  timezone: string;
}

const eventForKind: Record<ReminderKind, string> = {
  due_tasks: 'task_due_reminder',
  unanswered_questions: 'question_unanswered_reminder',
  review_pending: 'task_review_pending_reminder',
  stale_progress: 'task_progress_stale_reminder',
};

/**
 * The four system-attributed reminder events. They are the only events that
 * may be queued without a human actor; the outbox uses this list to apply the
 * reminder-specific scope recheck before a claim and again before dispatch.
 */
export const reminderEvents = new Set<string>(Object.values(eventForKind));

export function isReminderEvent(event: string): boolean {
  return reminderEvents.has(event);
}

/**
 * Typed suppression reasons. They are internal outbox outcomes, never a
 * provider error: a suppressed reminder is dead-lettered without a send and
 * never weakens the binding or recipient checks that already exist.
 */
export type ReminderSuppressionCode =
  | 'reminder_optout'
  | 'reminder_recipient_inactive'
  | 'reminder_project_inactive'
  | 'reminder_source_ineligible';

type ReminderQueryClient = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{
    rows: Record<string, unknown>[];
    rowCount: number | null;
  }>;
};

/**
 * Revalidates a queued reminder against live state: the exact occurrence and
 * its captured subject, the recipient's current opt-in, the project's current
 * state, and whether the source still matches the reminder kind. A relinked,
 * finished, archived or reverted source is suppressed with a typed reason.
 * It reads only; it never mutates the source or the occurrence.
 */
export async function reminderSuppressionCode(
  client: ReminderQueryClient,
  workspaceId: string,
  notificationId: string,
): Promise<ReminderSuppressionCode | null> {
  const { rows } = await client.query(
    `SELECT CASE
      WHEN o.kind='due_tasks' AND NOT COALESCE(rp.due_tasks,false)
        THEN 'reminder_optout'
      WHEN o.kind='unanswered_questions' AND NOT COALESCE(rp.unanswered_questions,false)
        THEN 'reminder_optout'
      WHEN o.kind='review_pending' AND NOT COALESCE(rp.review_pending,false)
        THEN 'reminder_optout'
      WHEN o.kind='stale_progress' AND NOT COALESCE(rp.stale_progress,false)
        THEN 'reminder_optout'
      WHEN p.status <> 'active' THEN 'reminder_project_inactive'
      WHEN NOT EXISTS (
        SELECT 1 FROM public.memberships m
        JOIN public.principals pr ON pr.workspace_id=m.workspace_id
          AND pr.id=m.principal_id
        WHERE m.workspace_id=o.workspace_id
          AND m.principal_id=o.recipient_id
          AND pr.kind='human' AND pr.status='active'
          AND (m.role='owner' OR (
            CASE WHEN o.kind IN ('due_tasks','unanswered_questions')
              THEN EXISTS (SELECT 1 FROM public.project_access pa
                WHERE pa.workspace_id=o.workspace_id
                  AND pa.project_id=o.project_id
                  AND pa.principal_id=o.recipient_id AND pa.level='write')
              ELSE EXISTS (SELECT 1 FROM public.project_access pa
                WHERE pa.workspace_id=o.workspace_id
                  AND pa.project_id=o.project_id
                  AND pa.principal_id=o.recipient_id
                  AND pa.level='write' AND pa.role='maintainer')
            END))
      ) THEN 'reminder_recipient_inactive'
      WHEN o.kind='due_tasks' AND NOT EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.workspace_id=o.workspace_id AND t.project_id=o.project_id
          AND t.id=o.task_id AND t.assignee_id=o.recipient_id
          AND t.lifecycle IN ('open','in_progress') AND t.trashed_at IS NULL
          AND t.due_date IS NOT NULL AND t.due_date <= o.local_date
      ) THEN 'reminder_source_ineligible'
      WHEN o.kind='unanswered_questions' AND NOT EXISTS (
        SELECT 1 FROM public.questions q
        WHERE q.workspace_id=o.workspace_id AND q.project_id=o.project_id
          AND q.id=o.subject_id AND q.addressee_id=o.recipient_id
          AND q.state='open'
          AND (q.task_id IS NULL OR EXISTS (SELECT 1 FROM public.tasks t
            WHERE t.workspace_id=q.workspace_id AND t.project_id=q.project_id
              AND t.id=q.task_id AND t.trashed_at IS NULL
              AND t.lifecycle IN ('open','in_progress')))
      ) THEN 'reminder_source_ineligible'
      WHEN o.kind='review_pending' AND NOT EXISTS (
        SELECT 1 FROM public.task_review_pending pending
        JOIN public.task_reviews r ON r.workspace_id=pending.workspace_id
          AND r.id=pending.request_id
        JOIN public.tasks t ON t.workspace_id=pending.workspace_id
          AND t.project_id=pending.project_id AND t.id=pending.task_id
        WHERE pending.workspace_id=o.workspace_id
          AND pending.project_id=o.project_id
          AND pending.task_id=o.task_id AND pending.request_id=o.review_request_id
          AND r.project_id=o.project_id
          AND r.request_version=o.source_version
          AND r.restored=false AND r.requested_by_id <> o.recipient_id
          AND t.lifecycle IN ('open','in_progress') AND t.trashed_at IS NULL
      ) THEN 'reminder_source_ineligible'
      WHEN o.kind='stale_progress' AND NOT EXISTS (
        SELECT 1 FROM public.claims c
        JOIN public.tasks t ON t.workspace_id=c.workspace_id
          AND t.project_id=c.project_id AND t.id=c.task_id
        WHERE c.workspace_id=o.workspace_id AND c.project_id=o.project_id
          AND c.generation=o.claim_generation
          AND c.task_id=o.task_id AND c.state='active'
          AND COALESCE(c.last_progress_at,c.acquired_at)
            <= clock_timestamp() - INTERVAL '168 hours'
          AND t.lifecycle='in_progress' AND t.trashed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.task_review_pending p
            WHERE p.workspace_id=c.workspace_id AND p.project_id=c.project_id
              AND p.task_id=c.task_id)
      ) THEN 'reminder_source_ineligible'
      ELSE NULL
    END AS code
    FROM public.reminder_occurrences o
    LEFT JOIN public.reminder_preferences rp ON rp.workspace_id=o.workspace_id
      AND rp.principal_id=o.recipient_id
    LEFT JOIN public.projects p ON p.workspace_id=o.workspace_id
      AND p.id=o.project_id
    WHERE o.workspace_id=$1 AND o.notification_id=$2`,
    [workspaceId, notificationId],
  );
  const row = rows[0];
  if (row === undefined) return 'reminder_source_ineligible';
  return (row.code as ReminderSuppressionCode | null) ?? null;
}

async function emitCandidate(
  client: PoolClient,
  workspaceId: string,
  recipientId: string,
  candidate: CandidateRow,
  localDate: string,
  now: Date,
): Promise<boolean> {
  await lockProject(client, candidate.project_id);
  const optIn = await client.query<OptInRow>(
    `SELECT rp.due_tasks,rp.unanswered_questions,rp.review_pending,rp.stale_progress,
      COALESCE(f.locale,'en') AS locale,COALESCE(f.timezone,'UTC') AS timezone
    FROM public.reminder_preferences rp
    LEFT JOIN public.preferences f ON f.workspace_id=rp.workspace_id
      AND f.principal_id=rp.principal_id
    WHERE rp.workspace_id=$1 AND rp.principal_id=$2
    FOR SHARE OF rp`,
    [workspaceId, recipientId],
  );
  const preferences = optIn.rows[0];
  if (preferences === undefined) return false;
  if (preferences[candidate.kind] !== true) return false;
  // The recipient's current timezone decides whether the selected local day
  // is still current; a changed timezone cannot leak a stale date's reminder.
  if (reminderLocalDate(now, preferences.timezone) !== localDate) return false;
  const eligibility = await eligibleRecipient(
    client,
    workspaceId,
    candidate.project_id,
    recipientId,
  );
  if (eligibility === undefined) return false;
  if (
    (candidate.kind === 'due_tasks' ||
      candidate.kind === 'unanswered_questions') &&
    !eligibility.write
  )
    return false;
  if (
    (candidate.kind === 'review_pending' ||
      candidate.kind === 'stale_progress') &&
    eligibility.role !== 'owner' &&
    !eligibility.maintainer
  )
    return false;
  const project = await client.query<{ status: string }>(
    `SELECT status FROM public.projects
    WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
    [workspaceId, candidate.project_id],
  );
  if (project.rows[0]?.status !== 'active') return false;

  let taskId = candidate.task_id;
  let questionId = candidate.question_id;
  let taskVersion: number | null;
  let questionVersion: number | null = null;
  if (candidate.kind === 'due_tasks') {
    const source = await client.query<{ version: number }>(
      `SELECT t.version FROM public.tasks t
      WHERE t.workspace_id=$1 AND t.project_id=$6 AND t.id=$2
        AND t.assignee_id=$3 AND t.lifecycle IN ('open','in_progress')
        AND t.trashed_at IS NULL AND t.due_date IS NOT NULL
        AND t.due_date <= $4::date AND t.version=$5
      FOR SHARE OF t`,
      [
        workspaceId,
        candidate.subject_id,
        recipientId,
        localDate,
        candidate.source_version,
        candidate.project_id,
      ],
    );
    const row = source.rows[0];
    if (row === undefined) return false;
    taskId = candidate.subject_id;
    taskVersion = row.version;
  } else if (candidate.kind === 'unanswered_questions') {
    const source = await client.query<{ version: number }>(
      `SELECT q.version FROM public.questions q
      WHERE q.workspace_id=$1 AND q.project_id=$5 AND q.id=$2
        AND q.addressee_id=$3 AND q.state='open' AND q.version=$4
        AND (q.task_id IS NULL OR EXISTS (SELECT 1 FROM public.tasks t
          WHERE t.workspace_id=q.workspace_id AND t.project_id=q.project_id
            AND t.id=q.task_id AND t.trashed_at IS NULL
            AND t.lifecycle IN ('open','in_progress')))
      FOR SHARE OF q`,
      [
        workspaceId,
        candidate.subject_id,
        recipientId,
        candidate.source_version,
        candidate.project_id,
      ],
    );
    const row = source.rows[0];
    if (row === undefined) return false;
    questionId = candidate.subject_id;
    questionVersion = row.version;
    taskId = null;
    taskVersion = null;
  } else if (candidate.kind === 'review_pending') {
    if (
      candidate.expected_task_version === null ||
      candidate.request_task_version === null
    )
      return false;
    // The review row is append-only history; lock the canonical project and
    // read the history plainly instead of taking a lock the writer never uses.
    // The live pending pointer must still reference this immutable request and
    // its expected version; the current task ETag may legitimately advance
    // while pending, so the outgoing reminder uses that live task version.
    const source = await client.query<{
      request_version: number;
      request_task_version: number;
      expected_task_version: number;
      pending_expected_task_version: number;
      requested_by_id: string;
      restored: boolean;
      current_task_version: number;
      lifecycle: string;
      trashed_at: Date | null;
    }>(
      `SELECT r.request_version,r.task_version AS request_task_version,
        r.expected_task_version,q.expected_task_version
          AS pending_expected_task_version,r.requested_by_id,r.restored,
        t.version AS current_task_version,t.lifecycle,t.trashed_at
      FROM public.task_review_pending q
      JOIN public.task_reviews r ON r.workspace_id=q.workspace_id AND r.id=q.request_id
      JOIN public.tasks t ON t.workspace_id=q.workspace_id AND t.project_id=q.project_id AND t.id=q.task_id
      WHERE q.workspace_id=$1 AND q.request_id=$2 AND q.task_id=$3
        AND q.project_id=$7 AND r.project_id=$7 AND t.project_id=$7
        AND r.request_version=$4 AND r.task_version=$5
        AND r.expected_task_version=$6
        AND q.expected_task_version=r.expected_task_version
        AND t.version=$8
        AND r.requested_by_id <> $9
        AND r.restored=false
        AND t.lifecycle IN ('open','in_progress') AND t.trashed_at IS NULL`,
      [
        workspaceId,
        candidate.subject_id,
        candidate.task_id,
        candidate.source_version,
        candidate.request_task_version,
        candidate.expected_task_version,
        candidate.project_id,
        candidate.task_version,
        recipientId,
      ],
    );
    const row = source.rows[0];
    if (row === undefined) return false;
    if (
      row.restored ||
      row.requested_by_id === recipientId ||
      row.expected_task_version !== candidate.expected_task_version ||
      row.pending_expected_task_version !== row.expected_task_version ||
      row.request_task_version !== candidate.request_task_version ||
      row.current_task_version !== candidate.task_version
    )
      return false;
    taskId = candidate.task_id;
    taskVersion = row.current_task_version;
  } else {
    const claim = await client.query<{
      state: string;
      last_progress_at: Date | null;
      acquired_at: Date;
      task_id: string;
      project_id: string;
    }>(
      `SELECT state,last_progress_at,acquired_at,task_id,project_id
      FROM public.claims WHERE workspace_id=$1 AND generation=$2 FOR SHARE`,
      [workspaceId, candidate.subject_id],
    );
    const active = claim.rows[0];
    if (
      active === undefined ||
      active.state !== 'active' ||
      active.task_id !== candidate.task_id ||
      active.project_id !== candidate.project_id
    )
      return false;
    const task = await client.query<{
      version: number;
      lifecycle: string;
      trashed_at: Date | null;
    }>(
      `SELECT version,lifecycle,trashed_at FROM public.tasks
      WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
      [workspaceId, candidate.task_id],
    );
    const currentTask = task.rows[0];
    if (
      currentTask === undefined ||
      currentTask.lifecycle !== 'in_progress' ||
      currentTask.trashed_at !== null ||
      currentTask.version !== candidate.task_version
    )
      return false;
    const lastActivity = active.last_progress_at ?? active.acquired_at;
    if (lastActivity.getTime() > now.getTime() - REMINDER_STALE_PROGRESS_MS)
      return false;
    const pending = await client.query<{ task_id: string }>(
      `SELECT task_id FROM public.task_review_pending
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 LIMIT 1`,
      [workspaceId, candidate.project_id, candidate.task_id],
    );
    if (pending.rows[0] !== undefined) return false;
    taskVersion = currentTask.version;
    questionId = null;
    questionVersion = null;
  }

  if (taskVersion === null && questionVersion === null) return false;
  const occurrence = await client.query<{ notification_id: string | null }>(
    `INSERT INTO public.reminder_occurrences
      (workspace_id,project_id,recipient_id,kind,subject_id,task_id,question_id,
       review_request_id,claim_generation,source_version,local_date)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (workspace_id,project_id,recipient_id,kind,subject_id,local_date)
    DO NOTHING
    RETURNING notification_id`,
    [
      workspaceId,
      candidate.project_id,
      recipientId,
      candidate.kind,
      candidate.subject_id,
      taskId,
      questionId,
      candidate.review_request_id,
      candidate.claim_generation,
      candidate.kind === 'stale_progress' ? null : candidate.source_version,
      localDate,
    ],
  );
  // A conflicting occurrence means another worker already emitted this exact
  // snapshot. A missing return after a successful insert is a bug, not a skip.
  if (occurrence.rows[0] === undefined) return false;
  const notification = await client.query<{ id: string }>(
    `INSERT INTO public.notifications
      (workspace_id,project_id,question_id,task_id,recipient_id,actor_id,event,
       question_version,task_version,locale,created_at)
    VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,clock_timestamp())
    RETURNING id`,
    [
      workspaceId,
      candidate.project_id,
      questionId,
      taskId,
      recipientId,
      eventForKind[candidate.kind],
      questionVersion,
      taskVersion,
      preferences.locale,
    ],
  );
  const inserted = notification.rows[0];
  if (inserted === undefined) throw new DomainError('service_unavailable');
  const linked = await client.query(
    `UPDATE public.reminder_occurrences SET notification_id=$1
    WHERE workspace_id=$2 AND project_id=$3 AND recipient_id=$4 AND kind=$5
      AND subject_id=$6 AND local_date=$7`,
    [
      inserted.id,
      workspaceId,
      candidate.project_id,
      recipientId,
      candidate.kind,
      candidate.subject_id,
      localDate,
    ],
  );
  if (linked.rowCount !== 1) throw new DomainError('service_unavailable');
  // Queue optional provider delivery in the same outbox transaction, but only
  // for this recipient's current verified, enabled and still-bound channels.
  // The captured payload is the existing bounded snapshot; it carries no
  // destination and the system label is never a human author. An absent or
  // unverified channel leaves the reminder inbox-only.
  await client.query(
    `WITH eligible AS (
      SELECT c.channel,c.binding_id
      FROM public.notification_channels c
      WHERE c.workspace_id=$1 AND c.principal_id=$2
        AND c.enabled AND c.verified_at IS NOT NULL
        AND c.binding_id IS NOT NULL AND c.destination IS NOT NULL
      ORDER BY c.channel
      FOR SHARE
    )
    INSERT INTO public.notification_deliveries
      (workspace_id,project_id,notification_id,channel,state,locale,
       template_version,binding_id,payload,created_at)
    SELECT $1,$3,$4,e.channel,'pending',$5,1,e.binding_id,
      jsonb_build_object(
        'projectName',p.name,
        'actorName',$8::text,
        'taskId',$6::uuid,
        'taskNumber',t.number,
        'taskTitle',t.title,
        'questionId',$7::uuid
      ),
      clock_timestamp()
    FROM eligible e
    JOIN public.projects p ON p.workspace_id=$1 AND p.id=$3
    LEFT JOIN public.tasks t ON t.workspace_id=$1
      AND t.project_id=$3 AND t.id=$6::uuid
    ON CONFLICT (notification_id,channel) DO NOTHING`,
    [
      workspaceId,
      recipientId,
      candidate.project_id,
      inserted.id,
      preferences.locale,
      taskId,
      questionId,
      'ArkeBraid',
    ],
  );
  return true;
}

/** An instance-local keyset cursor; no database row or module-global state. */
export interface ReminderCursor {
  workspace_id: string;
  principal_id: string;
}

export interface ReminderPassOptions {
  /** Test seam only; production reads the database server clock. */
  now?: Date;
  limits?: Partial<Record<keyof typeof REMINDER_PASS_LIMITS, number>>;
  /** Continue after this recipient; null/omitted starts at the beginning. */
  cursor?: ReminderCursor | null;
  /** Stop before the next candidate; an in-flight transaction completes. */
  signal?: AbortSignal;
}

export interface ReminderPassResult {
  now: string;
  recipients: number;
  candidates: number;
  emitted: number;
  /** Null means the next tick wraps to the beginning. */
  cursor: ReminderCursor | null;
}

async function serverNow(pool: Pool): Promise<Date> {
  const { rows } = await pool.query<{ now: Date }>(
    'SELECT clock_timestamp() AS now',
  );
  const now = rows[0]?.now;
  if (now === undefined) throw new DomainError('service_unavailable');
  return new Date(now);
}

/**
 * One bounded reminder pass. It only observes current product state, writes
 * one inbox notification per exact occurrence, and never changes a claim,
 * project, task or question. No delivery is queued and no external transport
 * is touched here.
 */
export async function runReminderPass(
  pool: Pool,
  options: ReminderPassOptions = {},
): Promise<ReminderPassResult> {
  const limits = { ...REMINDER_PASS_LIMITS, ...options.limits };
  const stopped = (): boolean => options.signal?.aborted === true;
  const now = options.now ?? (await serverNow(pool));
  let after: ReminderCursor | null = options.cursor ?? null;
  let wrapped = false;
  let pages = 0;
  let candidatesSeen = 0;
  let attempts = 0;
  let emitted = 0;
  let recipientsSeen = 0;
  while (
    !stopped() &&
    pages < limits.recipientPages &&
    attempts < limits.total &&
    emitted < limits.total
  ) {
    const { rows } = await pool.query<RecipientRow>(
      `SELECT rp.workspace_id,rp.principal_id,COALESCE(f.timezone,'UTC') AS timezone,
        COALESCE(f.locale,'en') AS locale,rp.due_tasks,rp.unanswered_questions,
        rp.review_pending,rp.stale_progress
      FROM public.reminder_preferences rp
      JOIN public.memberships m ON m.workspace_id=rp.workspace_id AND m.principal_id=rp.principal_id
      JOIN public.principals p ON p.workspace_id=rp.workspace_id AND p.id=rp.principal_id
      LEFT JOIN public.preferences f ON f.workspace_id=rp.workspace_id AND f.principal_id=rp.principal_id
      WHERE (rp.due_tasks OR rp.unanswered_questions OR rp.review_pending OR rp.stale_progress)
        AND p.kind='human' AND p.status='active' AND m.role IN ('owner','member')
        AND ($1::uuid IS NULL OR (rp.workspace_id,rp.principal_id)>($1::uuid,$2::uuid))
      ORDER BY rp.workspace_id,rp.principal_id
      LIMIT $3`,
      [
        after?.workspace_id ?? null,
        after?.principal_id ?? null,
        limits.recipients,
      ],
    );
    if (rows.length === 0) {
      if (after !== null && !wrapped) {
        // End of the keyset: wrap once so a tick is never idle just because
        // the previous cursor sat at the last recipient.
        after = null;
        wrapped = true;
        continue;
      }
      break;
    }
    pages += 1;
    let complete = true;
    for (const recipient of rows) {
      if (stopped() || attempts >= limits.total || emitted >= limits.total) {
        complete = false;
        break;
      }
      const recipientCursor: ReminderCursor = {
        workspace_id: recipient.workspace_id,
        principal_id: recipient.principal_id,
      };
      let recipientComplete = true;
      const localDate = reminderLocalDate(now, recipient.timezone);
      const kinds: ReminderKind[] = [];
      if (recipient.due_tasks) kinds.push('due_tasks');
      if (recipient.unanswered_questions) kinds.push('unanswered_questions');
      if (recipient.review_pending) kinds.push('review_pending');
      if (recipient.stale_progress) kinds.push('stale_progress');
      for (const kind of kinds) {
        if (stopped() || attempts >= limits.total || emitted >= limits.total) {
          recipientComplete = false;
          break;
        }
        const selectedCandidates = await candidates(
          pool,
          recipient.workspace_id,
          recipient.principal_id,
          localDate,
          now,
          kind,
          Math.min(limits.perKind, limits.total - attempts),
        );
        for (const candidate of selectedCandidates) {
          if (
            stopped() ||
            attempts >= limits.total ||
            emitted >= limits.total
          ) {
            recipientComplete = false;
            break;
          }
          attempts += 1;
          candidatesSeen += 1;
          const saved = await transaction(pool, (client) =>
            emitCandidate(
              client,
              recipient.workspace_id,
              recipient.principal_id,
              candidate,
              localDate,
              now,
            ),
          );
          if (saved) emitted += 1;
        }
      }
      if (stopped() || !recipientComplete) {
        // A cap or shutdown mid-recipient leaves that recipient unvisited, so
        // the next tick starts before it instead of skipping its kinds.
        complete = false;
        break;
      }
      recipientsSeen += 1;
      after = recipientCursor;
    }
    if (complete && rows.length < limits.recipients) {
      // The partial page was fully visited. Return null so the next tick
      // starts at the beginning; do not re-read the same page in this pass.
      after = null;
      break;
    }
  }
  return {
    now: now.toISOString(),
    recipients: recipientsSeen,
    candidates: candidatesSeen,
    emitted,
    cursor: after,
  };
}
