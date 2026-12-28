import { INITIAL_OWNER_ID, INITIAL_WORKSPACE_ID } from '@arkebraid/db';
import type { PoolClient } from 'pg';
import {
  isAgentPreset,
  projectPatchSchema,
  canonicalTimezone,
  type AgentPreset,
  preferencePatchSchema,
  type PreferencePatch,
  type Preferences,
  type PreferencesResponse,
} from '@arkebraid/contracts';

import {
  type Pool,
  type Actor,
  type Project,
  type ProjectRow,
  type AccessLevel,
  type AccessRow,
  type GrantAuditState,
  type ProjectPatch,
  type ProjectRole,
  DomainError,
  MAX_VERSION,
  PATCH_FIELDS,
  COLUMNS,
  record,
  exactKeys,
  uuid,
  positiveVersion,
  project,
  transaction,
  asActor,
  currentProof,
  lockProject,
  grantAuditState,
  authorizedProject,
} from './context.js';
export {
  DomainError,
  lockProjects,
  projectLockKey,
  readTransaction,
} from './context.js';
export { transitionProject } from './project-lifecycle.js';
export { evaluateTaskReadiness } from './readiness.js';
export { listProjectActivity, listTaskActivity } from './activity.js';
export {
  getProjectViewPreferences,
  updateProjectViewPreferences,
} from './project-view-preferences.js';
export {
  listSavedViews,
  getSavedView,
  createSavedView,
  updateSavedView,
  removeSavedView,
} from './saved-views.js';
export {
  attestNotificationBinding,
  getNotificationPreferences,
  listNotifications,
  markNotificationRead,
  updateNotificationPreference,
  unbindNotificationChannel,
  startNotificationVerification,
  confirmNotificationVerification,
} from './notifications.js';
export {
  getReminderPreferences,
  updateReminderPreferences,
  reminderLocalDate,
  runReminderPass,
  REMINDER_PASS_LIMITS,
  REMINDER_STALE_PROGRESS_MS,
} from './reminders.js';
export type {
  ReminderCursor,
  ReminderPassOptions,
  ReminderPassResult,
} from './reminders.js';
export {
  createRecurrenceSeries,
  listRecurrenceSeries,
  getRecurrenceSeries,
  previewRecurrence,
  editRecurrenceSeries,
  pauseRecurrenceSeries,
  resumeRecurrenceSeries,
  endRecurrenceSeries,
  reauthorizeRecurrenceSeries,
  runRecurrencePass,
  RECURRENCE_PASS_LIMITS,
} from './recurrence.js';
export type {
  RecurrencePassCursor,
  RecurrencePassOptions,
  RecurrencePassResult,
  RecurrenceBlockReason,
  RecurrencePreviewResult,
} from './recurrence.js';
export {
  listNotificationDeliveries,
  retryNotificationDelivery,
} from './deliveries.js';
export {
  writeQuestionNotification,
  writeTaskAssignmentNotification,
  writeReviewRequestNotifications,
  writeReviewDecisionNotification,
} from './notification-writer.js';
export type { DeliveryListQuery } from './deliveries.js';
export {
  processOutboxOnce,
  outboxBackoffDelayMs,
  OutboxTransportError,
  OUTBOX_DEFAULT_BASE_BACKOFF_MS,
  OUTBOX_DEFAULT_LEASE_MS,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_DEFAULT_MAX_BACKOFF_MS,
  OUTBOX_DEFAULT_MAX_CLAIM,
} from './outbox.js';
export type {
  ClaimedDelivery,
  OutboxBindingErrorCode,
  OutboxEngineOptions,
  OutboxLogger,
  OutboxMessage,
  OutboxOutcome,
  OutboxTransport,
  OutboxTransportErrorCode,
  OutboxTransports,
} from './outbox.js';
export {
  parseWebhookSecretKey,
  generateWebhookSecret,
  encryptWebhookSecret,
  decryptWebhookSecret,
  signWebhookPayload,
} from './webhook-crypto.js';
export { enqueueWebhookEvent } from './webhook-writer.js';
export {
  listWebhooks,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  rotateWebhookSecret,
  pingWebhook,
  listWebhookDeliveries,
  retryWebhookDelivery,
} from './webhooks.js';
export {
  processWebhookOutboxOnce,
  WebhookTransportError,
} from './webhook-outbox.js';
export type {
  WebhookTransport,
  WebhookTransportErrorCode,
  WebhookOutboxOptions,
} from './webhook-outbox.js';
export {
  listWorkspaceUsers,
  createUserInvitation,
  revokeUserInvitation,
  disableWorkspaceUser,
  acceptUserInvitation,
} from './workspace-users.js';
export { createComment, listComments } from './comments.js';
export {
  listTaskLinks,
  addTaskLink,
  removeTaskLink,
  syncTaskLinkStatus,
} from './links.js';
export {
  listTaskArtifactReferences,
  listProjectArtifactReferences,
  listProjectArtifactReferencesForContext,
  summarizeProjectArtifactReferences,
  addTaskArtifactReference,
  removeTaskArtifactReference,
} from './artifacts.js';
export {
  recordSubmission,
  recordEvidence,
  observeEvidence,
  verifyEvidence,
  listTaskEvidence,
  listTaskSubmissions,
  listProjectEvidenceForContext,
} from './evidence.js';
export { searchWorkspace } from './search.js';
export {
  captureTaskTemplate,
  captureProjectTemplate,
  importTemplate,
  getTemplate,
  exportTemplate,
  listTemplates,
  updateTemplate,
  setTemplateArchived,
  applyTaskTemplate,
  applyProjectTemplate,
} from './templates.js';
export { listCalendar } from './calendar.js';
export { listTimeline } from './timeline.js';
export { getTaskPlanning, updateTaskPlanning } from './task-planning.js';
export {
  createMilestone,
  getMilestone,
  listMilestones,
  updateMilestone,
  setMilestoneArchived,
  getTaskMilestone,
  setTaskMilestone,
} from './milestones.js';
export type {
  Actor,
  Project,
  ProjectPatch,
  DomainErrorCode,
  EffectiveProjectRole,
  ProjectRole,
} from './context.js';
export {
  listProjectMembers,
  setProjectMemberRole,
  removeProjectMember,
} from './project-members.js';
export {
  createProject,
  createTask,
  getTask,
  updateTask,
  trashTask,
  restoreTask,
  listTasks,
  listReadyTasks,
} from './core.js';
export type { WriteResult } from './core.js';
export { getProjectContext } from './startup-context.js';
export type {
  ProjectContext,
  ProjectContextResponse,
  ContextTask,
  ContextQuestion,
  ContextHandoff,
  ContextBlocker,
} from './startup-context.js';
export * from './execution.js';
export {
  currentReviewPolicy,
  reviewRequiredForTask,
  pinForNewClaim,
  claimReviewPin,
  assertClaimNotReviewBound,
  assertNoPendingReview,
  assertTaskNotReviewBound,
  setProjectReviewPolicy,
  submitTaskForReview,
  acceptTaskReview,
  requestReviewChanges,
  getTaskReview,
  getTaskReviewHistory,
  getTaskReviewStatus,
  listProjectReviewsForContext,
  listReviewQueue,
} from './reviews.js';
export { currentContextPolicy, setContextPolicy } from './context-policy.js';
export { getClaimContext } from './context-snapshots.js';
export {
  listIdeas,
  restoreIdea,
  getIdea,
  createIdea,
  updateIdea,
  trashIdea,
  convertIdea,
} from './ideas.js';
export {
  listProjectLabels,
  createProjectLabel,
  updateProjectLabel,
  deleteProjectLabel,
  setTaskLabels,
} from './labels.js';
export {
  addTaskDependency,
  removeTaskDependency,
  listTaskDependencies,
  setTaskManualBlocker,
  clearTaskManualBlocker,
} from './dependencies.js';
export {
  getQuestion,
  createProjectQuestion,
  createTaskQuestion,
  answerQuestion,
  withdrawQuestion,
  reopenQuestion,
  reassignQuestion,
  listProjectQuestions,
  listQuestionRecipients,
  listInboxPreview,
  listTaskQuestions,
  listQuestionAnswers,
  listQuestionHistory,
  saveTaskResult,
  handoffTask,
  listTaskProgress,
} from './questions.js';
export { exportProject } from './portability-export.js';
export {
  listDecisions,
  getDecision,
  createDecision,
  updateDecision,
  acceptDecision,
  rejectDecision,
  supersedeDecision,
  listDecisionHistory,
  listDecisionRevisions,
  listDecisionActivity,
  searchProjectDecisions,
} from './decisions.js';
export {
  importProjectCreate,
  importProjectMerge,
  deterministicUuid,
  sortTasksTopologically,
  emptyImportCounts,
} from './portability-import.js';

