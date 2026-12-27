import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  projectCreateSchema,
  projectSchema,
  readyTaskQuerySchema,
  readyTaskResponseSchema,
  taskCreateSchema,
  taskListQuerySchema,
  taskPatchSchema,
  taskSchema,
  type AgentAction,
  type ProjectCreate,
  type ReadyTaskQuery,
  type Task,
  type TaskCreate,
  type TaskListQuery,
  type TaskPatch,
  type ProjectReadinessPolicy,
} from '@arkebraid/contracts';
import {
  type Actor,
  type Pool,
  type Project,
  type ProjectRow,
  type AccessLevel,
  type AccessRow,
  COLUMNS,
  DomainError,
  MAX_VERSION,
  actorInput,
  asActor,
  authorizedProject,
  currentProof,
  positiveVersion,
  project,
  transaction,
  record,
  uuid,
} from './context.js';
import { bumpRelatedTasks, checkAncestors, unfinished } from './hierarchy.js';
import { replaceTaskLabelsIn, validateProjectLabelIds } from './labels.js';
import { writeTaskAssignmentNotification } from './notification-writer.js';
import {
  bumpDependentTasks,
  checkWaitCycle,
  ECMASCRIPT_WHITESPACE_PATTERN,
  evaluateTaskReadiness,
  satisfiedPrerequisite,
  selectionReason,
} from './readiness.js';
import { enqueueWebhookEvent } from './webhook-writer.js';
import {
  assertNoPendingReview,
  assertNoPendingReviewForParent,
  pendingReviewExists,
} from './review-fence.js';

export interface WriteResult<T> {
  value: T;
  replayed: boolean;
}

const TASK_COLUMNS = `t.id,t.workspace_id,t.project_id,t.number,t.title,t.description,
  t.acceptance_criteria,t.lifecycle,t.assignee_id,t.pull_enabled,t.priority,t.position,t.parent_id,t.origin_idea_id,
  t.due_date::text AS due_date,t.version,t.created_by_id,t.trashed_at,t.trashed_by_id,
  t.created_at,t.updated_at,
  to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at,
  a.display_name AS assignee_name,a.kind AS assignee_kind,
  c.generation AS claim_generation,c.principal_id AS claim_principal_id,
  c.acquired_at AS claim_acquired_at,c.last_progress_at AS claim_last_progress_at,
  c.acknowledged_handoff_id AS claim_acknowledged_handoff_id,
  h.display_name AS claim_principal_name,h.kind AS claim_principal_kind,
  r.id AS completion_id,r.generation AS completion_generation,r.author_id AS completion_author_id,
  r.result AS completion_result,r.created_at AS completion_created_at,
  (SELECT count(*)::integer FROM public.questions AS b
    WHERE b.workspace_id=t.workspace_id AND b.project_id=t.project_id
      AND b.task_id=t.id AND b.blocking AND b.state='open') AS blocking_question_count,
  (SELECT count(*)::integer FROM public.task_external_links AS l
    WHERE l.workspace_id=t.workspace_id AND l.project_id=t.project_id
      AND l.task_id=t.id AND l.kind IN ('pull_request','commit')) AS external_link_count,
  children.child_count,children.open_child_count,deps.blocking_prerequisite_count,
  mb.id AS manual_blocker_id,mb.reason AS manual_blocker_reason,
  mb.set_by_id AS manual_blocker_author_id,mb.set_at AS manual_blocker_set_at,
  p.status AS project_status,p.readiness_policy AS project_readiness_policy,
  COALESCE(lbl.labels, '[]'::jsonb) AS labels`;
const TASK_FROM = `public.tasks AS t JOIN public.projects AS p
  ON p.workspace_id=t.workspace_id AND p.id=t.project_id
  LEFT JOIN public.principals AS a
  ON a.workspace_id=t.workspace_id AND a.id=t.assignee_id
  LEFT JOIN public.claims AS c ON c.workspace_id=t.workspace_id AND c.project_id=t.project_id
    AND c.task_id=t.id AND c.state='active'
  LEFT JOIN public.principals AS h ON h.workspace_id=c.workspace_id AND h.id=c.principal_id
  LEFT JOIN LATERAL (
    SELECT id,reason,set_by_id,set_at FROM public.manual_blockers mb2
    WHERE mb2.workspace_id=t.workspace_id AND mb2.project_id=t.project_id
      AND mb2.task_id=t.id AND mb2.cleared_at IS NULL
    LIMIT 1
  ) AS mb ON TRUE
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS blocking_prerequisite_count
    FROM public.task_dependencies d
    JOIN public.tasks p ON p.workspace_id=d.workspace_id
      AND p.project_id=d.prerequisite_project_id
      AND p.id=d.prerequisite_task_id
    WHERE d.workspace_id=t.workspace_id AND d.project_id=t.project_id AND d.dependent_task_id=t.id
      AND NOT (${satisfiedPrerequisite})
  ) AS deps
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS child_count,
      (count(*) FILTER (WHERE ch.lifecycle IN ('open','in_progress')))::integer AS open_child_count
    FROM public.tasks ch WHERE ch.workspace_id=t.workspace_id AND ch.project_id=t.project_id
      AND ch.parent_id=t.id AND ch.trashed_at IS NULL
  ) AS children
  LEFT JOIN LATERAL (
    SELECT id,generation,author_id,result,created_at FROM public.task_completions
    WHERE workspace_id=t.workspace_id AND project_id=t.project_id AND task_id=t.id
      AND t.lifecycle='done'
    ORDER BY created_at DESC,id DESC LIMIT 1
  ) AS r ON TRUE
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object('id', pl.id, 'name', pl.name, 'color', pl.color)
      ORDER BY lower(pl.name), pl.id
    ) AS labels
    FROM public.task_labels tl
    JOIN public.project_labels pl
      ON pl.workspace_id=tl.workspace_id AND pl.project_id=tl.project_id AND pl.id=tl.label_id
    WHERE tl.workspace_id=t.workspace_id AND tl.project_id=t.project_id AND tl.task_id=t.id
  ) AS lbl ON TRUE`;
