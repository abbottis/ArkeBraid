import type { Database } from '@arkebraid/db';
import {
  isAgentPreset,
  presetAllows,
  projectSchema,
  type AgentAction,
  type AgentPreset,
  type EffectiveProjectRole,
  type ProjectReadinessPolicy,
  type ProjectRole,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
export type { ProjectPatch } from '@arkebraid/contracts';
export type { EffectiveProjectRole, ProjectRole } from '@arkebraid/contracts';

export type Pool = Database['pool'];
export type AccessLevel = 'read' | 'write' | 'maintain';
export type Actor = {
  principalId: string;
  workspaceId: string;
  proof:
    | {
        kind: 'session';
        credentialVersion: number;
        sessionHash: string;
        generation: string;
      }
    | { kind: 'api_token'; tokenId: string; tokenHash: string };
};

export interface Project {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  objective: string;
  working_rules: string;
  repo_url: string | null;
  repo_default_branch: string | null;
  repo_monorepo_dir: string | null;
  status: 'active' | 'paused' | 'archived';
  readiness_policy: ProjectReadinessPolicy;
  current_role?: EffectiveProjectRole | undefined;
  version: number;
  created_at: string;
  updated_at: string;
}

export type DomainErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict_stale_version'
  | 'project_archived'
  | 'validation_failed'
  | 'service_unavailable'
  | 'idempotency_conflict'
  | 'task_trashed'
  | 'idea_trashed'
  | 'conflict_idea_converted'
  | 'invalid_transition'
  | 'project_paused'
  | 'conflict_existing_claim'
  | 'conflict_foreign_claim'
  | 'claim_required'
  | 'blocked_question'
  | 'blocked_prerequisite'
  | 'blocked_manual'
  | 'conflict_dependency_cycle'
  | 'conflict_dependency_exists'
  | 'conflict_cross_project_dependency'
  | 'conflict_label_exists'
  | 'conflict_link_exists'
  | 'task_grouping'
  | 'conflict_open_children'
  | 'conflict_hierarchy'
  | 'claim_invalid_generation'
  | 'not_ready_for_handoff'
  | 'notification_binding_unavailable'
  | 'webhook_not_configured'
  | 'review_required'
  | 'review_not_pending'
  | 'review_not_required'
  | 'review_stale_criterion';

const MESSAGES: Record<DomainErrorCode, string> = {
  blocked_question: 'The task is waiting for an answer.',
  blocked_prerequisite: 'The task has unfinished prerequisites.',
  blocked_manual: 'The task has an active manual blocker.',
  conflict_dependency_cycle:
    'The change would create a dependency or completion cycle.',
  conflict_dependency_exists: 'The prerequisite is already linked to the task.',
  conflict_cross_project_dependency:
    'Task dependencies must stay within the same project.',
  conflict_label_exists:
    'A label with this name already exists in the project.',
  conflict_link_exists: 'This GitHub link is already attached to the task.',
  task_grouping: 'A grouping task cannot be claimed or executed.',
  conflict_open_children: 'Close or move the unfinished child tasks first.',
  conflict_hierarchy: 'The task hierarchy does not permit this operation.',
  project_paused: 'The project is paused.',
  conflict_existing_claim: 'An active execution prevents this operation.',
  conflict_foreign_claim: 'The task belongs to another participant.',
  claim_required: 'An execution claim is required.',
  claim_invalid_generation: 'The execution is no longer current.',
  not_ready_for_handoff:
    'The task does not meet the project readiness requirements.',
  idempotency_conflict:
    'The idempotency key was already used for different input.',
  task_trashed: 'The task is in trash.',
  idea_trashed: 'The idea is in trash.',
  conflict_idea_converted: 'The idea has already been converted to a task.',
  invalid_transition: 'The operation is not available in the current state.',
  unauthenticated: 'Authentication required.',
  forbidden: 'Operation not permitted.',
  not_found: 'Resource not found.',
  conflict_stale_version: 'The record has changed.',
  project_archived: 'The project is archived.',
  validation_failed: 'Invalid request.',
  service_unavailable: 'The operation is temporarily unavailable.',
  notification_binding_unavailable:
    'The verified delivery destination is no longer available.',
  webhook_not_configured: 'Webhook signing is not configured on this server.',
  review_required:
    'This task requires a human review before it can be completed.',
  review_not_pending: 'There is no pending review for this task.',
  review_not_required: 'This task is not in review mode.',
  review_stale_criterion:
    'The acceptance criteria changed since this review was submitted.',
};

export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode) {
    super(MESSAGES[code]);
    this.name = 'DomainError';
  }
}

