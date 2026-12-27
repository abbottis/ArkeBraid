import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  acceptUserInvitation,
  confirmNotificationVerification,
  createUserInvitation,
  disableWorkspaceUser,
  getNotificationPreferences,
  listNotificationDeliveries,
  listNotifications,
  markNotificationRead,
  processOutboxOnce,
  retryNotificationDelivery,
  startNotificationVerification,
  unbindNotificationChannel,
  DomainError,
  type Actor,
  type OutboxTransport,
} from './index.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const otherWorkspaceId = '00000000-0000-4000-8000-0000000000aa';
const ownerPrincipalId = '00000000-0000-4000-8000-000000000002';
const memberPrincipalId = '00000000-0000-4000-8000-000000000010';
const targetPrincipalId = '00000000-0000-4000-8000-000000000013';
const agentPrincipalId = '00000000-0000-4000-8000-000000000014';
const projectId = '00000000-0000-4000-8000-000000000020';
const taskId = '00000000-0000-4000-8000-000000000021';
const notificationId = '00000000-0000-4000-8000-000000000030';
const deliveryId = '00000000-0000-4000-8000-000000000031';
const bindingId = '00000000-0000-4000-8000-000000000032';
const ownerCredentialId = '00000000-0000-4000-8000-000000000040';
const memberCredentialId = '00000000-0000-4000-8000-000000000041';
const targetCredentialId = '00000000-0000-4000-8000-000000000042';
const agentCredentialId = '00000000-0000-4000-8000-000000000043';
const ownerSessionHash = 'a'.repeat(64);
const memberSessionHash = 'b'.repeat(64);
const targetSessionHash = 'd'.repeat(64);
const agentTokenHash = 'c'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';