const PRIORITY = `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;
const PATCH_FIELDS = [
  'title',
  'description',
  'acceptance_criteria',
  'assignee_id',
  'pull_enabled',
  'priority',
  'position',
  'due_date',
] as const;
type TaskRow = Omit<
  Task,
  | 'external_link_count'
  | 'labels'
  | 'assignee'
  | 'active_claim'
  | 'completion'
  | 'manual_blocker'
  | 'readiness'
  | 'created_at'
  | 'updated_at'
  | 'trashed_at'
> & {
  created_at: Date | string;
  updated_at: Date | string;
  trashed_at: Date | string | null;
  cursor_created_at: string;
  assignee_name: string | null;
  assignee_kind: 'human' | 'agent' | null;
  claim_generation: string | null;
  claim_principal_id: string | null;
  claim_acquired_at: Date | string | null;
  claim_last_progress_at: Date | string | null;
  claim_acknowledged_handoff_id: string | null;
  project_status: 'active' | 'paused' | 'archived';
  project_readiness_policy: ProjectReadinessPolicy;
  claim_principal_name: string | null;
  claim_principal_kind: 'human' | 'agent' | null;
  completion_id: string | null;
  completion_generation: string | null;
  completion_author_id: string | null;
  completion_result: string | null;
  completion_created_at: Date | string | null;
  manual_blocker_id: string | null;
  manual_blocker_reason: string | null;
  manual_blocker_author_id: string | null;
  manual_blocker_set_at: Date | string | null;
  external_link_count?: number;
  labels?: unknown;
};

function task(row: TaskRow): Task {
  return taskSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    number: row.number,
    title: row.title,
    description: row.description,
    acceptance_criteria: row.acceptance_criteria,
    lifecycle: row.lifecycle,
    parent_id: row.parent_id,
    origin_idea_id: row.origin_idea_id,
    child_count: row.child_count,
    open_child_count: row.open_child_count,
    assignee_id: row.assignee_id,
    pull_enabled: row.pull_enabled,
    priority: row.priority,
    position: row.position,
    due_date: row.due_date,
    version: row.version,
    created_by_id: row.created_by_id,
    trashed_by_id: row.trashed_by_id,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    blocking_question_count: row.blocking_question_count,
    blocking_prerequisite_count: row.blocking_prerequisite_count,
    external_link_count: row.external_link_count ?? 0,
    manual_blocker:
      row.manual_blocker_id === null
        ? null
        : {
            id: row.manual_blocker_id,
            reason: row.manual_blocker_reason,
            set_by_id: row.manual_blocker_author_id,
            set_at: new Date(row.manual_blocker_set_at!).toISOString(),
          },
    trashed_at:
      row.trashed_at === null ? null : new Date(row.trashed_at).toISOString(),
    assignee:
      row.assignee_id === null
        ? null
        : {
            id: row.assignee_id,
            display_name: row.assignee_name,
            kind: row.assignee_kind,
          },
    active_claim:
      row.claim_generation === null
        ? null
        : {
            generation: row.claim_generation,
            principal_id: row.claim_principal_id,
            principal: {
              id: row.claim_principal_id,
              display_name: row.claim_principal_name,
              kind: row.claim_principal_kind,
            },
            acquired_at: new Date(row.claim_acquired_at!).toISOString(),
            last_progress_at:
              row.claim_last_progress_at === null
                ? null
                : new Date(row.claim_last_progress_at).toISOString(),
            acknowledged_handoff_id: row.claim_acknowledged_handoff_id ?? null,
          },
    completion:
      row.completion_id === null
        ? null
        : {
            id: row.completion_id,
            generation: row.completion_generation,
            author_id: row.completion_author_id,
            result: row.completion_result,
            created_at: new Date(row.completion_created_at!).toISOString(),
          },
    labels: row.labels ?? [],
    readiness: evaluateTaskReadiness(
      {
        description: row.description,
        acceptance_criteria: row.acceptance_criteria,
        blocking_question_count: row.blocking_question_count,
        blocking_prerequisite_count: row.blocking_prerequisite_count,
        manual_blocker: row.manual_blocker_id === null ? null : {},
        child_count: row.child_count,
        trashed_at:
          row.trashed_at === null
            ? null
            : new Date(row.trashed_at).toISOString(),
        lifecycle: row.lifecycle,
      },
      {
        status: row.project_status,
        readiness_policy: row.project_readiness_policy,
      },
    ),
  });
}

export function parsed<T>(
  schema: {
    safeParse(input: unknown): { success: true; data: T } | { success: false };
  },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DomainError('validation_failed');
  return result.data;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (record(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** A bounded, independent maintenance transaction avoids taking project locks while purging. */
export async function purgeExpired(pool: Pool): Promise<void> {
  try {
    await transaction(pool, async (client) =>
      client.query(`WITH expired AS (
      SELECT ctid FROM public.idempotency_records WHERE expires_at <= clock_timestamp()
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    ) DELETE FROM public.idempotency_records AS r USING expired WHERE r.ctid=expired.ctid`),
    );
  } catch {
    throw new DomainError('service_unavailable');
  }
}

interface StoredIdempotency {
  request_hash: string;
  response: unknown;
  project_id: string | null;
  resource_id: string;
  response_status: number;
}

function defaultResourceId<T>(value: T): string {
  if (!record(value) || typeof value.id !== 'string')
    throw new DomainError('service_unavailable');
  return value.id;
}

/**
 * Replay an accepted idempotency record under the same scoped auth, expiry and
 * mismatch semantics as a normal replay. Shared by `idempotent` and
 * `replayOnly` so the two paths cannot drift.
 */
async function storedReplay<T>(
  client: PoolClient,
  actor: Actor,
  projectId: string | null | undefined,
  operation: string,
  keyHash: string,
  requestHash: string,
  responseStatus: 200 | 201,
  schema: { parse(value: unknown): T },
  resourceId: (value: T) => string,
): Promise<WriteResult<T> | null> {
  const previous = await client.query<StoredIdempotency>(
    `SELECT request_hash,response,project_id,resource_id,response_status
    FROM public.idempotency_records
    WHERE workspace_id=$1 AND principal_id=$2 AND operation=$3 AND key_hash=$4 FOR UPDATE`,
    [actor.workspaceId, actor.principalId, operation, keyHash],
  );
  const saved = previous.rows[0];
  if (saved === undefined) return null;
  if (saved.request_hash !== requestHash)
    throw new DomainError('idempotency_conflict');
  // Workspace creation has no pre-existing project selector. Recheck access to the recorded one.
  if (projectId === undefined) {
    if (saved.project_id !== null)
      throw new DomainError('idempotency_conflict');
  } else if (projectId === null)
    await authorizedProject(client, actor, true, saved.project_id!, 'write');
  else if (saved.project_id !== projectId)
    throw new DomainError('idempotency_conflict');
  const value = schema.parse(saved.response);
  if (
    resourceId(value) !== saved.resource_id ||
    saved.response_status !== responseStatus
  )
    throw new DomainError('service_unavailable');
  return { value, replayed: true };
}

/**
 * Replay an accepted idempotency record without executing the operation.
 * Commands that must not perform outbound work for an already accepted request
 * probe with this under the same scoped lock and auth fence, and proceed only
 * when no record exists yet. The transactional admission check still happens in
 * `idempotent`, so a concurrent first admission cannot be bypassed.
 */
export async function replayOnly<T>(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  operation: string,
  key: string,
  intent: unknown,
  responseStatus: 200 | 201,
  schema: { parse(value: unknown): T },
  resource?: (value: T) => string,
): Promise<WriteResult<T> | null> {
  const keyHash = hash(key);
  const requestHash = hash(JSON.stringify(canonical(intent)));
  await client.query(
    `DELETE FROM public.idempotency_records
    WHERE principal_id=$1 AND operation=$2 AND key_hash=$3 AND expires_at<=clock_timestamp()`,
    [actor.principalId, operation, keyHash],
  );
  return storedReplay(
    client,
    actor,
    projectId,
    operation,
    keyHash,
    requestHash,
    responseStatus,
    schema,
    resource ?? defaultResourceId,
  );
}

export async function idempotent<T>(
  client: PoolClient,
  actor: Actor,
  projectId: string | null | undefined,
  operation: string,
  key: string,
  intent: unknown,
  responseStatus: 200 | 201,
  schema: { parse(value: unknown): T },
  execute: () => Promise<T>,
  resource?: (value: T) => string,
): Promise<WriteResult<T>> {
  const resourceId = resource ?? defaultResourceId;
  const keyHash = hash(key);
  const requestHash = hash(JSON.stringify(canonical(intent)));
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    `arkebraid:idempotency:${actor.principalId}:${operation}:${keyHash}`,
  ]);
  await client.query(
    `DELETE FROM public.idempotency_records
    WHERE principal_id=$1 AND operation=$2 AND key_hash=$3 AND expires_at<=clock_timestamp()`,
    [actor.principalId, operation, keyHash],
  );
  const replayed = await storedReplay(
    client,
    actor,
    projectId,
    operation,
    keyHash,
    requestHash,
    responseStatus,
    schema,
    resourceId,
  );
  if (replayed !== null) return replayed;
  const value = await execute();
  const targetProject =
    projectId === undefined ? null : (projectId ?? resourceId(value));
  await currentProof(client, actor);
  await client.query(
    `INSERT INTO public.idempotency_records
    (workspace_id,principal_id,operation,key_hash,request_hash,project_id,resource_id,response_status,response,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,clock_timestamp()+interval '24 hours')`,
    [
      actor.workspaceId,
      actor.principalId,
      operation,
      keyHash,
      requestHash,
      targetProject,
      resourceId(value),
      responseStatus,
      JSON.stringify(value),
    ],
  );
  return { value, replayed: false };
}

export async function audit(
  client: PoolClient,
  actor: Actor,
  event: string,
  subject: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.activity_log(workspace_id,actor_id,event,subject_id,metadata)
    VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [
      actor.workspaceId,
      actor.principalId,
      event,
      subject,
      JSON.stringify(metadata),
    ],
  );
}

/**
 * Server-attributed activity for a scheduled materialisation. The row carries
 * no human actor because the authoriser did not issue a live request; the
 * genuine authorising principal and the immutable schedule source are disclosed
 * in metadata instead. The default `task_created` event shape is preserved.
 */
async function auditScheduled(
  client: PoolClient,
  workspaceId: string,
  event: string,
  subject: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.activity_log(workspace_id,actor_id,event,subject_id,metadata)
    VALUES ($1,NULL,$2,$3,$4::jsonb)`,
    [workspaceId, event, subject, JSON.stringify(metadata)],
  );
}