export interface ProjectRow extends Omit<Project, 'created_at' | 'updated_at'> {
  created_at: Date | string;
  updated_at: Date | string;
  current_role?: EffectiveProjectRole | undefined;
}
export interface AccessRow {
  level: 'read' | 'write';
  role?: ProjectRole;
  pull_enabled: boolean;
  /** `null` is the legacy grant; a preset restricts an agent credential. */
  preset: AgentPreset | null;
}

/** The audit representation of one project grant. */
export interface GrantAuditState {
  readonly level: 'read' | 'write';
  readonly pull_enabled: boolean;
  readonly preset?: AgentPreset;
}

/**
 * Shape one stored project grant for the audit payload. Legacy grants (no
 * preset) keep the historical exact `{level, pull_enabled}` shape; only an
 * opted-in grant carries a validated non-null `preset`. The derived `role` is
 * never audited, and an unknown persisted preset fails closed.
 */
export function grantAuditState(
  row: {
    readonly level: string;
    readonly pull_enabled: boolean;
    readonly preset: string | null;
  } | null,
): GrantAuditState | null {
  if (row === null) return null;
  if (row.level !== 'read' && row.level !== 'write')
    throw new DomainError('service_unavailable');
  if (row.preset === null)
    return { level: row.level, pull_enabled: row.pull_enabled };
  if (!isAgentPreset(row.preset)) throw new DomainError('service_unavailable');
  return {
    level: row.level,
    pull_enabled: row.pull_enabled,
    preset: row.preset,
  };
}
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
export const MAX_VERSION = 2_147_483_647;
export const PATCH_FIELDS = [
  'name',
  'description',
  'objective',
  'working_rules',
  'repo_url',
  'repo_default_branch',
  'repo_monorepo_dir',
  'readiness_policy',
] as const;
export const COLUMNS =
  'p.id, p.workspace_id, p.name, p.description, p.objective, p.working_rules, p.repo_url, p.repo_default_branch, p.repo_monorepo_dir, p.status, p.readiness_policy, p.version, p.created_at, p.updated_at';

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

export function uuid(
  value: unknown,
  code: DomainErrorCode = 'validation_failed',
): string {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new DomainError(code);
  return value.toLowerCase();
}

export function positiveVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_VERSION
  );
}

export function actorInput(value: Actor): Actor {
  if (
    !record(value) ||
    !exactKeys(value, ['principalId', 'workspaceId', 'proof']) ||
    !record(value.proof)
  ) {
    throw new DomainError('unauthenticated');
  }
  const principalId = uuid(value.principalId, 'unauthenticated');
  const workspaceId = uuid(value.workspaceId, 'unauthenticated');
  const proof = value.proof;
  if (
    proof.kind === 'api_token' &&
    exactKeys(proof, ['kind', 'tokenId', 'tokenHash']) &&
    typeof proof.tokenHash === 'string' &&
    HASH.test(proof.tokenHash)
  ) {
    return {
      principalId,
      workspaceId,
      proof: {
        kind: 'api_token',
        tokenId: uuid(proof.tokenId, 'unauthenticated'),
        tokenHash: proof.tokenHash,
      },
    };
  }
  if (
    proof.kind === 'session' &&
    exactKeys(proof, [
      'kind',
      'credentialVersion',
      'sessionHash',
      'generation',
    ]) &&
    positiveVersion(proof.credentialVersion) &&
    typeof proof.sessionHash === 'string' &&
    HASH.test(proof.sessionHash) &&
    typeof proof.generation === 'string' &&
    proof.generation.length > 0 &&
    proof.generation.length <= 512
  ) {
    return {
      principalId,
      workspaceId,
      proof: {
        kind: 'session',
        credentialVersion: proof.credentialVersion,
        sessionHash: proof.sessionHash,
        generation: proof.generation,
      },
    };
  }
  throw new DomainError('unauthenticated');
}