interface RecordedQuery {
  sql: string;
  params: readonly unknown[];
}

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface CredentialRow {
  id: string;
  workspaceId: string;
  principalId: string;
  kind: 'password' | 'api_token';
  login: string | null;
  version: number;
  secretHash: string;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

interface PrincipalRow {
  id: string;
  workspaceId: string;
  kind: 'human' | 'agent';
  status: 'active' | 'disabled';
  displayName: string;
}

interface MembershipRow {
  workspaceId: string;
  principalId: string;
  role: 'owner' | 'member';
}

interface SessionRow {
  sessionHash: string;
  workspaceId: string;
  principalId: string;
  credentialVersion: number;
  generation: string;
  revokedAt: Date | null;
  expiresAt: Date;
}

interface ProjectAccessRow {
  workspaceId: string;
  projectId: string;
  principalId: string;
  level: 'read' | 'write';
  role: 'viewer' | 'contributor' | 'maintainer';
  pullEnabled: boolean;
}

interface PreferenceRow {
  workspaceId: string;
  principalId: string;
  locale: string;
  timezone: string;
  theme: string;
  version: number;
}

interface InvitationRow {
  id: string;
  workspaceId: string;
  login: string;
  displayName: string;
  tokenHash: string;
  projectId: string | null;
  projectRole: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  acceptedPrincipalId: string | null;
}

interface ChannelRow {
  workspaceId: string;
  principalId: string;
  channel: 'email' | 'telegram';
  enabled: boolean;
  version: number;
  destination: string | null;
  bindingId: string | null;
  verifiedAt: Date | null;
}

interface ChallengeRow {
  id: string;
  workspaceId: string;
  principalId: string;
  channel: 'email' | 'telegram';
  destination: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
}

type NotificationEvent =
  | 'task_assigned'
  | 'question_created'
  | 'question_reopened'
  | 'question_reassigned'
  | 'question_answered'
  | 'task_review_requested'
  | 'task_review_decided'
  | 'task_due_reminder'
  | 'question_unanswered_reminder'
  | 'task_review_pending_reminder'
  | 'task_progress_stale_reminder';

interface NotificationRow {
  id: string;
  workspaceId: string;
  projectId: string;
  recipientId: string;
  event: NotificationEvent;
  taskId: string | null;
  questionId: string | null;
  projectName: string;
  readAt: Date | null;
  createdAt: Date;
}

interface DeliveryRow {
  id: string;
  workspaceId: string;
  projectId: string;
  notificationId: string;
  channel: 'email' | 'telegram';
  state: 'pending' | 'processing' | 'sent' | 'failed' | 'dead_letter';
  locale: 'en' | 'de' | 'es' | 'fr';
  templateVersion: number;
  bindingId: string | null;
  attempts: number;
  payload: unknown;
  createdAt: Date;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  sentAt: Date | null;
  lastErrorCode: string | null;
  leaseToken: string | null;
  leaseOwner: string | null;
  leaseUntil: Date | null;
}

interface State {
  credentials: CredentialRow[];
  principals: PrincipalRow[];
  memberships: MembershipRow[];
  sessions: SessionRow[];
  projectAccess: ProjectAccessRow[];
  preferences: PreferenceRow[];
  invitations: InvitationRow[];
  projects: Array<{
    id: string;
    workspaceId: string;
    status?: 'active' | 'paused' | 'archived';
  }>;
  channels: ChannelRow[];
  challenges: ChallengeRow[];
  notifications: NotificationRow[];
  deliveries: DeliveryRow[];
  activity: Array<{ event: string; metadata: unknown }>;
  queries: RecordedQuery[];
  /** Simulated reminder scope decision for the outbox recheck. */
  reminderSuppression: string | null;
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function future(): Date {
  return new Date(Date.now() + 60 * 60 * 1000);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function baseState(): State {
  return {
    credentials: [
      {
        id: ownerCredentialId,
        workspaceId,
        principalId: ownerPrincipalId,
        kind: 'password',
        login: 'owner@example.test',
        version: 1,
        secretHash: 'e'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: memberCredentialId,
        workspaceId,
        principalId: memberPrincipalId,
        kind: 'password',
        login: 'member@example.test',
        version: 1,
        secretHash: 'e'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: targetCredentialId,
        workspaceId,
        principalId: targetPrincipalId,
        kind: 'password',
        login: 'target@example.test',
        version: 1,
        secretHash: 'e'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: agentCredentialId,
        workspaceId,
        principalId: agentPrincipalId,
        kind: 'api_token',
        login: null,
        version: 1,
        secretHash: agentTokenHash,
        revokedAt: null,
        expiresAt: future(),
      },
    ],
    principals: [
      {
        id: ownerPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Owner',
      },
      {
        id: memberPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Member',
      },
      {
        id: targetPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Target',
      },
      {
        id: agentPrincipalId,
        workspaceId,
        kind: 'agent',
        status: 'active',
        displayName: 'Agent',
      },
    ],
    memberships: [
      { workspaceId, principalId: ownerPrincipalId, role: 'owner' },
      { workspaceId, principalId: memberPrincipalId, role: 'member' },
      { workspaceId, principalId: targetPrincipalId, role: 'member' },
      { workspaceId, principalId: agentPrincipalId, role: 'member' },
    ],
    sessions: [
      {
        sessionHash: ownerSessionHash,
        workspaceId,
        principalId: ownerPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: future(),
      },
      {
        sessionHash: memberSessionHash,
        workspaceId,
        principalId: memberPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: future(),
      },
      {
        sessionHash: targetSessionHash,
        workspaceId,
        principalId: targetPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: future(),
      },
    ],
    projectAccess: [],
    preferences: [],
    invitations: [],
    projects: [{ id: projectId, workspaceId, status: 'active' }],
    channels: [],
    challenges: [],
    notifications: [],
    deliveries: [],
    activity: [],
    queries: [],
    reminderSuppression: null,
  };
}

const ownerActor: Actor = {
  workspaceId,
  principalId: ownerPrincipalId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash: ownerSessionHash,
    generation: '1',
  },
};

const memberActor: Actor = {
  workspaceId,
  principalId: memberPrincipalId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash: memberSessionHash,
    generation: '1',
  },
};

const agentActor: Actor = {
  workspaceId,
  principalId: agentPrincipalId,
  proof: {
    kind: 'api_token',
    tokenId: agentCredentialId,
    tokenHash: agentTokenHash,
  },
};

function addChannel(
  state: State,
  principalId: string,
  channel: 'email' | 'telegram',
  overrides: Partial<ChannelRow> = {},
): ChannelRow {
  const row: ChannelRow = {
    workspaceId,
    principalId,
    channel,
    enabled: true,
    version: 1,
    destination: channel === 'email' ? 'member@example.test' : '1234567890',
    bindingId,
    verifiedAt: new Date(instant),
    ...overrides,
  };
  state.channels.push(row);
  return row;
}

function addNotification(state: State, recipientId: string): NotificationRow {
  const row: NotificationRow = {
    id: notificationId,
    workspaceId,
    projectId,
    recipientId,
    event: 'task_assigned',
    taskId,
    questionId: null,
    projectName: 'Project',
    readAt: null,
    createdAt: new Date(instant),
  };
  state.notifications.push(row);
  return row;
}

function addReminderNotification(
  state: State,
  recipientId: string,
  event: NotificationEvent,
  overrides: Partial<NotificationRow> = {},
): NotificationRow {
  const row: NotificationRow = {
    id: `00000000-0000-4000-8000-${String(
      state.notifications.length + 1,
    ).padStart(12, '0')}`,
    workspaceId,
    projectId,
    recipientId,
    event,
    taskId,
    questionId: null,
    projectName: 'Project',
    readAt: null,
    createdAt: new Date(instant),
    ...overrides,
  };
  state.notifications.push(row);
  return row;
}

function addProjectAccess(
  state: State,
  principalId: string,
  level: ProjectAccessRow['level'],
  role: ProjectAccessRow['role'],
  project = projectId,
): void {
  state.projectAccess.push({
    workspaceId,
    projectId: project,
    principalId,
    level,
    role,
    pullEnabled: false,
  });
}

function addDelivery(
  state: State,
  overrides: Partial<DeliveryRow> = {},
): DeliveryRow {
  const row: DeliveryRow = {
    id: deliveryId,
    workspaceId,
    projectId,
    notificationId,
    channel: 'email',
    state: 'pending',
    locale: 'en',
    templateVersion: 1,
    bindingId,
    attempts: 0,
    payload: {
      projectName: 'Project',
      actorName: 'Owner',
      taskId,
      taskNumber: 1,
      taskTitle: 'Task',
      questionId: null,
    },
    createdAt: new Date(instant),
    lastAttemptAt: null,
    nextAttemptAt: null,
    sentAt: null,
    lastErrorCode: null,
    leaseToken: null,
    leaseOwner: null,
    leaseUntil: null,
    ...overrides,
  };
  state.deliveries.push(row);
  return row;
}

function addInvitation(
  state: State,
  overrides: Partial<InvitationRow> = {},
): InvitationRow {
  const row: InvitationRow = {
    id: '00000000-0000-4000-8000-000000000050',
    workspaceId,
    login: 'new.member@example.test',
    displayName: 'New Member',
    tokenHash: sha256('ab_inv_token'),
    projectId: null,
    projectRole: null,
    expiresAt: future(),
    acceptedAt: null,
    revokedAt: null,
    createdAt: new Date(instant),
    acceptedPrincipalId: null,
    ...overrides,
  };
  state.invitations.push(row);
  return row;
}

function bindingCode(
  state: State,
  delivery: DeliveryRow,
  recipientId: string,
): string | null {
  if (delivery.bindingId === null) return 'binding_unverified';
  const channel = state.channels.find(
    (entry) =>
      entry.workspaceId === delivery.workspaceId &&
      entry.principalId === recipientId &&
      entry.channel === delivery.channel,
  );
  if (channel === undefined) return 'binding_missing';
  if (channel.bindingId !== delivery.bindingId) return 'binding_changed';
  if (
    !channel.enabled ||
    channel.verifiedAt === null ||
    channel.destination === null
  )
    return 'binding_disabled';
  const principal = state.principals.find(
    (entry) =>
      entry.workspaceId === delivery.workspaceId && entry.id === recipientId,
  );
  const membership = state.memberships.find(
    (entry) =>
      entry.workspaceId === delivery.workspaceId &&
      entry.principalId === recipientId,
  );
  if (
    principal === undefined ||
    principal.kind !== 'human' ||
    principal.status !== 'active' ||
    membership === undefined
  )
    return 'recipient_inactive';
  if (
    membership.role !== 'owner' &&
    !state.projectAccess.some(
      (access) =>
        access.workspaceId === delivery.workspaceId &&
        access.projectId === delivery.projectId &&
        access.principalId === recipientId,
    )
  )
    return 'recipient_inactive';
  return null;
}

const LEGACY_EVENTS = new Set<NotificationEvent>([
  'task_assigned',
  'question_created',
  'question_reopened',
  'question_reassigned',
  'question_answered',
]);
const REVIEW_EVENTS = new Set<NotificationEvent>([
  'task_review_requested',
  'task_review_decided',
]);
const REMINDER_EVENTS = new Set<NotificationEvent>([
  'task_due_reminder',
  'question_unanswered_reminder',
  'task_review_pending_reminder',
  'task_progress_stale_reminder',
]);

function projectRow(
  state: State,
  id: string | null,
): State['projects'][number] | undefined {
  return id === null
    ? undefined
    : state.projects.find((entry) => entry.id === id);
}

function accessRow(state: State, projectId: string, principalId: string) {
  return state.projectAccess.find(
    (entry) =>
      entry.workspaceId === workspaceId &&
      entry.projectId === projectId &&
      entry.principalId === principalId,
  );
}

function reviewVisible(state: State, row: NotificationRow): boolean {
  const membership = state.memberships.find(
    (entry) =>
      entry.workspaceId === row.workspaceId &&
      entry.principalId === row.recipientId,
  );
  if (membership?.role === 'owner') return true;
  const access = accessRow(state, row.projectId, row.recipientId);
  if (row.event === 'task_review_requested')
    return access?.level === 'write' && access.role === 'maintainer';
  if (row.event === 'task_review_decided') return access !== undefined;
  return false;
}

function reminderVisible(state: State, row: NotificationRow): boolean {
  const project = projectRow(state, row.projectId);
  const principal = state.principals.find(
    (entry) =>
      entry.workspaceId === row.workspaceId && entry.id === row.recipientId,
  );
  const membership = state.memberships.find(
    (entry) =>
      entry.workspaceId === row.workspaceId &&
      entry.principalId === row.recipientId,
  );
  if (project?.status !== undefined && project.status !== 'active')
    return false;
  if (principal?.kind !== 'human' || principal.status !== 'active')
    return false;
  if (membership === undefined) return false;
  if (membership.role === 'owner') return true;
  const access = accessRow(state, row.projectId, row.recipientId);
  if (
    row.event === 'task_review_pending_reminder' ||
    row.event === 'task_progress_stale_reminder'
  )
    return access?.level === 'write' && access.role === 'maintainer';
  return access !== undefined;
}

function notificationRow(row: NotificationRow): Record<string, unknown> {
  return {
    id: row.id,
    project_id: row.projectId,
    project_name: row.projectName,
    task_id: row.taskId,
    question_id: row.questionId,
    event: row.event,
    created_at: row.createdAt.toISOString(),
    read_at: row.readAt === null ? null : row.readAt.toISOString(),
  };
}

function route(
  state: State,
  rawSql: string,
  params: readonly unknown[],
): QueryResult {
  const sql = normalize(rawSql);
  state.queries.push({ sql, params });
  const empty = (): QueryResult => ({ rows: [], rowCount: 0 });

  if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return empty();
  if (sql.startsWith('SET LOCAL')) return empty();
  if (sql.includes('pg_advisory_xact_lock')) return empty();
  if (sql.includes('WITH expired AS')) return empty();

  if (sql.startsWith('DELETE FROM public.idempotency_records')) return empty();
  if (sql.startsWith('INSERT INTO public.idempotency_records'))
    return { rows: [], rowCount: 1 };
  if (sql.includes('FROM public.idempotency_records')) return empty();

  if (sql.startsWith('INSERT INTO public.activity_log')) {
    const event = sql.includes("'user_invitation_accepted'")
      ? 'user_invitation_accepted'
      : String(params[2]);
    state.activity.push({
      event,
      metadata: params.length >= 5 ? params[4] : params[3],
    });
    return { rows: [], rowCount: 1 };
  }

  // Actor fencing (credential -> principal -> membership -> session).
  if (
    sql.includes("kind = 'password' AND version = $3") &&
    sql.includes('FOR SHARE')
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === Number(params[2]) &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? empty()
      : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('secret_hash = $4') && sql.includes("kind = 'api_token'")) {
    const requiresUnexpired = sql.includes('expires_at > clock_timestamp()');
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null &&
        (!requiresUnexpired || (entry.expiresAt?.getTime() ?? 0) > Date.now()),
    );
    return row === undefined
      ? empty()
      : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    return { rows: [{ id: params[1] }], rowCount: 1 };
  }

  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.credentialVersion === Number(params[3]) &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? empty()
      : { rows: [{ session_hash: row.sessionHash }], rowCount: 1 };
  }

  if (sql.startsWith('SELECT kind, status FROM public.principals')) {
    const row = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return row === undefined
      ? empty()
      : { rows: [{ kind: row.kind, status: row.status }], rowCount: 1 };
  }

  if (sql.startsWith('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    return row === undefined
      ? empty()
      : { rows: [{ role: row.role }], rowCount: 1 };
  }

  // Global password-login conflict check (create + accept).
  if (
    sql.startsWith('SELECT 1 FROM public.auth_accounts') &&
    sql.includes('lower(login) = lower($1)')
  ) {
    const login = String(params[0]).toLowerCase();
    const found = state.credentials.some(
      (entry) =>
        entry.kind === 'password' &&
        entry.revokedAt === null &&
        entry.login !== null &&
        entry.login.toLowerCase() === login,
    );
    return found ? { rows: [{ '?column?': 1 }], rowCount: 1 } : empty();
  }

  if (
    sql.startsWith('SELECT id, expires_at') &&
    sql.includes('user_invitations')
  ) {
    const login = String(params[1]).toLowerCase();
    const rows = state.invitations
      .filter(
        (entry) =>
          entry.workspaceId === params[0] &&
          entry.login.toLowerCase() === login &&
          entry.acceptedAt === null &&
          entry.revokedAt === null,
      )
      .map((entry) => ({
        id: entry.id,
        expired: entry.expiresAt.getTime() <= Date.now(),
      }));
    return { rows, rowCount: rows.length };
  }

  if (
    sql.includes('FROM public.user_invitations') &&
    sql.includes('token_hash = $1')
  ) {
    const invite = state.invitations.find(
      (entry) => entry.tokenHash === params[0],
    );
    return invite === undefined
      ? empty()
      : {
          rows: [
            {
              id: invite.id,
              workspace_id: invite.workspaceId,
              login: invite.login,
              display_name: invite.displayName,
              project_id: invite.projectId,
              project_role: invite.projectRole,
              expires_at: invite.expiresAt,
              accepted_at: invite.acceptedAt,
              revoked_at: invite.revokedAt,
            },
          ],
          rowCount: 1,
        };
  }

  if (
    sql.startsWith('SELECT id FROM public.projects') &&
    sql.includes('FOR SHARE')
  ) {
    const project = state.projects.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return project === undefined
      ? empty()
      : { rows: [{ id: project.id }], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.user_invitations')) {
    const id = '00000000-0000-4000-8000-000000000060';
    const row: InvitationRow = {
      id,
      workspaceId: String(params[0]),
      login: String(params[1]),
      displayName: String(params[2]),
      tokenHash: String(params[3]),
      projectId: (params[5] as string | undefined) ?? null,
      projectRole: (params[6] as string | undefined) ?? null,
      expiresAt: future(),
      acceptedAt: null,
      revokedAt: null,
      createdAt: new Date(instant),
      acceptedPrincipalId: null,
    };
    state.invitations.push(row);
    return {
      rows: [
        {
          id: row.id,
          login: row.login,
          display_name: row.displayName,
          project_id: row.projectId,
          project_role: row.projectRole,
          state: 'pending',
          expires_at: row.expiresAt.toISOString(),
          accepted_at: null,
          revoked_at: null,
          created_at: row.createdAt.toISOString(),
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.startsWith('INSERT INTO public.principals')) {
    const id = '00000000-0000-4000-8000-000000000070';
    state.principals.push({
      id,
      workspaceId: String(params[0]),
      kind: 'human',
      status: 'active',
      displayName: String(params[1]),
    });
    return { rows: [{ id }], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.memberships')) {
    state.memberships.push({
      workspaceId: String(params[0]),
      principalId: String(params[1]),
      role: 'member',
    });
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.preferences')) {
    state.preferences.push({
      workspaceId: String(params[0]),
      principalId: String(params[1]),
      locale: String(params[2]),
      timezone: String(params[3]),
      theme: String(params[4]),
      version: 1,
    });
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.auth_accounts')) {
    state.credentials.push({
      id: '00000000-0000-4000-8000-000000000080',
      workspaceId: String(params[0]),
      principalId: String(params[1]),
      kind: 'password',
      login: String(params[2]),
      version: Number(params[3]),
      secretHash: String(params[4]),
      revokedAt: null,
      expiresAt: null,
    });
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.project_access')) {
    state.projectAccess.push({
      workspaceId: String(params[0]),
      projectId: String(params[1]),
      principalId: String(params[2]),
      level: String(params[3]) as ProjectAccessRow['level'],
      role: String(params[4]) as ProjectAccessRow['role'],
      pullEnabled: params[5] === true,
    });
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.user_invitations SET accepted_at')) {
    const invite = state.invitations.find((entry) => entry.id === params[0]);
    if (invite === undefined) return empty();
    invite.acceptedAt = new Date(instant);
    invite.acceptedPrincipalId = String(params[1]);
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('SELECT p.kind, p.status, m.role')) {
    const principal = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    const membership = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    if (principal === undefined || membership === undefined) return empty();
    return {
      rows: [
        {
          kind: principal.kind,
          status: principal.status,
          role: membership.role,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.startsWith('UPDATE public.principals SET status')) {
    const principal = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    if (principal === undefined) return empty();
    principal.status = 'disabled';
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.auth_accounts SET revoked_at')) {
    for (const entry of state.credentials)
      if (
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.revokedAt === null
      )
        entry.revokedAt = new Date(instant);
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.sessions SET revoked_at')) {
    for (const entry of state.sessions)
      if (
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.revokedAt === null
      )
        entry.revokedAt = new Date(instant);
    return { rows: [], rowCount: 1 };
  }

  // Reminder mark-read preliminary scope: only reminder events have a scope.
  if (
    sql.startsWith('SELECT project_id,event FROM public.notifications') &&
    sql.includes('n.workspace_id=$1') === false
  ) {
    const row = state.notifications.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.id === params[1] &&
        REMINDER_EVENTS.has(entry.event),
    );
    return row === undefined
      ? empty()
      : {
          rows: [{ project_id: row.projectId, event: row.event }],
          rowCount: 1,
        };
  }

  // Authorized project read used by reminder mark-read. The owner/member
  // projection is intentionally not re-parsed here; ACL rechecks follow.
  if (
    sql.startsWith('SELECT p.') &&
    sql.includes('FROM public.projects AS p') &&
    sql.includes('p.workspace_id=$1') &&
    sql.includes('p.id=$2')
  ) {
    const project = state.projects.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return project === undefined
      ? empty()
      : {
          rows: [
            {
              id: project.id,
              workspace_id: project.workspaceId,
              status: project.status ?? 'active',
            },
          ],
          rowCount: 1,
        };
  }

  if (
    sql.startsWith(
      'SELECT level,role,pull_enabled,preset FROM public.project_access',
    )
  ) {
    const access = state.projectAccess.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.projectId === params[1] &&
        entry.principalId === params[2],
    );
    return access === undefined
      ? empty()
      : {
          rows: [
            {
              level: access.level,
              role: access.role,
              pull_enabled: access.pullEnabled,
              preset: access.role,
            },
          ],
          rowCount: 1,
        };
  }

  // Notification mark-read select (legacy/review and reminder selector paths).
  if (
    sql.includes('FROM public.notifications n') &&
    sql.includes('FOR UPDATE OF n')
  ) {
    const row = state.notifications.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.recipientId === params[1] &&
        entry.id === params[2] &&
        (params[3] === undefined || entry.projectId === params[3]),
    );
    return row === undefined
      ? empty()
      : {
          rows: [
            {
              ...notificationRow(row),
              review_visible: reviewVisible(state, row),
              reminder_visible: reminderVisible(state, row),
            },
          ],
          rowCount: 1,
        };
  }

  // Notification inbox and preference reads.
  if (
    sql.includes('FROM public.notifications n') &&
    sql.includes('JOIN public.projects p') &&
    sql.includes('n.recipient_id=$2')
  ) {
    const unread = params[2] === true;
    const review = params[6] === true;
    const reminders = params[7] === true;
    const rows = state.notifications
      .filter((entry) => {
        if (
          entry.workspaceId !== params[0] ||
          entry.recipientId !== params[1] ||
          (unread && entry.readAt !== null) ||
          projectRow(state, entry.projectId) === undefined
        )
          return false;
        if (LEGACY_EVENTS.has(entry.event)) return true;
        if (REVIEW_EVENTS.has(entry.event))
          return review && reviewVisible(state, entry);
        if (REMINDER_EVENTS.has(entry.event))
          return reminders && reminderVisible(state, entry);
        return false;
      })
      .map((entry) => notificationRow(entry));
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('UPDATE public.notifications n SET read_at')) {
    const row = state.notifications.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.recipientId === params[1] &&
        entry.id === params[2],
    );
    if (row === undefined) return empty();
    row.readAt = new Date(instant);
    return { rows: [notificationRow(row)], rowCount: 1 };
  }

  if (
    sql.startsWith('SELECT channel,enabled,binding_id IS NOT NULL AS verified')
  ) {
    const rows = state.channels
      .filter(
        (entry) =>
          entry.workspaceId === params[0] && entry.principalId === params[1],
      )
      .map((entry) => ({
        channel: entry.channel,
        enabled: entry.enabled,
        verified: entry.bindingId !== null,
        version: entry.version,
      }));
    return { rows, rowCount: rows.length };
  }

  // Delivery visibility and retry.
  if (
    sql.includes('d.binding_id,n.recipient_id') &&
    sql.includes('FOR UPDATE OF d')
  ) {
    const delivery = state.deliveries.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[2],
    );
    if (delivery === undefined) return empty();
    const notification = state.notifications.find(
      (entry) => entry.id === delivery.notificationId,
    );
    if (notification === undefined || notification.recipientId !== params[1])
      return empty();
    if (delivery.state !== 'failed' && delivery.state !== 'dead_letter')
      return empty();
    return {
      rows: [
        {
          ...deliveryRow(delivery),
          binding_id: delivery.bindingId,
          notification_id: delivery.notificationId,
          recipient_id: notification.recipientId,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.startsWith('SELECT c.binding_id')) {
    const channel = state.channels.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.channel === params[2],
    );
    if (channel === undefined || channel.bindingId !== params[3])
      return empty();
    if (
      !channel.enabled ||
      channel.verifiedAt === null ||
      channel.destination === null
    )
      return empty();
    const principal = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    const membership = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    if (
      principal === undefined ||
      principal.kind !== 'human' ||
      principal.status !== 'active' ||
      membership === undefined
    )
      return empty();
    const notification = state.notifications.find(
      (entry) => entry.id === params[4],
    );
    if (
      membership.role !== 'owner' &&
      !state.projectAccess.some(
        (access) =>
          access.workspaceId === params[0] &&
          access.projectId === notification?.projectId &&
          access.principalId === params[1],
      )
    )
      return empty();
    if (notification === undefined) return empty();
    return {
      rows: [{ binding_id: channel.bindingId, event: notification.event }],
      rowCount: 1,
    };
  }

  if (
    sql.includes('UPDATE public.notification_deliveries AS d') &&
    sql.includes("state='pending'")
  ) {
    const delivery = state.deliveries.find((entry) => entry.id === params[0]);
    if (delivery === undefined) return empty();
    delivery.state = 'pending';
    delivery.attempts = 0;
    delivery.nextAttemptAt = null;
    delivery.lastErrorCode = null;
    delivery.leaseToken = null;
    delivery.leaseOwner = null;
    delivery.leaseUntil = null;
    return { rows: [deliveryRow(delivery)], rowCount: 1 };
  }

  if (
    sql.includes('d.id,d.notification_id,d.channel,d.state,d.locale') &&
    !sql.includes('FOR UPDATE OF d')
  ) {
    const stateFilter =
      params.length > 3 && typeof params[2] === 'string' ? params[2] : null;
    const rows = state.deliveries
      .filter((entry) => {
        const notification = state.notifications.find(
          (candidate) => candidate.id === entry.notificationId,
        );
        return (
          entry.workspaceId === params[0] &&
          notification?.recipientId === params[1] &&
          (stateFilter === null || entry.state === stateFilter)
        );
      })
      .map(deliveryRow);
    return { rows, rowCount: rows.length };
  }

  // Self-service channel verification.
  if (
    sql.startsWith(
      'UPDATE public.notification_channel_challenges SET consumed_at=clock_timestamp()',
    )
  ) {
    for (const entry of state.challenges)
      if (
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.channel === params[2] &&
        entry.consumedAt === null
      )
        entry.consumedAt = new Date(instant);
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.notification_channel_challenges')) {
    const row: ChallengeRow = {
      id: '00000000-0000-4000-8000-000000000090',
      workspaceId: String(params[0]),
      principalId: String(params[1]),
      channel: String(params[2]) as ChallengeRow['channel'],
      destination: String(params[3]),
      codeHash: String(params[4]),
      attempts: 0,
      expiresAt: future(),
      consumedAt: null,
    };
    state.challenges.push(row);
    return {
      rows: [{ expires_at: row.expiresAt.toISOString() }],
      rowCount: 1,
    };
  }

  if (
    sql.startsWith('SELECT id,destination,code_hash,attempts') &&
    sql.includes('notification_channel_challenges')
  ) {
    const challenge = state.challenges.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.channel === params[2] &&
        entry.consumedAt === null,
    );
    return challenge === undefined
      ? empty()
      : {
          rows: [
            {
              id: challenge.id,
              destination: challenge.destination,
              code_hash: challenge.codeHash,
              attempts: challenge.attempts,
              expired: challenge.expiresAt.getTime() <= Date.now(),
            },
          ],
          rowCount: 1,
        };
  }

  if (
    sql.startsWith(
      'UPDATE public.notification_channel_challenges SET attempts=$2',
    )
  ) {
    const challenge = state.challenges.find((entry) => entry.id === params[0]);
    if (challenge === undefined) return empty();
    challenge.attempts = Number(params[1]);
    if (challenge.attempts >= 5) challenge.consumedAt = new Date(instant);
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.startsWith(
      'UPDATE public.notification_channel_challenges SET consumed_at=clock_timestamp()',
    )
  ) {
    const challenge = state.challenges.find((entry) => entry.id === params[0]);
    if (challenge === undefined) return empty();
    challenge.consumedAt = new Date(instant);
    return { rows: [], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.notification_channels AS c')) {
    const channel = state.channels.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.channel === params[2],
    );
    if (channel === undefined) {
      state.channels.push({
        workspaceId: String(params[0]),
        principalId: String(params[1]),
        channel: String(params[2]) as ChannelRow['channel'],
        enabled: false,
        version: 1,
        destination: String(params[3]),
        bindingId: String(params[4]),
        verifiedAt: new Date(instant),
      });
      return {
        rows: [{ enabled: false, verified: true, version: 1 }],
        rowCount: 1,
      };
    }
    channel.destination = String(params[3]);
    channel.bindingId = String(params[4]);
    channel.verifiedAt = new Date(instant);
    channel.version += 1;
    return {
      rows: [
        { enabled: channel.enabled, verified: true, version: channel.version },
      ],
      rowCount: 1,
    };
  }

  if (
    sql.startsWith('UPDATE public.notification_channels SET destination=NULL')
  ) {
    const channel = state.channels.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.channel === params[2],
    );
    if (channel === undefined) return empty();
    channel.destination = null;
    channel.bindingId = null;
    channel.verifiedAt = null;
    channel.enabled = false;
    channel.version += 1;
    return { rows: [{ version: channel.version }], rowCount: 1 };
  }

  // Outbox claim and pre-dispatch fence.
  if (sql.includes('binding_code') && sql.includes('SKIP LOCKED')) {
    const channels = params[1] as string[];
    const rows = state.deliveries
      .filter(
        (entry) =>
          channels.includes(entry.channel) &&
          (entry.state === 'pending' ||
            (entry.state === 'processing' &&
              entry.leaseUntil !== null &&
              entry.leaseUntil.getTime() <= Date.now())),
      )
      .map((entry) => {
        const notification = state.notifications.find(
          (candidate) => candidate.id === entry.notificationId,
        );
        const recipientId = notification?.recipientId ?? '';
        const code = bindingCode(state, entry, recipientId);
        return {
          id: entry.id,
          workspace_id: entry.workspaceId,
          project_id: entry.projectId,
          notification_id: entry.notificationId,
          channel: entry.channel,
          binding_id: entry.bindingId,
          locale: entry.locale,
          template_version: entry.templateVersion,
          payload: entry.payload,
          attempts: entry.attempts,
          recipient_id: recipientId,
          event: notification?.event ?? 'task_assigned',
          destination:
            state.channels.find(
              (channel) =>
                channel.workspaceId === entry.workspaceId &&
                channel.principalId === recipientId &&
                channel.channel === entry.channel,
            )?.destination ?? null,
          created_at: entry.createdAt,
          binding_code: code,
        };
      });
    return { rows, rowCount: rows.length };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries d') &&
    sql.includes("state='processing', lease_token=v.token")
  ) {
    const ids = params[2] as string[];
    const tokens = params[3] as string[];
    const rows = ids.flatMap((id, index) => {
      const delivery = state.deliveries.find((entry) => entry.id === id);
      const token = tokens[index];
      if (delivery === undefined || token === undefined) return [];
      delivery.state = 'processing';
      delivery.leaseToken = token;
      delivery.leaseOwner = String(params[0]);
      delivery.leaseUntil = future();
      delivery.nextAttemptAt = null;
      delivery.lastErrorCode = null;
      return [{ id: delivery.id, lease_token: token }];
    });
    return { rows, rowCount: rows.length };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes("state='dead_letter'") &&
    sql.includes('last_error_code=$2')
  ) {
    const delivery = state.deliveries.find((entry) => entry.id === params[0]);
    if (delivery === undefined) return empty();
    delivery.state = 'dead_letter';
    delivery.lastErrorCode = String(params[1]);
    delivery.leaseToken = null;
    delivery.leaseOwner = null;
    delivery.leaseUntil = null;
    delivery.nextAttemptAt = null;
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes("state='failed'")
  ) {
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.includes('AS code') &&
    sql.includes('FROM public.reminder_occurrences o')
  )
    return {
      rows: [{ code: state.reminderSuppression }],
      rowCount: 1,
    };

  if (sql.includes('AS binding_code') && !sql.includes('SKIP LOCKED')) {
    const delivery = state.deliveries.find(
      (entry) =>
        entry.id === params[0] &&
        entry.state === 'processing' &&
        entry.leaseToken === params[1],
    );
    if (delivery === undefined) return empty();
    const notification = state.notifications.find(
      (entry) => entry.id === delivery.notificationId,
    );
    return {
      rows: [
        {
          binding_code: bindingCode(
            state,
            delivery,
            notification?.recipientId ?? '',
          ),
        },
      ],
      rowCount: 1,
    };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes("state='dead_letter'") &&
    sql.includes('lease_token=$2')
  ) {
    const delivery = state.deliveries.find((entry) => entry.id === params[0]);
    if (delivery === undefined) return empty();
    delivery.state = 'dead_letter';
    delivery.lastErrorCode = String(params[2]);
    delivery.leaseToken = null;
    delivery.leaseOwner = null;
    delivery.leaseUntil = null;
    delivery.nextAttemptAt = null;
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes('lease_until = clock_timestamp() + ($3')
  ) {
    const delivery = state.deliveries.find(
      (entry) =>
        entry.id === params[0] &&
        entry.state === 'processing' &&
        entry.leaseToken === params[1],
    );
    if (delivery === undefined) return empty();
    delivery.leaseUntil = future();
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes('attempts=attempts+1')
  ) {
    const delivery = state.deliveries.find(
      (entry) =>
        entry.id === params[0] &&
        entry.state === 'processing' &&
        entry.leaseToken === params[1],
    );
    if (delivery === undefined) return empty();
    delivery.attempts += 1;
    delivery.lastAttemptAt = new Date(instant);
    delivery.leaseUntil = future();
    return { rows: [{ attempts: delivery.attempts }], rowCount: 1 };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries') &&
    sql.includes("state='sent'")
  ) {
    const delivery = state.deliveries.find(
      (entry) =>
        entry.id === params[0] &&
        entry.state === 'processing' &&
        entry.leaseToken === params[1],
    );
    if (delivery === undefined) return empty();
    delivery.state = 'sent';
    delivery.sentAt = new Date(instant);
    delivery.leaseToken = null;
    delivery.leaseOwner = null;
    delivery.leaseUntil = null;
    delivery.lastErrorCode = null;
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.startsWith('UPDATE public.notification_deliveries d') &&
    sql.includes('state=CASE WHEN d.attempts >= $3')
  ) {
    const delivery = state.deliveries.find(
      (entry) =>
        entry.id === params[0] &&
        entry.state === 'processing' &&
        entry.leaseToken === params[1],
    );
    if (delivery === undefined) return empty();
    const failed = delivery.attempts >= Number(params[2]);
    delivery.state = failed ? 'failed' : 'pending';
    delivery.nextAttemptAt = failed ? null : future();
    delivery.leaseToken = null;
    delivery.leaseOwner = null;
    delivery.leaseUntil = null;
    delivery.lastErrorCode = String(params[4]);
    return { rows: [{ state: delivery.state }], rowCount: 1 };
  }

  throw new Error(`Unrouted subuser SQL: ${sql}`);
}

function deliveryRow(entry: DeliveryRow): Record<string, unknown> {
  return {
    id: entry.id,
    notification_id: entry.notificationId,
    channel: entry.channel,
    state: entry.state,
    locale: entry.locale,
    template_version: entry.templateVersion,
    attempts: entry.attempts,
    created_at: entry.createdAt.toISOString(),
    last_attempt_at:
      entry.lastAttemptAt === null ? null : entry.lastAttemptAt.toISOString(),
    next_attempt_at:
      entry.nextAttemptAt === null ? null : entry.nextAttemptAt.toISOString(),
    sent_at: entry.sentAt === null ? null : entry.sentAt.toISOString(),
    last_error_code: entry.lastErrorCode,
  };
}

class FakeSubuserClient {
  constructor(private readonly state: State) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}

  on(): void {}

  off(): void {}
}

function subuserPool(state: State): Pool {
  return {
    connect: async () => new FakeSubuserClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

async function expectDomainError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect(error).toMatchObject({ code });
}

describe('invitations and accept', () => {
  it('stores only the SHA-256 token hash and returns the clear token once', async () => {
    const state = baseState();
    const result = await createUserInvitation(subuserPool(state), ownerActor, {
      login: 'New.Member@Example.test',
      display_name: 'New Member',
    });

    expect(result.invite_token.startsWith('ab_inv_')).toBe(true);
    expect(result.invitation.login).toBe('new.member@example.test');
    expect(result.invitation.state).toBe('pending');

    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.user_invitations'),
    );
    expect(insert).toBeDefined();
    const storedHash = String(insert?.params[3]);
    expect(storedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(storedHash).toBe(sha256(result.invite_token));

    // The clear token must never reach SQL or the audit trail.
    const serialized = JSON.stringify(state.queries);
    expect(serialized).not.toContain(result.invite_token);
    const audit = state.activity.find(
      (entry) => entry.event === 'user_invitation_created',
    );
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit?.metadata)).not.toContain(result.invite_token);
  });

  it('rejects a cross-workspace password login conflict as invalid_transition', async () => {
    const state = baseState();
    state.credentials.push({
      id: '00000000-0000-4000-8000-000000000099',
      workspaceId: otherWorkspaceId,
      principalId: '00000000-0000-4000-8000-000000000098',
      kind: 'password',
      login: 'clash@example.test',
      version: 1,
      secretHash: 'e'.repeat(64),
      revokedAt: null,
      expiresAt: null,
    });

    await expectDomainError(
      createUserInvitation(subuserPool(state), ownerActor, {
        login: 'Clash@Example.test',
        display_name: 'Clash',
      }),
      'invalid_transition',
    );
  });

  it('rejects expired, revoked and unknown tokens and accepts a valid one', async () => {
    const state = baseState();
    const token = 'ab_inv_valid_token';
    const invite = addInvitation(state, { tokenHash: sha256(token) });
    addInvitation(state, {
      id: '00000000-0000-4000-8000-000000000051',
      login: 'expired@example.test',
      tokenHash: sha256('ab_inv_expired'),
      expiresAt: new Date(Date.now() - 1000),
    });
    addInvitation(state, {
      id: '00000000-0000-4000-8000-000000000052',
      login: 'revoked@example.test',
      tokenHash: sha256('ab_inv_revoked'),
      revokedAt: new Date(instant),
    });

    const pool = subuserPool(state);
    await expectDomainError(
      acceptUserInvitation(pool, {
        token: 'ab_inv_expired',
        passwordHash: 'x'.repeat(64),
      }),
      'validation_failed',
    );
    await expectDomainError(
      acceptUserInvitation(pool, {
        token: 'ab_inv_revoked',
        passwordHash: 'x'.repeat(64),
      }),
      'validation_failed',
    );
    await expectDomainError(
      acceptUserInvitation(pool, {
        token: 'ab_inv_unknown',
        passwordHash: 'x'.repeat(64),
      }),
      'validation_failed',
    );

    const accepted = await acceptUserInvitation(pool, {
      token,
      passwordHash: 'x'.repeat(64),
    });
    expect(accepted.workspace_role).toBe('member');
    expect(accepted.principal.kind).toBe('human');
    expect(accepted.principal.id).toBe('00000000-0000-4000-8000-000000000070');

    expect(
      state.principals.some(
        (entry) =>
          entry.id === accepted.principal.id &&
          entry.kind === 'human' &&
          entry.status === 'active',
      ),
    ).toBe(true);
    expect(
      state.memberships.some(
        (entry) =>
          entry.principalId === accepted.principal.id &&
          entry.role === 'member',
      ),
    ).toBe(true);
    expect(
      state.preferences.some(
        (entry) => entry.principalId === accepted.principal.id,
      ),
    ).toBe(true);
    expect(
      state.credentials.some(
        (entry) =>
          entry.principalId === accepted.principal.id &&
          entry.kind === 'password' &&
          entry.login === invite.login,
      ),
    ).toBe(true);
    expect(invite.acceptedAt).not.toBeNull();
  });

  it('creates project access when the invitation carries a project role', async () => {
    const state = baseState();
    addInvitation(state, {
      tokenHash: sha256('ab_inv_project'),
      login: 'project.member@example.test',
      projectId,
      projectRole: 'contributor',
    });

    const accepted = await acceptUserInvitation(subuserPool(state), {
      token: 'ab_inv_project',
      passwordHash: 'x'.repeat(64),
    });

    expect(
      state.projectAccess.some(
        (entry) =>
          entry.principalId === accepted.principal.id &&
          entry.projectId === projectId &&
          entry.role === 'contributor' &&
          entry.level === 'write',
      ),
    ).toBe(true);
  });

  it('rejects a cross-workspace login conflict during accept', async () => {
    const state = baseState();
    addInvitation(state, {
      tokenHash: sha256('ab_inv_conflict'),
      login: 'conflict@example.test',
    });
    state.credentials.push({
      id: '00000000-0000-4000-8000-000000000097',
      workspaceId: otherWorkspaceId,
      principalId: '00000000-0000-4000-8000-000000000096',
      kind: 'password',
      login: 'conflict@example.test',
      version: 1,
      secretHash: 'e'.repeat(64),
      revokedAt: null,
      expiresAt: null,
    });

    await expectDomainError(
      acceptUserInvitation(subuserPool(state), {
        token: 'ab_inv_conflict',
        passwordHash: 'x'.repeat(64),
      }),
      'invalid_transition',
    );
  });
});

describe('disableWorkspaceUser', () => {
  it('refuses owner and agent targets', async () => {
    const state = baseState();
    const pool = subuserPool(state);

    await expectDomainError(
      disableWorkspaceUser(pool, ownerActor, ownerPrincipalId),
      'forbidden',
    );
    await expectDomainError(
      disableWorkspaceUser(pool, ownerActor, agentPrincipalId),
      'forbidden',
    );
  });

  it('disables a human member and revokes credentials and sessions atomically', async () => {
    const state = baseState();
    const pool = subuserPool(state);

    const result = await disableWorkspaceUser(
      pool,
      ownerActor,
      targetPrincipalId,
    );
    expect(result).toEqual({
      principal_id: targetPrincipalId,
      status: 'disabled',
    });

    expect(
      state.principals.find((entry) => entry.id === targetPrincipalId)?.status,
    ).toBe('disabled');
    expect(
      state.credentials.find((entry) => entry.principalId === targetPrincipalId)
        ?.revokedAt,
    ).not.toBeNull();
    expect(
      state.sessions.find((entry) => entry.principalId === targetPrincipalId)
        ?.revokedAt,
    ).not.toBeNull();
    expect(
      state.activity.some((entry) => entry.event === 'user_disabled'),
    ).toBe(true);
  });
});

describe('per-human notifications and outbox access fence', () => {
  it('lets a human member read their own inbox, preferences and deliveries', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    addNotification(state, memberPrincipalId);
    addDelivery(state, { state: 'sent', sentAt: new Date(instant) });
    const pool = subuserPool(state);

    const inbox = await listNotifications(pool, memberActor, { limit: 10 });
    expect(inbox.returned).toBe(1);
    expect(inbox.notifications[0]?.id).toBe(notificationId);

    const preferences = await getNotificationPreferences(pool, memberActor);
    expect(preferences.channels.email?.verified).toBe(true);

    const deliveries = await listNotificationDeliveries(pool, memberActor, {
      limit: 10,
    });
    expect(deliveries.returned).toBe(1);
    expect(deliveries.deliveries[0]?.id).toBe(deliveryId);
  });

  it('forbids an agent api_token from the human notification surface', async () => {
    const state = baseState();
    const pool = subuserPool(state);

    await expectDomainError(
      listNotifications(pool, agentActor, { limit: 10 }),
      'forbidden',
    );
    await expectDomainError(
      getNotificationPreferences(pool, agentActor),
      'forbidden',
    );
    await expectDomainError(
      listNotificationDeliveries(pool, agentActor, { limit: 10 }),
      'forbidden',
    );
  });

  it('refuses a retry once the subuser lost project access', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    addNotification(state, memberPrincipalId);
    addDelivery(state, { state: 'failed', attempts: 1 });
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const pool = subuserPool(state);

    // Sanity: with access the exact binding still resolves.
    const accessible = await retryNotificationDelivery(
      pool,
      memberActor,
      deliveryId,
    );
    expect(accessible.delivery.state).toBe('pending');

    // Revoke the access row and reset the delivery to a terminal state.
    state.projectAccess.length = 0;
    const delivery = state.deliveries.find((entry) => entry.id === deliveryId);
    expect(delivery).toBeDefined();
    if (delivery !== undefined) {
      delivery.state = 'failed';
      delivery.attempts = 1;
    }

    await expectDomainError(
      retryNotificationDelivery(pool, memberActor, deliveryId),
      'notification_binding_unavailable',
    );
  });

  it('dead-letters a claimed delivery at claim time when access is gone', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    addNotification(state, memberPrincipalId);
    addDelivery(state);
    const calls: string[] = [];
    const transport: OutboxTransport = {
      async send(message) {
        calls.push(message.deliveryId);
      },
    };

    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
    });

    expect(outcome.deadLetter).toBe(1);
    expect(outcome.claimed).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.state).toBe('dead_letter');
    expect(state.deliveries[0]?.lastErrorCode).toBe('recipient_inactive');
  });

  it('dead-letters at the pre-dispatch fence when access is revoked after claim', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    addNotification(state, memberPrincipalId);
    addDelivery(state);
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const calls: string[] = [];
    const transport: OutboxTransport = {
      async send(message) {
        calls.push(message.deliveryId);
      },
    };

    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
      onClaimed: async () => {
        state.projectAccess.length = 0;
      },
    });

    expect(outcome.deadLetter).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.state).toBe('dead_letter');
    expect(state.deliveries[0]?.lastErrorCode).toBe('recipient_inactive');
  });

  it('dead-letters a reminder at claim time when the opt-in was withdrawn', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    addDelivery(state, { notificationId: reminder.id });
    state.reminderSuppression = 'reminder_optout';
    const calls: string[] = [];
    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: {
        email: {
          async send(message) {
            calls.push(message.deliveryId);
          },
        },
      },
    });
    expect(outcome.deadLetter).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.state).toBe('dead_letter');
    expect(state.deliveries[0]?.lastErrorCode).toBe('reminder_optout');
  });

  it('suppresses a reminder at the pre-dispatch fence when its source changed', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_review_pending_reminder',
    );
    addDelivery(state, { notificationId: reminder.id });
    const calls: string[] = [];
    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: {
        email: {
          async send(message) {
            calls.push(message.deliveryId);
          },
        },
      },
      onClaimed: async () => {
        state.reminderSuppression = 'reminder_source_ineligible';
      },
    });
    expect(outcome.deadLetter).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.lastErrorCode).toBe(
      'reminder_source_ineligible',
    );
  });

  it('retries a reminder once and never sends a duplicate', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    addDelivery(state, { notificationId: reminder.id });
    const calls: string[] = [];
    let fail = true;
    const transport: OutboxTransport = {
      async send(message) {
        calls.push(message.deliveryId);
        if (fail) {
          fail = false;
          throw new Error('provider unavailable');
        }
      },
    };
    const first = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
    });
    expect(first.scheduled).toBe(1);
    expect(state.deliveries).toHaveLength(1);
    const second = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
    });
    expect(second.sent).toBe(1);
    expect(state.deliveries).toHaveLength(1);
    expect(state.deliveries[0]?.state).toBe('sent');
    const third = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
    });
    expect(third.claimed).toBe(0);
    expect(calls).toHaveLength(2);
    expect(new Set(calls).size).toBe(1);
  });

  it('does not reclaim a lease held by another engine pass', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    addDelivery(state, { notificationId: reminder.id });
    const calls: string[] = [];
    const transport: OutboxTransport = {
      async send(message) {
        calls.push(message.deliveryId);
      },
    };
    const concurrent: { claimed: number | null } = { claimed: null };
    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
      onClaimed: async () => {
        concurrent.claimed = (
          await processOutboxOnce({
            database: { pool: subuserPool(state) },
            transports: { email: transport },
          })
        ).claimed;
      },
    });
    expect(concurrent.claimed).toBe(0);
    expect(outcome.sent).toBe(1);
    expect(calls).toEqual([deliveryId]);
  });

  it('preserves an existing binding denial over a reminder scope reason', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email', {
      bindingId: '00000000-0000-4000-8000-0000000000ff',
    });
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    addDelivery(state, { notificationId: reminder.id });
    state.reminderSuppression = 'reminder_optout';
    const calls: string[] = [];
    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: {
        email: {
          async send(message) {
            calls.push(message.deliveryId);
          },
        },
      },
    });
    expect(outcome.deadLetter).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.lastErrorCode).toBe('binding_changed');
  });

  it('refuses to revive a suppressed reminder on manual retry', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    state.projectAccess.push({
      workspaceId,
      projectId,
      principalId: memberPrincipalId,
      level: 'read',
      role: 'viewer',
      pullEnabled: false,
    });
    const reminder = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    addDelivery(state, {
      notificationId: reminder.id,
      state: 'failed',
      attempts: 1,
    });
    state.reminderSuppression = 'reminder_optout';
    await expectDomainError(
      retryNotificationDelivery(subuserPool(state), memberActor, deliveryId),
      'notification_binding_unavailable',
    );
  });

  it('dead-letters when the subuser principal is disabled', async () => {
    const state = baseState();
    addChannel(state, memberPrincipalId, 'email');
    addNotification(state, memberPrincipalId);
    addDelivery(state);
    const member = state.principals.find(
      (entry) => entry.id === memberPrincipalId,
    );
    expect(member).toBeDefined();
    if (member !== undefined) member.status = 'disabled';
    const calls: string[] = [];
    const transport: OutboxTransport = {
      async send(message) {
        calls.push(message.deliveryId);
      },
    };

    const outcome = await processOutboxOnce({
      database: { pool: subuserPool(state) },
      transports: { email: transport },
    });

    expect(outcome.deadLetter).toBe(1);
    expect(calls).toEqual([]);
    expect(state.deliveries[0]?.lastErrorCode).toBe('recipient_inactive');
  });
});