export function writable(projectRow: ProjectRow): void {
  if (projectRow.status === 'archived')
    throw new DomainError('project_archived');
}
export function versioned(previous: Task, expectedVersion: number): void {
  if (previous.version !== expectedVersion)
    throw new DomainError('conflict_stale_version');
  if (previous.version === MAX_VERSION)
    throw new DomainError('service_unavailable');
}

export async function taskRow(
  client: PoolClient,
  actor: TaskCreator,
  id: string,
  projectId: string,
  write = false,
): Promise<Task> {
  const result = await client.query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM ${TASK_FROM}
    WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id=$3 ${write ? 'FOR UPDATE OF t' : ''}`,
    [actor.workspaceId, projectId, id],
  );
  if (!result.rows[0]) throw new DomainError('not_found');
  return task(result.rows[0]);
}

export async function checkAttachment(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  parentId: string,
  lifecycle: Task['lifecycle'],
  parentVersion?: number,
  taskId?: string,
): Promise<void> {
  const parent = await taskRow(client, actor, parentId, projectId);
  if (parent.active_claim !== null)
    throw new DomainError('conflict_existing_claim');
  if (parentVersion !== undefined) versioned(parent, parentVersion);
  await checkAncestors(client, actor, projectId, parentId, lifecycle, taskId);
}

/** The preliminary selector is never trusted as decisive state; containment is checked again under its project lock. */
export async function asTask<T>(
  pool: Pool,
  supplied: Actor,
  suppliedId: string,
  level: AccessLevel,
  action: AgentAction,
  operation: (
    client: PoolClient,
    actor: Actor,
    currentProject: ProjectRow,
    previous: Task,
    owner: boolean,
  ) => Promise<T>,
): Promise<T> {
  const actor = actorInput(supplied);
  const id = uuid(suppliedId);
  let projectId: string | undefined;
  try {
    const result = await transaction(pool, async (client) =>
      client.query<{ project_id: string }>(
        'SELECT project_id FROM public.tasks WHERE workspace_id=$1 AND id=$2',
        [actor.workspaceId, id],
      ),
    );
    projectId = result.rows[0]?.project_id;
  } catch {
    throw new DomainError('service_unavailable');
  }
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (!projectId) throw new DomainError('not_found');
    const selected = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      level,
      false,
      action,
    );
    const previous = await taskRow(
      client,
      current,
      id,
      projectId,
      level === 'write',
    );
    return operation(client, current, selected, previous, owner);
  });
}

async function validAssignee(
  client: PoolClient,
  actor: TaskCreator,
  projectId: string,
  assigneeId: string | null,
): Promise<void> {
  if (assigneeId === null) return;
  const target = await client.query<{ kind: string; status: string }>(
    'SELECT kind,status FROM public.principals WHERE workspace_id=$1 AND id=$2 FOR SHARE',
    [actor.workspaceId, assigneeId],
  );
  const person = target.rows[0];
  const member = await client.query<{ role: string }>(
    'SELECT role FROM public.memberships WHERE workspace_id=$1 AND principal_id=$2 FOR SHARE',
    [actor.workspaceId, assigneeId],
  );
  if (!person || person.status !== 'active' || !member.rows[0])
    throw new DomainError('validation_failed');
  if (person.kind === 'human' && member.rows[0].role === 'owner') return;
  if (member.rows[0].role !== 'member')
    throw new DomainError('validation_failed');
  const acl = await client.query<AccessRow>(
    `SELECT level,pull_enabled FROM public.project_access
    WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3 FOR SHARE`,
    [actor.workspaceId, projectId, assigneeId],
  );
  if (acl.rows[0]?.level !== 'write')
    throw new DomainError('validation_failed');
}

/** ACL permission is checked under the same project lock as execution eligibility. */
export async function agentPullEnabled(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<boolean> {
  const result = await client.query<{ pull_enabled: boolean }>(
    `SELECT pull_enabled FROM public.project_access
    WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3 AND level='write' FOR SHARE`,
    [actor.workspaceId, projectId, actor.principalId],
  );
  return result.rows[0]?.pull_enabled === true;
}

export async function createProjectIn(
  client: PoolClient,
  current: Actor,
  input: ProjectCreate,
): Promise<Project> {
  const inserted = await client.query<ProjectRow>(
    `INSERT INTO public.projects AS p
    (workspace_id,name,description,objective,working_rules,repo_url,repo_default_branch,repo_monorepo_dir,readiness_policy)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING ${COLUMNS}`,
    [
      current.workspaceId,
      input.name,
      input.description,
      input.objective,
      input.working_rules,
      input.repo_url ?? null,
      input.repo_default_branch ?? null,
      input.repo_monorepo_dir ?? null,
      JSON.stringify(
        input.readiness_policy ?? {
          mode: 'advisory',
          require_description: true,
          require_acceptance_criteria: false,
        },
      ),
    ],
  );
  const row = inserted.rows[0];
  if (!row) throw new DomainError('service_unavailable');
  await audit(client, current, 'project_created', row.id, {
    version: row.version,
  });
  return project({ ...row, current_role: 'owner' });
}

export async function createProject(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: ProjectCreate,
): Promise<WriteResult<Project>> {
  const actor = actorInput(supplied);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectCreateSchema, suppliedInput);
  await purgeExpired(pool);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    return idempotent(
      client,
      current,
      null,
      'project.create',
      key,
      input,
      201,
      projectSchema,
      async () => createProjectIn(client, current, input),
    );
  });
}

/**
 * The narrow identity a task insert attributes. The authenticated human path
 * supplies the live Actor; the bounded recurrence pass supplies the genuine
 * authorising human principal only, with no credential and no session.
 */
export interface TaskCreator {
  workspaceId: string;
  principalId: string;
}

/** The immutable schedule provenance a scheduled task records. */
export interface ScheduledTaskOrigin {
  seriesId: string;
  revision: number;
}

/**
 * A live authenticated command Actor is required for any path that reaches a
 * parent, a label or an assignment notification. The ordinary authenticated
 * task API still serves both human and agent credentials; the bounded
 * recurrence pass supplies no command Actor at all.
 */
function requireCommandActor(commandActor: Actor | null): Actor {
  if (commandActor === null) throw new DomainError('service_unavailable');
  return commandActor;
}

/**
 * The one readiness-event predicate. It matches the ordinary task-insert
 * condition exactly; callers that defer emission until a whole graph exists
 * use the same predicate on the final counts, so a parent or blocked node is
 * never advertised early.
 */
export function taskReadyForDelivery(
  project: Pick<ProjectRow, 'status'>,
  task: Pick<
    Task,
    | 'lifecycle'
    | 'child_count'
    | 'blocking_question_count'
    | 'blocking_prerequisite_count'
    | 'manual_blocker'
  >,
): boolean {
  return (
    project.status === 'active' &&
    task.lifecycle === 'open' &&
    task.child_count === 0 &&
    task.blocking_question_count === 0 &&
    task.blocking_prerequisite_count === 0 &&
    task.manual_blocker === null
  );
}

export async function enqueueTaskReadyIfEligible(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  project: Pick<ProjectRow, 'status'>,
  task: Pick<
    Task,
    | 'id'
    | 'number'
    | 'lifecycle'
    | 'child_count'
    | 'blocking_question_count'
    | 'blocking_prerequisite_count'
    | 'manual_blocker'
  >,
): Promise<void> {
  if (!taskReadyForDelivery(project, task)) return;
  await enqueueWebhookEvent(client, {
    workspaceId,
    projectId,
    eventType: 'task.ready',
    data: { task_id: task.id, number: task.number },
  });
}

/**
 * The shared task-insert body. `commandActor` is the live authenticated Actor
 * for the command and null for the bounded recurrence pass: a scheduled task
 * never carries a parent or a label, and the authoriser did not issue a live
 * request, so no assignment notification is written. `recurrence` is non-null
 * only for a scheduled materialisation and is disclosed in server-attributed
 * activity, not in the frozen task row.
 */
async function insertTaskIn(
  client: PoolClient,
  creator: TaskCreator,
  commandActor: Actor | null,
  selected: ProjectRow,
  input: TaskCreate,
  originIdeaId: string | null,
  recurrence: ScheduledTaskOrigin | null,
  deferReady = false,
): Promise<Task> {
  writable(selected);
  const parentId = input.parent_id ?? null;
  if (parentId !== null) {
    // Attaching a child changes the grouping shape a pending review decision
    // re-checks, so it is refused while the parent is pending.
    if (
      await pendingReviewExists(
        client,
        requireCommandActor(commandActor),
        parentId,
      )
    )
      throw new DomainError('review_required');
    await checkAttachment(
      client,
      requireCommandActor(commandActor),
      selected.id,
      parentId,
      'open',
      input.parent_version,
    );
  }
  await validAssignee(client, creator, input.project_id, input.assignee_id);
  const validLabelIds =
    input.label_ids.length > 0
      ? await validateProjectLabelIds(
          client,
          requireCommandActor(commandActor),
          input.project_id,
          input.label_ids,
        )
      : [];
  const counter = await client.query<{ number: number }>(
    `UPDATE public.projects SET next_task_number=next_task_number+1
WHERE workspace_id=$1 AND id=$2 AND next_task_number<$3 RETURNING next_task_number-1 AS number`,
    [creator.workspaceId, input.project_id, MAX_VERSION],
  );
  const number = counter.rows[0]?.number;
  if (number === undefined) throw new DomainError('service_unavailable');
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.tasks
(workspace_id,project_id,number,title,description,acceptance_criteria,assignee_id,pull_enabled,priority,position,due_date,created_by_id,parent_id,origin_idea_id)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14) RETURNING id`,
    [
      creator.workspaceId,
      input.project_id,
      number,
      input.title,
      input.description,
      input.acceptance_criteria,
      input.assignee_id,
      input.pull_enabled,
      input.priority,
      input.position ?? number,
      input.due_date,
      creator.principalId,
      parentId,
      originIdeaId,
    ],
  );
  const id = inserted.rows[0]?.id;
  if (!id) throw new DomainError('service_unavailable');
  if (validLabelIds.length > 0)
    await replaceTaskLabelsIn(
      client,
      requireCommandActor(commandActor),
      input.project_id,
      id,
      validLabelIds,
    );
  if (parentId !== null)
    await bumpRelatedTasks(
      client,
      requireCommandActor(commandActor),
      selected.id,
      [parentId],
    );
  if (recurrence === null) {
    await audit(client, requireCommandActor(commandActor), 'task_created', id, {
      project_id: input.project_id,
      number,
      ...(parentId === null ? {} : { parent_id: parentId }),
      ...(originIdeaId === null ? {} : { origin_idea_id: originIdeaId }),
      version: 1,
    });
  } else {
    await auditScheduled(client, creator.workspaceId, 'task_created', id, {
      project_id: input.project_id,
      number,
      version: 1,
      recurrence_series_id: recurrence.seriesId,
      recurrence_revision: recurrence.revision,
      authorizer_id: creator.principalId,
    });
  }
  const created = await taskRow(client, creator, id, input.project_id);
  if (recurrence === null)
    await writeTaskAssignmentNotification(
      client,
      requireCommandActor(commandActor),
      created,
    );
  await enqueueWebhookEvent(client, {
    workspaceId: creator.workspaceId,
    projectId: input.project_id,
    eventType: 'task.created',
    data: {
      task_id: created.id,
      number: created.number,
      lifecycle: created.lifecycle,
      origin_idea_id: created.origin_idea_id,
    },
  });
  if (!deferReady)
    await enqueueTaskReadyIfEligible(
      client,
      creator.workspaceId,
      input.project_id,
      selected,
      created,
    );
  return created;
}