export async function listProjects(
  pool: Pool,
  actor: Actor,
  options: { limit: number; cursor?: string },
): Promise<{
  projects: Project[];
  returned: number;
  next_cursor: string | null;
}> {
  if (
    !record(options) ||
    !exactKeys(options, ['limit', 'cursor']) ||
    !Number.isInteger(options.limit) ||
    options.limit < 1 ||
    options.limit > 100
  ) {
    throw new DomainError('validation_failed');
  }
  const cursor = options.cursor === undefined ? null : uuid(options.cursor);
  const limit = options.limit;
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    const result = await client.query<
      ProjectRow & { access_role?: ProjectRole | null }
    >(
      `SELECT ${COLUMNS}, a.role AS access_role FROM public.projects AS p
      LEFT JOIN public.project_access AS a
        ON a.workspace_id = p.workspace_id AND a.project_id = p.id AND a.principal_id = $3
      WHERE p.workspace_id = $1
        AND ($2::boolean OR a.principal_id IS NOT NULL)
        AND ($4::uuid IS NULL OR p.id > $4::uuid)
      ORDER BY p.id ASC LIMIT $5`,
      [current.workspaceId, owner, current.principalId, cursor, limit + 1],
    );
    const rows = result.rows.slice(0, limit);
    return {
      projects: rows.map((row) => {
        const { access_role, ...base } = row;
        return project({
          ...base,
          current_role: owner ? 'owner' : (access_role ?? 'viewer'),
        });
      }),
      returned: rows.length,
      next_cursor: result.rows.length > limit ? rows.at(-1)!.id : null,
    };
  });
}