describe('self-service channel verification and unbind', () => {
  it('issues a six-digit code, stores its hash and delivers it once', async () => {
    const state = baseState();
    const delivered: Array<{ code: string; destination: string }> = [];
    const pool = subuserPool(state);

    const started = await startNotificationVerification(
      pool,
      memberActor,
      'email',
      { destination: 'member@example.test' },
      async (input) => {
        delivered.push({ code: input.code, destination: input.destination });
      },
    );

    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.destination).toBe('member@example.test');
    expect(delivered[0]?.code).toMatch(/^[0-9]{6}$/);
    expect(started.channel).toBe('email');
    expect(started.expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const challenge = state.challenges[0];
    expect(challenge).toBeDefined();
    expect(challenge?.codeHash).toBe(sha256(delivered[0]!.code));
    expect(challenge?.codeHash).not.toBe(delivered[0]!.code);
  });

  it('binds the channel on the correct code and counts wrong attempts', async () => {
    const state = baseState();
    const pool = subuserPool(state);
    let issued = '';
    await startNotificationVerification(
      pool,
      memberActor,
      'email',
      { destination: 'member@example.test' },
      async (input) => {
        issued = input.code;
      },
    );

    await expectDomainError(
      confirmNotificationVerification(pool, memberActor, 'email', {
        code: '000000',
      }),
      'validation_failed',
    );
    expect(state.challenges[0]?.attempts).toBe(1);

    const confirmed = await confirmNotificationVerification(
      pool,
      memberActor,
      'email',
      { code: issued },
    );
    expect(confirmed.channel).toBe('email');
    expect(confirmed.preference.verified).toBe(true);

    const channel = state.channels.find(
      (entry) => entry.principalId === memberPrincipalId,
    );
    expect(channel?.verifiedAt).not.toBeNull();
    expect(channel?.bindingId).not.toBeNull();
  });

  it('unbinds a channel, clearing destination and disabling it', async () => {
    const state = baseState();
    const channel = addChannel(state, memberPrincipalId, 'email');
    const pool = subuserPool(state);

    const result = await unbindNotificationChannel(pool, memberActor, 'email');
    expect(result.channel).toBe('email');
    expect(result.preference.enabled).toBe(false);
    expect(result.preference.verified).toBe(false);

    expect(channel.destination).toBeNull();
    expect(channel.bindingId).toBeNull();
    expect(channel.verifiedAt).toBeNull();
    expect(channel.enabled).toBe(false);
  });
});