/** Insert a task inside the caller's locked project transaction. */
export async function insertTask(
  client: PoolClient,
  current: Actor,
  selected: ProjectRow,
  input: TaskCreate,
  originIdeaId: string | null = null,
  deferReady = false,
): Promise<Task> {
  return insertTaskIn(
    client,
    { workspaceId: current.workspaceId, principalId: current.principalId },
    current,
    selected,
    input,
    originIdeaId,
    null,
    deferReady,
  );
}

/**
 * Insert a task materialised by the bounded recurrence pass. The caller has
 * already revalidated the series scope, active project, exact immutable
 * revision, active human authoriser and current write action under the project
 * lock. This boundary is deliberately not reachable from any authenticated
 * command or replay API, and it never presents the authoriser as a live actor.
 */
export async function insertScheduledTask(
  client: PoolClient,
  creator: TaskCreator,
  selected: ProjectRow,
  input: TaskCreate,
  origin: ScheduledTaskOrigin,
): Promise<Task> {
  // The pass loads the project and the series under the same project lock, so
  // the selected project, the task project and the authorising workspace must
  // agree before any shared side effect (task number, task row, activity,
  // webhook) can leak a cross-project write.
  if (
    selected.workspace_id !== creator.workspaceId ||
    selected.id !== input.project_id
  )
    throw new DomainError('service_unavailable');
  return insertTaskIn(client, creator, null, selected, input, null, origin);
}