export async function authorizeProject(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  level: AccessLevel,
): Promise<Project> {
  const id = uuid(suppliedId);
  if (level !== 'read' && level !== 'write' && level !== 'maintain')
    throw new DomainError('validation_failed');
  return asActor(pool, actor, id, async (client, current, owner) =>
    project(
      await authorizedProject(client, current, owner, id, level, false, 'read'),
    ),
  );
}

export async function getProject(
  pool: Pool,
  actor: Actor,
  id: string,
): Promise<Project> {
  return authorizeProject(pool, actor, id, 'read');
}

function patchInput(value: ProjectPatch): ProjectPatch {
  const parsed = projectPatchSchema.safeParse(value);
  if (!parsed.success) throw new DomainError('validation_failed');
  return parsed.data;
}

export async function updateProject(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  expectedVersion: number,
  suppliedPatch: ProjectPatch,
): Promise<Project> {
  const id = uuid(suppliedId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const patch = patchInput(suppliedPatch);
  return asActor(pool, actor, id, async (client, current, owner) => {
    const previous = await authorizedProject(
      client,
      current,
      owner,
      id,
      'maintain',
      true,
      'project.update',
    );
    if (previous.status === 'archived')
      throw new DomainError('project_archived');
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (previous.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    await currentProof(client, current);
    const fields = PATCH_FIELDS.filter((field) => patch[field] !== undefined);
    const changedFields = fields
      .filter((field) => previous[field] !== patch[field])
      .sort();
    const values: unknown[] = [current.workspaceId, id, expectedVersion];
    const assignments = fields.map((field) => {
      values.push(
        field === 'readiness_policy'
          ? JSON.stringify(patch[field])
          : patch[field],
      );
      return field === 'readiness_policy'
        ? `${field} = $${values.length}::jsonb`
        : `${field} = $${values.length}`;
    });
    const updated = await client.query<ProjectRow>(
      `UPDATE public.projects AS p SET ${assignments.join(', ')},
      version = version + 1, updated_at = clock_timestamp()
      WHERE p.workspace_id = $1 AND p.id = $2 AND p.version = $3 RETURNING ${COLUMNS}`,
      values,
    );
    const row = updated.rows[0];
    if (row === undefined) throw new DomainError('conflict_stale_version');
    await client.query(
      `INSERT INTO public.activity_log (workspace_id, actor_id, event, subject_id, metadata)
      VALUES ($1, $2, 'project_updated', $3, $4::jsonb)`,
      [
        current.workspaceId,
        current.principalId,
        id,
        JSON.stringify({
          changed_fields: changedFields,
          previous_version: previous.version,
          version: row.version,
        }),
      ],
    );
    return project({ ...row, current_role: previous.current_role });
  });
}

async function initialOwner(client: PoolClient): Promise<void> {
  const principal = await client.query<{ kind: string; status: string }>(
    'SELECT kind, status FROM public.principals WHERE workspace_id = $1 AND id = $2 FOR SHARE',
    [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
  );
  if (
    principal.rows[0]?.kind !== 'human' ||
    principal.rows[0]?.status !== 'active'
  )
    throw new DomainError('forbidden');
  const membership = await client.query<{ role: string }>(
    'SELECT role FROM public.memberships WHERE workspace_id = $1 AND principal_id = $2 FOR SHARE',
    [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
  );
  if (membership.rows[0]?.role !== 'owner') throw new DomainError('forbidden');
}

async function accessTarget(
  client: PoolClient,
  projectId: string,
  principalId: string,
  requireActive = true,
): Promise<void> {
  const found = await client.query(
    'SELECT id FROM public.projects WHERE workspace_id = $1 AND id = $2 FOR UPDATE',
    [INITIAL_WORKSPACE_ID, projectId],
  );
  if (found.rowCount !== 1) throw new DomainError('not_found');
  const target = await client.query<{ kind: string; status: string }>(
    'SELECT kind, status FROM public.principals WHERE workspace_id = $1 AND id = $2 FOR SHARE',
    [INITIAL_WORKSPACE_ID, principalId],
  );
  if (
    target.rows[0]?.kind !== 'agent' ||
    (requireActive && target.rows[0]?.status !== 'active')
  )
    throw new DomainError('not_found');
  const membership = await client.query<{ role: string }>(
    'SELECT role FROM public.memberships WHERE workspace_id = $1 AND principal_id = $2 FOR SHARE',
    [INITIAL_WORKSPACE_ID, principalId],
  );
  if (membership.rows[0]?.role !== 'member') throw new DomainError('not_found');
}

async function accessAudit(
  client: PoolClient,
  projectId: string,
  principalId: string,
  before: GrantAuditState | null,
  after: GrantAuditState | null,
): Promise<void> {
  await client.query(
    `INSERT INTO public.activity_log (workspace_id, actor_id, event, subject_id, metadata)
    VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      INITIAL_WORKSPACE_ID,
      INITIAL_OWNER_ID,
      after === null ? 'project_access_revoked' : 'project_access_granted',
      projectId,
      JSON.stringify({ target_principal_id: principalId, before, after }),
    ],
  );
}

export async function setProjectAccess(
  pool: Pool,
  input: {
    projectId: string;
    principalId: string;
    level: AccessLevel;
    pullEnabled: boolean;
    /**
     * Omitted preserves the stored preset (legacy when the grant has none);
     * an explicit null is the owner's authorized clear.
     */
    preset?: AgentPreset | null;
  },
): Promise<{ changed: boolean }> {
  if (
    !record(input) ||
    !exactKeys(input, [
      'projectId',
      'principalId',
      'level',
      'pullEnabled',
      'preset',
    ]) ||
    (input.level !== 'read' && input.level !== 'write') ||
    typeof input.pullEnabled !== 'boolean' ||
    (input.pullEnabled && input.level !== 'write') ||
    (input.preset !== undefined &&
      input.preset !== null &&
      !isAgentPreset(input.preset))
  )
    throw new DomainError('validation_failed');
  const projectId = uuid(input.projectId);
  const principalId = uuid(input.principalId);
  const level = input.level;
  const role: ProjectRole = level === 'write' ? 'contributor' : 'viewer';
  const pullEnabled = input.pullEnabled;
  const requestedPreset = input.preset;
  return transaction(pool, async (client) => {
    await lockProject(client, projectId);
    await initialOwner(client);
    await accessTarget(client, projectId, principalId);
    const current = await client.query<AccessRow>(
      'SELECT level, pull_enabled, preset FROM public.project_access WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3 FOR UPDATE',
      [INITIAL_WORKSPACE_ID, projectId, principalId],
    );
    const before = current.rows[0] ?? null;
    // Omitted keeps the stored preset; an explicit null clears it. A new
    // grant with no preset stays legacy-equivalent.
    const preset =
      requestedPreset === undefined
        ? (before?.preset ?? null)
        : requestedPreset;
    if (
      before?.level === level &&
      before.pull_enabled === pullEnabled &&
      (before.preset ?? null) === preset
    )
      return { changed: false };
    await client.query(
      `INSERT INTO public.project_access (workspace_id, project_id, principal_id, level, role, pull_enabled, preset)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (project_id, principal_id) DO UPDATE
      SET level = EXCLUDED.level, role = EXCLUDED.role, pull_enabled = EXCLUDED.pull_enabled, preset = EXCLUDED.preset`,
      [
        INITIAL_WORKSPACE_ID,
        projectId,
        principalId,
        level,
        role,
        pullEnabled,
        preset,
      ],
    );
    await accessAudit(
      client,
      projectId,
      principalId,
      grantAuditState(before),
      grantAuditState({ level, pull_enabled: pullEnabled, preset }),
    );
    return { changed: true };
  });
}

export async function revokeProjectAccess(
  pool: Pool,
  input: { projectId: string; principalId: string },
): Promise<{ changed: boolean }> {
  if (!record(input) || !exactKeys(input, ['projectId', 'principalId']))
    throw new DomainError('validation_failed');
  const projectId = uuid(input.projectId);
  const principalId = uuid(input.principalId);
  return transaction(pool, async (client) => {
    await lockProject(client, projectId);
    await initialOwner(client);
    await accessTarget(client, projectId, principalId, false);
    const current = await client.query<AccessRow>(
      'SELECT level, pull_enabled, preset FROM public.project_access WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3 FOR UPDATE',
      [INITIAL_WORKSPACE_ID, projectId, principalId],
    );
    const before = current.rows[0];
    if (before === undefined) return { changed: false };
    await client.query(
      'DELETE FROM public.project_access WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3',
      [INITIAL_WORKSPACE_ID, projectId, principalId],
    );
    await accessAudit(
      client,
      projectId,
      principalId,
      grantAuditState(before),
      null,
    );
    return { changed: true };
  });
}

interface PreferenceRow {
  locale: Preferences['locale'];
  theme: Preferences['theme'];
  timezone: string;
  version: number;
}
const PREFERENCE_FIELDS = ['locale', 'theme', 'timezone'] as const;

function preferenceResponse(row: PreferenceRow): PreferencesResponse {
  const timezone = canonicalTimezone(row.timezone);
  return {
    preferences: {
      locale: row.locale,
      theme: row.theme,
      timezone: timezone ?? 'UTC',
      version: row.version,
      timezone_fallback: timezone === null,
    },
  };
}

async function preferenceRow(
  client: PoolClient,
  actor: Actor,
  write: boolean,
): Promise<PreferenceRow> {
  const result = await client.query<PreferenceRow>(
    `SELECT locale, theme, timezone, version FROM public.preferences
    WHERE workspace_id = $1 AND principal_id = $2 ${write ? 'FOR UPDATE' : 'FOR SHARE'}`,
    [actor.workspaceId, actor.principalId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new DomainError('not_found');
  return row;
}

/** Current actor only; legacy timezone fallback is presentation, never a read-side write. */
export async function getPreferences(
  pool: Pool,
  actor: Actor,
): Promise<PreferencesResponse> {
  return asActor(pool, actor, undefined, async (client, current) =>
    preferenceResponse(await preferenceRow(client, current, false)),
  );
}

export async function updatePreferences(
  pool: Pool,
  actor: Actor,
  expectedVersion: number,
  suppliedPatch: PreferencePatch,
): Promise<PreferencesResponse> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const parsed = preferencePatchSchema.safeParse(suppliedPatch);
  if (!parsed.success) throw new DomainError('validation_failed');
  const patch = parsed.data;
  return asActor(pool, actor, undefined, async (client, current) => {
    const previous = await preferenceRow(client, current, true);
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (previous.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    await currentProof(client, current);
    const fields = PREFERENCE_FIELDS.filter(
      (field) => patch[field] !== undefined,
    );
    const changedFields = fields
      .filter((field) => patch[field] !== previous[field])
      .sort();
    const values: unknown[] = [
      current.workspaceId,
      current.principalId,
      expectedVersion,
    ];
    const assignments = fields.map((field) => {
      values.push(patch[field]);
      return `${field} = $${values.length}`;
    });
    const result = await client.query<PreferenceRow>(
      `UPDATE public.preferences SET ${assignments.join(', ')}, version = version + 1
      WHERE workspace_id = $1 AND principal_id = $2 AND version = $3
      RETURNING locale, theme, timezone, version`,
      values,
    );
    const row = result.rows[0];
    if (row === undefined) throw new DomainError('conflict_stale_version');
    await client.query(
      `INSERT INTO public.activity_log (workspace_id, actor_id, event, subject_id, metadata)
      VALUES ($1, $2, 'preferences_updated', $2, $3::jsonb)`,
      [
        current.workspaceId,
        current.principalId,
        JSON.stringify({
          changed_fields: changedFields,
          previous_version: previous.version,
          version: row.version,
        }),
      ],
    );
    return preferenceResponse(row);
  });
}

export * from './agent-administration.js';