describe('reminder inbox projection live authority', () => {
  it('omits reminder rows from the legacy default and exposes them only with the selector and live access', async () => {
    const state = baseState();
    addProjectAccess(state, memberPrincipalId, 'read', 'contributor');
    addReminderNotification(state, memberPrincipalId, 'task_due_reminder');
    const pool = subuserPool(state);

    const legacy = await listNotifications(pool, memberActor, { limit: 10 });
    expect(legacy.returned).toBe(0);

    const projected = await listNotifications(pool, memberActor, {
      limit: 10,
      reminders: true,
    });
    expect(projected.returned).toBe(1);
    expect(projected.notifications[0]?.event).toBe('task_due_reminder');

    state.projectAccess.length = 0;
    const downgraded = await listNotifications(pool, memberActor, {
      limit: 10,
      reminders: true,
    });
    expect(downgraded.returned).toBe(0);
  });

  it('requires current maintainer authority for review and stale reminders', async () => {
    const state = baseState();
    addProjectAccess(state, memberPrincipalId, 'write', 'viewer');
    addReminderNotification(
      state,
      memberPrincipalId,
      'task_review_pending_reminder',
    );
    addReminderNotification(
      state,
      memberPrincipalId,
      'task_progress_stale_reminder',
    );
    const pool = subuserPool(state);

    expect(
      (
        await listNotifications(pool, memberActor, {
          limit: 10,
          reminders: true,
        })
      ).returned,
    ).toBe(0);

    state.projectAccess[0]!.role = 'maintainer';
    const maintained = await listNotifications(pool, memberActor, {
      limit: 10,
      reminders: true,
    });
    expect(maintained.returned).toBe(2);
  });

  it('omits reminders in paused projects and keeps review rows independently visible', async () => {
    const state = baseState();
    addProjectAccess(state, memberPrincipalId, 'read', 'contributor');
    addReminderNotification(state, memberPrincipalId, 'task_due_reminder');
    addReminderNotification(state, memberPrincipalId, 'task_review_decided');
    state.notifications[1]!.event = 'task_review_decided';
    state.projects[0]!.status = 'paused';
    const pool = subuserPool(state);

    expect(
      (
        await listNotifications(pool, memberActor, {
          limit: 10,
          reminders: true,
          review: true,
        })
      ).returned,
    ).toBe(1);
  });

  it('mark-read requires the reminder selector, current project access and live row before replay', async () => {
    const state = baseState();
    addProjectAccess(state, memberPrincipalId, 'read', 'contributor');
    const row = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
    );
    const pool = subuserPool(state);

    await expectDomainError(
      markNotificationRead(pool, memberActor, row.id),
      'not_found',
    );

    const read = await markNotificationRead(
      pool,
      memberActor,
      row.id,
      false,
      true,
    );
    expect(read.notification.event).toBe('task_due_reminder');
    expect(read.notification.read_at).not.toBeNull();

    state.projectAccess.length = 0;
    await expectDomainError(
      markNotificationRead(pool, memberActor, row.id, false, true),
      'not_found',
    );
  });

  it('rejects a reminder mark-read in a different project even when another project is visible', async () => {
    const state = baseState();
    const otherProjectId = '00000000-0000-4000-8000-000000000099';
    state.projects.push({
      id: otherProjectId,
      workspaceId,
      status: 'active',
    });
    addProjectAccess(state, memberPrincipalId, 'read', 'contributor');
    const row = addReminderNotification(
      state,
      memberPrincipalId,
      'task_due_reminder',
      { projectId: otherProjectId, id: '00000000-0000-4000-8000-000000000098' },
    );
    const pool = subuserPool(state);

    await expectDomainError(
      markNotificationRead(pool, memberActor, row.id, false, true),
      'not_found',
    );
  });

  it('keeps the legacy mark-read response and review selector behavior unchanged', async () => {
    const state = baseState();
    addNotification(state, memberPrincipalId);
    addReminderNotification(state, memberPrincipalId, 'task_review_decided');
    const pool = subuserPool(state);

    const legacy = await markNotificationRead(
      pool,
      memberActor,
      notificationId,
    );
    expect(legacy.notification.event).toBe('task_assigned');
    expect(legacy.notification.read_at).not.toBeNull();

    await expectDomainError(
      markNotificationRead(pool, memberActor, state.notifications[1]!.id, true),
      'not_found',
    );
  });
});