export async function createTask(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: TaskCreate,
): Promise<WriteResult<Task>> {
  const actor = actorInput(supplied);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(taskCreateSchema, suppliedInput);
  input.project_id = uuid(input.project_id);
  if (input.assignee_id !== null) input.assignee_id = uuid(input.assignee_id);
  if (input.parent_id !== undefined) input.parent_id = uuid(input.parent_id);
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      return idempotent(
        client,
        current,
        input.project_id,
        'task.create',
        key,
        input,
        201,
        taskSchema,
        () => insertTask(client, current, selected, input),
      );
    },
  );
}

export async function getTask(
  pool: Pool,
  actor: Actor,
  id: string,
  level: AccessLevel = 'read',
): Promise<Task> {
  if (level !== 'read' && level !== 'write')
    throw new DomainError('validation_failed');
  return asTask(
    pool,
    actor,
    id,
    level,
    'read',
    async (_client, _actor, _project, previous) => previous,
  );
}

export async function updateTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedPatch: TaskPatch,
): Promise<Task> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const patch = parsed(taskPatchSchema, suppliedPatch);
  if (patch.assignee_id) patch.assignee_id = uuid(patch.assignee_id);
  return asTask(
    pool,
    actor,
    id,
    'write',
    'task.update',
    async (client, current, selected, previous) => {
      writable(selected);
      if (previous.trashed_at !== null) throw new DomainError('task_trashed');
      // A pending review freezes the decision surface: editing title,
      // description, acceptance criteria, assignee or pull state while a
      // submission is under review would silently re-author what is being
      // decided. Revision bumps from pause/resume, labels or links are not
      // edits and do not strand the pending request.
      await assertNoPendingReview(client, current, previous);
      versioned(previous, expectedVersion);
      const reassigned =
        patch.assignee_id !== undefined &&
        patch.assignee_id !== previous.assignee_id;
      const pullChanged =
        patch.pull_enabled !== undefined &&
        patch.pull_enabled !== previous.pull_enabled;
      if ('assignee_id' in patch || 'pull_enabled' in patch) {
        if ((reassigned || pullChanged) && previous.active_claim !== null)
          throw new DomainError('conflict_existing_claim');
        if (previous.lifecycle === 'done' || previous.lifecycle === 'cancelled')
          throw new DomainError('invalid_transition');
      }
      if (patch.assignee_id !== undefined)
        await validAssignee(client, current, selected.id, patch.assignee_id);
      const fields = PATCH_FIELDS.filter((field) => patch[field] !== undefined);
      const changedFields = fields
        .filter((field) => patch[field] !== previous[field])
        .sort();
      const values: unknown[] = [
        current.workspaceId,
        selected.id,
        previous.id,
        expectedVersion,
      ];
      const assignments = fields.map((field) => {
        values.push(patch[field]);
        return `${field}=$${values.length}`;
      });
      await currentProof(client, current);
      const updated = await client.query(
        `UPDATE public.tasks SET ${assignments.join(',')},
      version=version+1,updated_at=clock_timestamp() WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4 RETURNING id`,
        values,
      );
      if (updated.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      await audit(client, current, 'task_updated', previous.id, {
        project_id: selected.id,
        changed_fields: changedFields,
        previous_version: previous.version,
        version: previous.version + 1,
        ...(reassigned
          ? {
              previous_assignee_id: previous.assignee_id,
              assignee_id: patch.assignee_id,
            }
          : {}),
        ...(pullChanged
          ? {
              previous_pull_enabled: previous.pull_enabled,
              pull_enabled: patch.pull_enabled,
            }
          : {}),
      });
      const saved = await taskRow(client, current, previous.id, selected.id);
      if (reassigned)
        await writeTaskAssignmentNotification(client, current, saved);
      return saved;
    },
  );
}