export function project(row: ProjectRow): Project {
  // The nullable column predates public reads and may contain a private URL.
  const repoUrl = projectSchema.shape.repo_url.safeParse(row.repo_url);
  const { current_role: currentRole, ...rest } = row;
  return {
    ...rest,
    // Keep absent roles out of the projected object so JSON and strict
    // equality comparisons never see an explicit `undefined` key.
    ...(currentRole === undefined ? {} : { current_role: currentRole }),
    repo_url: repoUrl.success ? repoUrl.data : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** Every project mutation uses this same canonical advisory-lock namespace. */
export function projectLockKey(id: string): string {
  return `arkebraid:project:${uuid(id)}`;
}

export async function lockProject(
  client: PoolClient,
  id: string,
): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    projectLockKey(id),
  ]);
}

/** Acquire every project lock in ascending UUID order so concurrent writes cannot deadlock. */
export async function lockProjects(
  client: PoolClient,
  ids: readonly string[],
): Promise<void> {
  const unique = [...new Set(ids.map((id) => uuid(id)))].sort();
  for (const id of unique) await lockProject(client, id);
}

export async function transaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
  options: { isolation?: 'repeatable read' } = {},
): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new DomainError('service_unavailable');
  }
  let discard = false;
  // The pool handles idle-client errors. A checked-out connection owns its
  // socket errors until release, even when the active query already rejected.
  const connectionFailed = () => {
    discard = true;
  };
  client.on('error', connectionFailed);
  try {
    await client.query(
      `BEGIN${options.isolation === 'repeatable read' ? ' ISOLATION LEVEL REPEATABLE READ' : ''}`,
    );
    await client.query("SET LOCAL lock_timeout = '5000ms'");
    await client.query("SET LOCAL statement_timeout = '15000ms'");
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    if (error instanceof DomainError) throw error;
    throw new DomainError('service_unavailable');
  } finally {
    client.off('error', connectionFailed);
    client.release(
      discard ? new Error('Domain transaction cleanup failed') : undefined,
    );
  }
}

/**
 * One stable repeatable-read snapshot for bounded startup context. The
 * transaction performs no writes; concurrent commits after the as-of time are
 * not visible, while detail reads and mutations revalidate current state.
 */
export function readTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return transaction(pool, operation, { isolation: 'repeatable read' });
}

/** Lock in credential -> principal -> membership -> session order, matching rotation. */
export async function fenceActor(
  client: PoolClient,
  actor: Actor,
): Promise<boolean> {
  const proof = actor.proof;
  const credential =
    proof.kind === 'api_token'
      ? await client.query(
          `SELECT id FROM public.auth_accounts WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL FOR SHARE`,
          [
            proof.tokenId,
            actor.workspaceId,
            actor.principalId,
            proof.tokenHash,
          ],
        )
      : await client.query(
          `SELECT id FROM public.auth_accounts WHERE workspace_id = $1 AND principal_id = $2 AND kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE`,
          [actor.workspaceId, actor.principalId, proof.credentialVersion],
        );
  if (credential.rowCount !== 1) throw new DomainError('unauthenticated');

  const expectedKind = proof.kind === 'api_token' ? 'agent' : 'human';
  const principal = await client.query<{ kind: string; status: string }>(
    'SELECT kind, status FROM public.principals WHERE workspace_id = $1 AND id = $2 FOR SHARE',
    [actor.workspaceId, actor.principalId],
  );
  if (
    principal.rows[0]?.kind !== expectedKind ||
    principal.rows[0]?.status !== 'active'
  )
    throw new DomainError('unauthenticated');
  const membership = await client.query<{ role: string }>(
    'SELECT role FROM public.memberships WHERE workspace_id = $1 AND principal_id = $2 FOR SHARE',
    [actor.workspaceId, actor.principalId],
  );
  const memberRole = membership.rows[0]?.role;
  if (proof.kind === 'api_token' && memberRole !== 'member')
    throw new DomainError('unauthenticated');
  if (
    proof.kind === 'session' &&
    memberRole !== 'owner' &&
    memberRole !== 'member'
  )
    throw new DomainError('unauthenticated');

  if (proof.kind === 'session') {
    const session = await client.query(
      `SELECT session_hash FROM public.sessions
      WHERE session_hash = $1 AND workspace_id = $2 AND principal_id = $3 AND credential_version = $4
        AND data #>> '{__fastifySessionMetadata,generation}' = $5 AND revoked_at IS NULL FOR SHARE`,
      [
        proof.sessionHash,
        actor.workspaceId,
        actor.principalId,
        proof.credentialVersion,
        proof.generation,
      ],
    );
    if (session.rowCount !== 1) throw new DomainError('unauthenticated');
  }
  await currentProof(client, actor);
  return proof.kind === 'session' && memberRole === 'owner';
}