async function trashState(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  restore: boolean,
): Promise<WriteResult<Task>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    id,
    'write',
    restore ? 'task.restore' : 'task.trash',
    async (client, current, selected, previous) =>
      idempotent(
        client,
        current,
        selected.id,
        restore ? 'task.restore' : 'task.trash',
        key,
        {
          task_id: previous.id,
          project_id: selected.id,
          expected_version: expectedVersion,
        },
        200,
        taskSchema,
        async () => {
          writable(selected);
          versioned(previous, expectedVersion);
          // Trashing a task with a live review would strand the immutable
          // submission. Restoring a trashed task is unaffected by its own
          // review, but both trash and restore change its parent's child
          // topology, so a pending parent refuses either direction.
          if (!restore) await assertNoPendingReview(client, current, previous);
          await assertNoPendingReviewForParent(client, current, previous);
          if (previous.active_claim !== null)
            throw new DomainError('conflict_existing_claim');
          if (
            (previous.trashed_at === null) === restore ||
            (!restore && previous.lifecycle === 'in_progress')
          )
            throw new DomainError('invalid_transition');
          if (restore && previous.parent_id !== null)
            await checkAttachment(
              client,
              current,
              selected.id,
              previous.parent_id,
              previous.lifecycle,
              undefined,
              previous.id,
            );
          if (!restore && previous.child_count > 0)
            throw new DomainError('conflict_hierarchy');
          await currentProof(client, current);
          const updated = await client.query(
            `UPDATE public.tasks SET trashed_at=${restore ? 'NULL' : 'clock_timestamp()'},
          trashed_by_id=${restore ? 'NULL' : '$5'},version=version+1,updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4 RETURNING id`,
            restore
              ? [current.workspaceId, selected.id, previous.id, expectedVersion]
              : [
                  current.workspaceId,
                  selected.id,
                  previous.id,
                  expectedVersion,
                  current.principalId,
                ],
          );
          if (updated.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          if (restore && unfinished(previous.lifecycle))
            await checkWaitCycle(client, current, selected.id, previous.id);
          await bumpRelatedTasks(client, current, selected.id, [
            previous.parent_id,
          ]);
          if (previous.lifecycle === 'done')
            await bumpDependentTasks(client, current, selected.id, previous.id);
          await audit(
            client,
            current,
            restore ? 'task_restored' : 'task_trashed',
            previous.id,
            {
              project_id: selected.id,
              previous_version: previous.version,
              version: previous.version + 1,
            },
          );
          return taskRow(client, current, previous.id, selected.id);
        },
      ),
  );
}
export const trashTask = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => trashState(pool, actor, id, version, key, false);
export const restoreTask = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => trashState(pool, actor, id, version, key, true);

interface Cursor {
  f: string;
  p: number;
  m: number;
  c: string;
  i: string;
}
function cursorValue(
  value: string | undefined,
  fingerprint: string,
): Cursor | null {
  if (value === undefined) return null;
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) throw new Error();
    const data: unknown = JSON.parse(bytes.toString('utf8'));
    if (
      !record(data) ||
      Object.keys(data).sort().join(',') !== 'c,f,i,m,p' ||
      data.f !== fingerprint ||
      typeof data.p !== 'number' ||
      !Number.isInteger(data.p) ||
      data.p < 0 ||
      data.p > 3 ||
      typeof data.m !== 'number' ||
      !Number.isInteger(data.m) ||
      data.m < 0 ||
      data.m > MAX_VERSION ||
      typeof data.c !== 'string' ||
      data.c.startsWith('0000-') ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(data.c) ||
      !Number.isFinite(Date.parse(data.c)) ||
      new Date(data.c).toISOString() !==
        data.c.replace(/\.(\d{3})\d{3}Z$/, '.$1Z')
    )
      throw new Error();
    const id = uuid(data.i);
    return { f: fingerprint, p: data.p, m: data.m, c: data.c, i: id };
  } catch {
    throw new DomainError('validation_failed');
  }
}

function optionsInput(
  input: TaskListQuery | ReadyTaskQuery,
  ready: boolean,
): TaskListQuery | ReadyTaskQuery {
  if (
    !record(input) ||
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 100
  )
    throw new DomainError('validation_failed');
  if (!ready && typeof (input as TaskListQuery).trashed !== 'boolean')
    throw new DomainError('validation_failed');
  const raw = {
    ...input,
    limit: String(input.limit),
    ...(!ready ? { trashed: String((input as TaskListQuery).trashed) } : {}),
  };
  return ready
    ? parsed(readyTaskQuerySchema, raw)
    : parsed(taskListQuerySchema, raw);
}