/** Wall-clock checks occur after lock waits, and again immediately before commit. */
export async function currentProof(
  client: PoolClient,
  actor: Actor,
): Promise<void> {
  const proof = actor.proof;
  const result =
    proof.kind === 'api_token'
      ? await client.query(
          `SELECT id FROM public.auth_accounts
        WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4
          AND revoked_at IS NULL AND expires_at > clock_timestamp()`,
          [
            proof.tokenId,
            actor.workspaceId,
            actor.principalId,
            proof.tokenHash,
          ],
        )
      : await client.query(
          `SELECT a.id FROM public.auth_accounts AS a
        JOIN public.sessions AS s ON s.workspace_id = a.workspace_id AND s.principal_id = a.principal_id AND s.credential_version = a.version
        WHERE a.workspace_id = $1 AND a.principal_id = $2 AND a.kind = 'password' AND a.version = $3 AND a.revoked_at IS NULL
          AND s.session_hash = $4 AND s.data #>> '{__fastifySessionMetadata,generation}' = $5
          AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()`,
          [
            actor.workspaceId,
            actor.principalId,
            proof.credentialVersion,
            proof.sessionHash,
            proof.generation,
          ],
        );
  if (result.rowCount !== 1) throw new DomainError('unauthenticated');
}

export async function asActor<T>(
  pool: Pool,
  suppliedActor: Actor,
  projectId: string | undefined,
  operation: (client: PoolClient, actor: Actor, owner: boolean) => Promise<T>,
): Promise<T> {
  const actor = actorInput(suppliedActor);
  return transaction(pool, async (client) => {
    if (projectId !== undefined) await lockProject(client, projectId);
    const owner = await fenceActor(client, actor);
    const result = await operation(client, actor, owner);
    await currentProof(client, actor);
    return result;
  });
}

export async function authorizedProject(
  client: PoolClient,
  actor: Actor,
  owner: boolean,
  id: string,
  level: AccessLevel,
  forUpdate = false,
  action?: AgentAction,
): Promise<ProjectRow> {
  const found = await client.query<ProjectRow>(
    `SELECT ${COLUMNS} FROM public.projects AS p
    WHERE p.workspace_id = $1 AND p.id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [actor.workspaceId, id],
  );
  const row = found.rows[0];
  if (row === undefined) throw new DomainError('not_found');
  if (owner) {
    row.current_role = 'owner';
    return row;
  }
  const acl = await client.query<AccessRow>(
    `SELECT level, role, pull_enabled, preset FROM public.project_access
    WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3 FOR SHARE`,
    [actor.workspaceId, id, actor.principalId],
  );
  const access = acl.rows[0];
  if (access === undefined) throw new DomainError('not_found');
  const role: ProjectRole =
    access.role ?? (access.level === 'write' ? 'contributor' : 'viewer');
  if (level === 'write' && access.level !== 'write')
    throw new DomainError('forbidden');
  if (level === 'maintain') {
    if (
      actor.proof.kind === 'session'
        ? role !== 'maintainer'
        : access.level !== 'write'
    )
      throw new DomainError('forbidden');
  }
  // Agent credentials are additionally gated by the locked capability grant.
  // The check runs under the same project lock and FOR SHARE row as the level
  // and role checks, so a concurrent grant change cannot race it. An
  // unclassified action fails closed; a NULL preset is the legacy grant. A
  // read-level call is never gated: a read grant cannot perform shared writes
  // at all, and the read-level entry points expose either shared reads or
  // caller-scoped personal data, never shared writes.
  if (level !== 'read' && actor.proof.kind === 'api_token') {
    if (access.preset !== null && !isAgentPreset(access.preset))
      throw new DomainError('forbidden');
    if (action === undefined || !presetAllows(access.preset, action))
      throw new DomainError('forbidden');
  }
  row.current_role = role;
  return row;
}