export async function taskListIn(
  client: PoolClient,
  actor: Actor,
  owner: boolean,
  projectId: string,
  options: TaskListQuery | ReadyTaskQuery,
  ready: boolean,
  lifecycleFilter?: readonly Task['lifecycle'][] | null,
) {
  const list = options as TaskListQuery;
  const manual = !ready && list.sort === 'manual';
  const ordering = `${manual ? '' : PRIORITY + ','}t.position,t.created_at,t.id`;
  const after = `${manual ? '' : '$6,'}$7::integer,$8::timestamptz,$9::uuid`;
  const parentId =
    ready || list.parent_id === undefined
      ? undefined
      : list.parent_id === 'root'
        ? 'root'
        : uuid(list.parent_id);
  const selectorLifecycle =
    lifecycleFilter !== undefined
      ? lifecycleFilter
      : ready
        ? null
        : (list.lifecycle ?? null);
  const sqlLifecycleFilter =
    selectorLifecycle === null
      ? null
      : Array.isArray(selectorLifecycle)
        ? selectorLifecycle
        : [selectorLifecycle];
  const labelId =
    !ready && list.label_id !== undefined ? uuid(list.label_id) : null;
  const milestoneId =
    !ready && list.milestone_id !== undefined ? uuid(list.milestone_id) : null;
  // Only the optional planning selector adds the scoped association fragment and
  // its bound parameter, so every default (including Ready/startup) keeps the
  // exact prior query shape and parameter list.
  const milestoneFilter =
    milestoneId === null
      ? ''
      : 'AND EXISTS (SELECT 1 FROM public.task_milestone_links tml WHERE tml.workspace_id=t.workspace_id AND tml.project_id=t.project_id AND tml.task_id=t.id AND tml.milestone_id=$20::uuid)';
  const triage = !ready ? (list.triage ?? null) : null;
  const selector = {
    workspace_id: actor.workspaceId,
    principal_id: actor.principalId,
    project_id: projectId,
    lifecycle: selectorLifecycle,
    assignee_id: ready
      ? null
      : list.assignee_id === undefined
        ? null
        : list.assignee_id === 'unassigned'
          ? 'unassigned'
          : uuid(list.assignee_id),
    trashed: ready ? false : list.trashed,
    ready: ready ? 'eligible_flat_leaf' : false,
    ...(parentId === undefined ? {} : { parent_id: parentId }),
    ...(labelId === null ? {} : { label_id: labelId }),
    ...(milestoneId === null ? {} : { milestone_id: milestoneId }),
    ...(triage === null ? {} : { triage }),
    ...(manual ? { sort: 'manual' } : {}),
  };
  const fingerprint = hash(JSON.stringify(canonical(selector)));
  const cursor = cursorValue(options.cursor, fingerprint);
  const selected = await authorizedProject(
    client,
    actor,
    owner,
    projectId,
    ready ? 'write' : 'read',
    false,
    'read',
  );
  if (ready && selected.status !== 'active')
    return { tasks: [], returned: 0, next_cursor: null };
  const human = actor.proof.kind === 'session';
  const pull =
    ready && !human ? await agentPullEnabled(client, actor, projectId) : false;
  const result = await client.query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM ${TASK_FROM}
    WHERE t.workspace_id=$1 AND t.project_id=$2 AND (t.trashed_at IS NOT NULL)=$3
    AND ($4::text[] IS NULL OR t.lifecycle = ANY($4::text[]))
    AND ($5::text IS NULL OR ($5='unassigned' AND t.assignee_id IS NULL) OR t.assignee_id::text=$5)
    AND ($15::text IS NULL OR ($15='root' AND t.parent_id IS NULL) OR t.parent_id=NULLIF($15,'root')::uuid)
    AND ($17::uuid IS NULL OR EXISTS (SELECT 1 FROM public.task_labels tl WHERE tl.workspace_id=t.workspace_id AND tl.project_id=t.project_id AND tl.task_id=t.id AND tl.label_id=$17::uuid))
    ${milestoneFilter}
    AND ($18::text IS NULL OR ($18='ready_for_handoff' AND t.lifecycle='open' AND t.trashed_at IS NULL AND c.generation IS NULL AND children.child_count=0 AND mb.id IS NULL AND deps.blocking_prerequisite_count=0 AND NOT EXISTS (SELECT 1 FROM public.questions AS b WHERE b.workspace_id=t.workspace_id AND b.project_id=t.project_id AND b.task_id=t.id AND b.blocking AND b.state='open')) OR ($18='waiting_clarification' AND t.trashed_at IS NULL AND t.lifecycle IN ('open','in_progress') AND EXISTS (SELECT 1 FROM public.questions AS q WHERE q.workspace_id=t.workspace_id AND q.project_id=t.project_id AND q.task_id=t.id AND q.state='open')) OR ($18='blocked' AND t.trashed_at IS NULL AND t.lifecycle IN ('open','in_progress') AND (mb.id IS NOT NULL OR deps.blocking_prerequisite_count>0 OR EXISTS (SELECT 1 FROM public.questions AS b WHERE b.workspace_id=t.workspace_id AND b.project_id=t.project_id AND b.task_id=t.id AND b.blocking AND b.state='open'))))
    AND (NOT $11::boolean OR (t.version<$16::integer AND c.generation IS NULL AND children.child_count=0
    AND mb.id IS NULL AND deps.blocking_prerequisite_count=0 AND NOT EXISTS (
      SELECT 1 FROM public.questions AS b WHERE b.workspace_id=t.workspace_id
        AND b.project_id=t.project_id AND b.task_id=t.id AND b.blocking AND b.state='open'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.task_review_pending AS rp
      WHERE rp.workspace_id=t.workspace_id AND rp.project_id=t.project_id AND rp.task_id=t.id
    ) AND (
      (t.assignee_id=$12::uuid AND t.lifecycle IN ('open','in_progress'))
      OR (t.assignee_id IS NULL AND t.lifecycle='open' AND ($14::boolean OR ($13::boolean AND t.pull_enabled)))
    ) AND (
      p.readiness_policy->>'mode' IS DISTINCT FROM 'strict'
      OR (
        (p.readiness_policy->>'require_description' IS DISTINCT FROM 'true'
          OR (t.description COLLATE "C") !~ $19)
        AND (p.readiness_policy->>'require_acceptance_criteria' IS DISTINCT FROM 'true'
          OR (t.acceptance_criteria COLLATE "C") !~ $19)
      )
    )))
    AND ($6::integer IS NULL OR (${ordering})>(${after}))
    ORDER BY ${ordering} LIMIT $10`,
    [
      actor.workspaceId,
      projectId,
      selector.trashed,
      sqlLifecycleFilter,
      selector.assignee_id,
      cursor?.p ?? null,
      cursor?.m ?? null,
      cursor?.c ?? null,
      cursor?.i ?? null,
      options.limit + 1,
      ready,
      actor.principalId,
      pull,
      human,
      parentId ?? null,
      MAX_VERSION,
      labelId,
      triage,
      ECMASCRIPT_WHITESPACE_PATTERN,
      ...(milestoneId === null ? [] : [milestoneId]),
    ],
  );
  const rows = result.rows.slice(0, options.limit);
  const last = rows.at(-1);
  const next =
    result.rows.length > options.limit && last
      ? Buffer.from(
          JSON.stringify({
            f: fingerprint,
            p: ['urgent', 'high', 'normal', 'low'].indexOf(last.priority),
            m: last.position,
            c: last.cursor_created_at,
            i: last.id,
          }),
        ).toString('base64url')
      : null;
  return {
    tasks: rows.map((row) => {
      const value = task(row);
      if (!ready) return value;
      return { ...value, selection_reason: selectionReason(actor, value) };
    }),
    returned: rows.length,
    next_cursor: next,
  };
}

async function taskList(
  pool: Pool,
  actor: Actor,
  supplied: TaskListQuery | ReadyTaskQuery,
  ready: boolean,
) {
  actor = actorInput(actor);
  const options = optionsInput(supplied, ready);
  const projectId = uuid(options.project_id);
  return asActor(pool, actor, projectId, (client, current, owner) =>
    taskListIn(client, current, owner, projectId, options, ready),
  );
}

export const listTasks = (pool: Pool, actor: Actor, options: TaskListQuery) =>
  taskList(pool, actor, options, false);
export async function listReadyTasks(
  pool: Pool,
  actor: Actor,
  options: ReadyTaskQuery,
) {
  return readyTaskResponseSchema.parse({
    ...(await taskList(pool, actor, options, true)),
    scope: 'eligible_flat_leaf',
  });
}
