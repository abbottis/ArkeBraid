import type { Pool, PoolClient } from 'pg';
import { INITIAL_OWNER_ID, INITIAL_WORKSPACE_ID } from './bootstrap.js';
type QueryExecutor = Pick<Pool, 'query'>;

export interface AuthIdentity {
  readonly principalId: string;
  readonly workspaceId: string;
  readonly kind: 'human' | 'agent';
  readonly displayName: string;
  readonly credentialVersion: number;
  readonly workspaceRole: 'owner' | 'member';
  readonly tokenId?: string;
}

export interface OwnerAccount extends AuthIdentity {
  readonly credentialId: string;
  readonly passwordHash: string;
}

export interface GetOwnerIdentityInput {
  readonly principalId: string;
  readonly workspaceId: string;
  readonly credentialVersion: number;
}

export interface ProvisionOwnerAccountInput {
  readonly login: string;
  readonly passwordHash: string;
}

export interface ProvisionOwnerAccountResult {
  readonly credentialId: string;
  readonly version: number;
}

export interface CreateAgentAccountInput {
  readonly name: string;
  readonly label: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export interface CreateAgentAccountResult {
  readonly principalId: string;
  readonly tokenId: string;
  readonly expiresAt: Date;
}

export interface IssueAgentTokenInput {
  readonly principalId: string;
  readonly label: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export interface IssueAgentTokenResult extends CreateAgentAccountResult {
  readonly createdAt: Date;
}

export interface AuthAdminScope {
  readonly workspaceId: string;
  readonly ownerPrincipalId: string;
}

export const INITIAL_AUTH_ADMIN_SCOPE: AuthAdminScope = {
  workspaceId: INITIAL_WORKSPACE_ID,
  ownerPrincipalId: INITIAL_OWNER_ID,
};

export interface AgentSummary {
  readonly id: string;
  readonly name: string;
  readonly status: 'active' | 'disabled';
  readonly createdAt: Date;
}

export interface AgentTokenMetadata {
  readonly id: string;
  readonly agentId: string;
  readonly label: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface AgentGrantMetadata {
  readonly projectId: string;
  readonly projectName: string;
  readonly level: 'read' | 'write';
  readonly pullEnabled: boolean;
}

export interface AgentDetail {
  readonly agent: AgentSummary;
  readonly tokens: AgentTokenMetadata[];
  readonly grants: AgentGrantMetadata[];
}

export interface WriteAuthAuditInput {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly event: string;
  readonly subjectId?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

const AUTH_ADMIN_LOCK_KEY_1 = 0x414b;
const AUTH_ADMIN_LOCK_KEY_2 = 0x4157;
const AUTH_LOCK_TIMEOUT_MS = 5_000;
const AUTH_STATEMENT_TIMEOUT_MS = 30_000;
const MAX_LOGIN_LENGTH = 128;
const LOGIN_PATTERN = /^[a-z0-9._@+-]+$/;
const MAX_NAME_LENGTH = 200;
const MAX_LABEL_LENGTH = 200;
const MAX_EVENT_LENGTH = 200;
const MAX_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARGON2_ID_PATTERN =
  /^\$argon2id\$v=19\$m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;

interface OwnerAccountRow {
  credential_id: string;
  workspace_id: string;
  principal_id: string;
  display_name: string;
  secret_hash: string;
  version: string;
  workspace_role: string;
}

interface IdentityRow {
  workspace_id: string;
  principal_id: string;
  display_name: string;
  version: string;
}

interface HumanIdentityRow extends IdentityRow {
  workspace_role: string;
}

interface AgentIdentityRow extends IdentityRow {
  token_id: string;
}

interface OwnerExistenceRow {
  kind: string;
  status: string;
  role: string;
}

interface UpsertRow {
  id: string;
  version: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function requireUuid(value: string | undefined, field: string): string {
  if (value === undefined || !UUID_PATTERN.test(value)) {
    throw new AuthError(`${field} must be a valid UUID`);
  }
  return value;
}

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

function validateLogin(login: string): string {
  const normalized = normalizeLogin(login);
  if (normalized.length < 3 || normalized.length > MAX_LOGIN_LENGTH) {
    throw new AuthError('login must be 3 to 128 characters');
  }
  if (!LOGIN_PATTERN.test(normalized)) {
    throw new AuthError('login contains unsupported characters');
  }
  return normalized;
}

function validatePasswordHash(passwordHash: string): void {
  if (!ARGON2_ID_PATTERN.test(passwordHash)) {
    throw new AuthError('passwordHash must be an Argon2id hash');
  }
}

function validateName(name: string): void {
  if (name.trim().length === 0) {
    throw new AuthError('name must not be empty');
  }
  if (Array.from(name).length > MAX_NAME_LENGTH) {
    throw new AuthError('name is too long');
  }
}

function validateLabel(label: string): void {
  if (Array.from(label).length > MAX_LABEL_LENGTH) {
    throw new AuthError('label is too long');
  }
}

function validateTokenHash(tokenHash: string): void {
  if (!TOKEN_HASH_PATTERN.test(tokenHash)) {
    throw new AuthError(
      'tokenHash must be a 64-character lowercase hex SHA-256 digest',
    );
  }
}

function validateExpiresAt(expiresAt: Date): Date {
  if (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime())) {
    throw new AuthError('expiresAt must be a valid date');
  }
  const ttl = expiresAt.getTime() - Date.now();
  if (ttl <= 0) {
    throw new AuthError('expiresAt must be in the future');
  }
  if (ttl > MAX_TOKEN_TTL_MS) {
    throw new AuthError('expiresAt must be within 90 days');
  }
  return expiresAt;
}

async function withAuthAdminTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${AUTH_LOCK_TIMEOUT_MS}ms'`);
    await client.query(
      `SET LOCAL statement_timeout = '${AUTH_STATEMENT_TIMEOUT_MS}ms'`,
    );
    await lockAuthAdmin(client);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // A failed rollback leaves the transaction state uncertain; destroy the
      // client instead of returning it to the pool.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(
      discardClient
        ? new Error('failed to roll back auth transaction')
        : undefined,
    );
  }
}

async function assertOwner(
  client: PoolClient,
  scope: AuthAdminScope,
): Promise<void> {
  const result = await client.query<OwnerExistenceRow>(
    `SELECT p.kind, p.status, m.role
       FROM public.principals AS p
       JOIN public.memberships AS m
         ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1 AND p.id = $2
      FOR SHARE OF p, m`,
    [scope.workspaceId, scope.ownerPrincipalId],
  );
  const row = result.rows[0];
  if (
    row === undefined ||
    row.kind !== 'human' ||
    row.status !== 'active' ||
    row.role !== 'owner'
  ) {
    throw new AuthError('owner is not available');
  }
}

/** Serialize owner-scoped agent administration with the trusted local path. */
export async function lockAuthAdmin(client: PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
    AUTH_ADMIN_LOCK_KEY_1,
    AUTH_ADMIN_LOCK_KEY_2,
  ]);
}

export async function getOwnerAccount(
  pool: Pool,
  login: string,
): Promise<OwnerAccount | null> {
  const normalized = normalizeLogin(login);
  if (normalized.length === 0) {
    return null;
  }

  const result = await pool.query<OwnerAccountRow>(
    `SELECT a.id AS credential_id,
            a.workspace_id,
            a.principal_id,
            p.display_name,
            a.secret_hash,
            a.version
       FROM public.auth_accounts AS a
       JOIN public.principals AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m
         ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
      WHERE a.kind = 'password'
        AND a.revoked_at IS NULL
        AND lower(a.login) = $1
        AND p.kind = 'human'
        AND p.status = 'active'
        AND m.role = 'owner'
      LIMIT 1`,
    [normalized],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    credentialId: row.credential_id,
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    kind: 'human',
    displayName: row.display_name,
    credentialVersion: Number(row.version),
    passwordHash: row.secret_hash,
    workspaceRole: 'owner',
  };
}

export async function getHumanAccount(
  pool: Pool,
  login: string,
): Promise<OwnerAccount | null> {
  const normalized = normalizeLogin(login);
  if (normalized.length === 0) {
    return null;
  }

  const result = await pool.query<OwnerAccountRow>(
    `SELECT a.id AS credential_id,
            a.workspace_id,
            a.principal_id,
            p.display_name,
            a.secret_hash,
            a.version,
            m.role AS workspace_role
       FROM public.auth_accounts AS a
       JOIN public.principals AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m
         ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
      WHERE a.kind = 'password'
        AND a.revoked_at IS NULL
        AND lower(a.login) = $1
        AND p.kind = 'human'
        AND p.status = 'active'
        AND m.role IN ('owner', 'member')
      LIMIT 1`,
    [normalized],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    credentialId: row.credential_id,
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    kind: 'human',
    displayName: row.display_name,
    credentialVersion: Number(row.version),
    passwordHash: row.secret_hash,
    workspaceRole: row.workspace_role === 'owner' ? 'owner' : 'member',
  };
}

export async function getOwnerIdentity(
  pool: QueryExecutor,
  input: GetOwnerIdentityInput,
  options: { lock?: boolean } = {},
): Promise<AuthIdentity | null> {
  const principalId = requireUuid(input.principalId, 'principalId');
  const workspaceId = requireUuid(input.workspaceId, 'workspaceId');
  if (
    !Number.isInteger(input.credentialVersion) ||
    input.credentialVersion <= 0
  ) {
    throw new AuthError('credentialVersion must be a positive integer');
  }

  const result = await pool.query<HumanIdentityRow>(
    `SELECT a.workspace_id,
            a.principal_id,
            p.display_name,
            a.version,
            m.role AS workspace_role
       FROM public.auth_accounts AS a
       JOIN public.principals AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m
         ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
      WHERE a.kind = 'password'
        AND a.revoked_at IS NULL
        AND a.principal_id = $1
        AND a.workspace_id = $2
        AND a.version = $3
        AND p.kind = 'human'
        AND p.status = 'active'
        AND m.role = 'owner'
      LIMIT 1${options.lock ? ' FOR SHARE OF a, p, m' : ''}`,
    [principalId, workspaceId, input.credentialVersion],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    kind: 'human',
    displayName: row.display_name,
    credentialVersion: Number(row.version),
    workspaceRole: 'owner',
  };
}

export async function getHumanIdentity(
  pool: QueryExecutor,
  input: GetOwnerIdentityInput,
  options: { lock?: boolean } = {},
): Promise<AuthIdentity | null> {
  const principalId = requireUuid(input.principalId, 'principalId');
  const workspaceId = requireUuid(input.workspaceId, 'workspaceId');
  if (
    !Number.isInteger(input.credentialVersion) ||
    input.credentialVersion <= 0
  ) {
    throw new AuthError('credentialVersion must be a positive integer');
  }

  const result = await pool.query<HumanIdentityRow>(
    `SELECT a.workspace_id,
            a.principal_id,
            p.display_name,
            a.version,
            m.role AS workspace_role
       FROM public.auth_accounts AS a
       JOIN public.principals AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m
         ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
      WHERE a.kind = 'password'
        AND a.revoked_at IS NULL
        AND a.principal_id = $1
        AND a.workspace_id = $2
        AND a.version = $3
        AND p.kind = 'human'
        AND p.status = 'active'
        AND m.role IN ('owner', 'member')
      LIMIT 1${options.lock ? ' FOR SHARE OF a, p, m' : ''}`,
    [principalId, workspaceId, input.credentialVersion],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    kind: 'human',
    displayName: row.display_name,
    credentialVersion: Number(row.version),
    workspaceRole: row.workspace_role === 'owner' ? 'owner' : 'member',
  };
}

export async function getAgentIdentity(
  pool: Pool,
  tokenHash: string,
): Promise<AuthIdentity | null> {
  validateTokenHash(tokenHash);

  const result = await pool.query<AgentIdentityRow>(
    `SELECT a.id AS token_id,
            a.workspace_id,
            a.principal_id,
            p.display_name,
            a.version
       FROM public.auth_accounts AS a
       JOIN public.principals AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m
         ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
      WHERE a.kind = 'api_token'
        AND a.secret_hash = $1
        AND a.revoked_at IS NULL
        AND a.expires_at > now()
        AND p.kind = 'agent'
        AND p.status = 'active'
        AND m.role = 'member'
      LIMIT 1`,
    [tokenHash],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    tokenId: row.token_id,
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    kind: 'agent',
    displayName: row.display_name,
    credentialVersion: Number(row.version),
    workspaceRole: 'member',
  };
}

export async function provisionOwnerAccount(
  pool: Pool,
  input: ProvisionOwnerAccountInput,
): Promise<ProvisionOwnerAccountResult> {
  const login = validateLogin(input.login);
  validatePasswordHash(input.passwordHash);

  return withAuthAdminTransaction(pool, async (client) => {
    await assertOwner(client, INITIAL_AUTH_ADMIN_SCOPE);

    const result = await client.query<UpsertRow>(
      `INSERT INTO public.auth_accounts
         (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
       VALUES ($1, $2, 'password', $3, $4, 1, '', NULL, NULL, NULL)
       ON CONFLICT (principal_id) WHERE kind = 'password'
       DO UPDATE SET login = EXCLUDED.login,
                     secret_hash = EXCLUDED.secret_hash,
                     version = public.auth_accounts.version + 1,
                     label = '',
                     expires_at = NULL,
                     revoked_at = NULL
       RETURNING id, version`,
      [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID, login, input.passwordHash],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new AuthError('owner credential upsert failed');
    }
    const version = Number(row.version);

    await client.query(
      `UPDATE public.sessions
          SET revoked_at = COALESCE(revoked_at, now()),
              expires_at = now()
        WHERE workspace_id = $1 AND principal_id = $2`,
      [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
    );

    await client.query(
      `INSERT INTO public.activity_log
         (workspace_id, actor_id, event, subject_id, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        INITIAL_WORKSPACE_ID,
        INITIAL_OWNER_ID,
        'owner_credentials_provisioned',
        INITIAL_OWNER_ID,
        JSON.stringify({ credentialVersion: version }),
      ],
    );

    return { credentialId: row.id, version };
  });
}

interface AgentPrincipalRow {
  id: string;
}

interface AgentTokenRow {
  id: string;
  created_at: Date;
}

interface AgentSummaryRow {
  id: string;
  display_name: string;
  status: string;
  created_at: Date;
}

interface AgentTokenMetadataRow {
  id: string;
  principal_id: string;
  label: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

interface AgentGrantMetadataRow {
  project_id: string;
  project_name: string;
  level: string;
  pull_enabled: boolean;
}

function agentSummary(row: AgentSummaryRow): AgentSummary {
  return {
    id: row.id,
    name: row.display_name,
    status: row.status === 'disabled' ? 'disabled' : 'active',
    createdAt: row.created_at,
  };
}

function agentTokenMetadata(row: AgentTokenMetadataRow): AgentTokenMetadata {
  return {
    id: row.id,
    agentId: row.principal_id,
    label: row.label,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

function agentGrantMetadata(row: AgentGrantMetadataRow): AgentGrantMetadata {
  return {
    projectId: row.project_id,
    projectName: row.project_name,
    level: row.level === 'write' ? 'write' : 'read',
    pullEnabled: row.pull_enabled,
  };
}

async function insertAgentPrincipal(
  client: PoolClient,
  scope: AuthAdminScope,
  name: string,
): Promise<string> {
  let principalId: string;
  try {
    const principal = await client.query<AgentPrincipalRow>(
      `INSERT INTO public.principals
         (workspace_id, kind, display_name, status)
       VALUES ($1, 'agent', $2, 'active')
       RETURNING id`,
      [scope.workspaceId, name],
    );
    const row = principal.rows[0];
    if (row === undefined) {
      throw new AuthError('agent principal creation failed');
    }
    principalId = row.id;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AuthError('agent name already exists');
    }
    throw error;
  }

  await client.query(
    `INSERT INTO public.memberships (workspace_id, principal_id, role)
     VALUES ($1, $2, 'member')`,
    [scope.workspaceId, principalId],
  );
  await client.query(
    `INSERT INTO public.preferences
       (workspace_id, principal_id, locale, timezone, theme)
     VALUES ($1, $2, 'en', 'UTC', 'system')`,
    [scope.workspaceId, principalId],
  );
  return principalId;
}

async function insertAgentToken(
  client: PoolClient,
  scope: AuthAdminScope,
  principalId: string,
  tokenHash: string,
  label: string,
  expiresAt: Date,
): Promise<AgentTokenRow> {
  try {
    const token = await client.query<AgentTokenRow>(
      `INSERT INTO public.auth_accounts
         (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
       VALUES ($1, $2, 'api_token', NULL, $3, 1, $4, $5, NULL, $6)
       RETURNING id, created_at`,
      [
        scope.workspaceId,
        principalId,
        tokenHash,
        label,
        expiresAt,
        scope.ownerPrincipalId,
      ],
    );
    const row = token.rows[0];
    if (row === undefined) {
      throw new AuthError('agent token creation failed');
    }
    return row;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AuthError('agent token already exists');
    }
    throw error;
  }
}

async function auditAuthEvent(
  client: PoolClient,
  scope: AuthAdminScope,
  event: string,
  subjectId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.activity_log
       (workspace_id, actor_id, event, subject_id, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      scope.workspaceId,
      scope.ownerPrincipalId,
      event,
      subjectId,
      JSON.stringify(metadata),
    ],
  );
}

export async function listAgentsInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
): Promise<AgentSummary[]> {
  await assertOwner(client, scope);
  const result = await client.query<AgentSummaryRow>(
    `SELECT p.id, p.display_name, p.status, p.created_at
       FROM public.principals AS p
       JOIN public.memberships AS m
         ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1
        AND p.kind = 'agent'
        AND m.role = 'member'
      ORDER BY p.created_at ASC, p.id ASC`,
    [scope.workspaceId],
  );
  return result.rows.map(agentSummary);
}

export async function getAgentDetailInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
  agentId: string,
): Promise<AgentDetail | null> {
  await assertOwner(client, scope);
  const id = requireUuid(agentId, 'agentId');
  const agent = await client.query<AgentSummaryRow>(
    `SELECT p.id, p.display_name, p.status, p.created_at
       FROM public.principals AS p
       JOIN public.memberships AS m
         ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1
        AND p.id = $2
        AND p.kind = 'agent'
        AND m.role = 'member'`,
    [scope.workspaceId, id],
  );
  const agentRow = agent.rows[0];
  if (agentRow === undefined) {
    return null;
  }
  const tokens = await client.query<AgentTokenMetadataRow>(
    `SELECT id, principal_id, label, expires_at, revoked_at, created_at
       FROM public.auth_accounts
      WHERE workspace_id = $1
        AND principal_id = $2
        AND kind = 'api_token'
      ORDER BY created_at ASC, id ASC`,
    [scope.workspaceId, id],
  );
  const grants = await client.query<AgentGrantMetadataRow>(
    `SELECT a.project_id, p.name AS project_name, a.level, a.pull_enabled
       FROM public.project_access AS a
       JOIN public.projects AS p
         ON p.workspace_id = a.workspace_id AND p.id = a.project_id
      WHERE a.workspace_id = $1
        AND a.principal_id = $2
      ORDER BY p.name ASC, p.id ASC`,
    [scope.workspaceId, id],
  );
  return {
    agent: agentSummary(agentRow),
    tokens: tokens.rows.map(agentTokenMetadata),
    grants: grants.rows.map(agentGrantMetadata),
  };
}

export async function createAgentPrincipalInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
  name: string,
): Promise<string> {
  validateName(name);
  await assertOwner(client, scope);
  const principalId = await insertAgentPrincipal(client, scope, name);
  await auditAuthEvent(client, scope, 'agent_created', principalId, { name });
  return principalId;
}

export async function createAgentAccountInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
  input: CreateAgentAccountInput,
): Promise<CreateAgentAccountResult> {
  validateName(input.name);
  validateLabel(input.label);
  validateTokenHash(input.tokenHash);
  const expiresAt = validateExpiresAt(input.expiresAt);
  await assertOwner(client, scope);

  const principalId = await insertAgentPrincipal(client, scope, input.name);
  const token = await insertAgentToken(
    client,
    scope,
    principalId,
    input.tokenHash,
    input.label,
    expiresAt,
  );
  await auditAuthEvent(client, scope, 'agent_created', principalId, {
    label: input.label,
  });
  await auditAuthEvent(client, scope, 'agent_token_issued', token.id, {
    principalId,
    label: input.label,
  });
  return { principalId, tokenId: token.id, expiresAt };
}

export async function issueAgentTokenInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
  input: IssueAgentTokenInput,
): Promise<IssueAgentTokenResult> {
  const principalId = requireUuid(input.principalId, 'principalId');
  validateLabel(input.label);
  validateTokenHash(input.tokenHash);
  const expiresAt = validateExpiresAt(input.expiresAt);
  await assertOwner(client, scope);

  const agent = await client.query<AgentPrincipalRow>(
    `SELECT p.id
       FROM public.principals AS p
       JOIN public.memberships AS m
         ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1
        AND p.id = $2
        AND p.kind = 'agent'
        AND p.status = 'active'
        AND m.role = 'member'`,
    [scope.workspaceId, principalId],
  );
  if (agent.rows[0] === undefined) {
    throw new AuthError('agent principal is not available');
  }

  const token = await insertAgentToken(
    client,
    scope,
    principalId,
    input.tokenHash,
    input.label,
    expiresAt,
  );
  await auditAuthEvent(client, scope, 'agent_token_issued', token.id, {
    principalId,
    label: input.label,
  });
  return {
    principalId,
    tokenId: token.id,
    expiresAt,
    createdAt: token.created_at,
  };
}

export async function revokeAgentTokenInTransaction(
  client: PoolClient,
  scope: AuthAdminScope,
  tokenId: string,
): Promise<boolean> {
  const id = requireUuid(tokenId, 'tokenId');
  await assertOwner(client, scope);

  const result = await client.query<{ id: string }>(
    `UPDATE public.auth_accounts
        SET revoked_at = now()
      WHERE id = $1
        AND workspace_id = $2
        AND kind = 'api_token'
        AND revoked_at IS NULL
      RETURNING id`,
    [id, scope.workspaceId],
  );
  if (result.rows[0] === undefined) {
    return false;
  }

  await auditAuthEvent(client, scope, 'agent_token_revoked', id, {});
  return true;
}

export async function createAgentAccount(
  pool: Pool,
  input: CreateAgentAccountInput,
): Promise<CreateAgentAccountResult> {
  return withAuthAdminTransaction(pool, (client) =>
    createAgentAccountInTransaction(client, INITIAL_AUTH_ADMIN_SCOPE, input),
  );
}

export async function issueAgentToken(
  pool: Pool,
  input: IssueAgentTokenInput,
): Promise<IssueAgentTokenResult> {
  return withAuthAdminTransaction(pool, (client) =>
    issueAgentTokenInTransaction(client, INITIAL_AUTH_ADMIN_SCOPE, input),
  );
}

export async function revokeAgentToken(
  pool: Pool,
  tokenId: string,
): Promise<boolean> {
  return withAuthAdminTransaction(pool, (client) =>
    revokeAgentTokenInTransaction(client, INITIAL_AUTH_ADMIN_SCOPE, tokenId),
  );
}

export async function writeAuthAudit(
  pool: QueryExecutor,
  input: WriteAuthAuditInput,
): Promise<void> {
  const workspaceId = requireUuid(input.workspaceId, 'workspaceId');
  const actorId = requireUuid(input.actorId, 'actorId');
  if (input.event.trim().length === 0) {
    throw new AuthError('event must not be empty');
  }
  if (Array.from(input.event).length > MAX_EVENT_LENGTH) {
    throw new AuthError('event is too long');
  }
  if (input.subjectId !== undefined) {
    requireUuid(input.subjectId, 'subjectId');
  }
  const metadata = input.metadata ?? {};
  if (!isRecord(metadata)) {
    throw new AuthError('metadata must be an object');
  }

  await pool.query(
    `INSERT INTO public.activity_log
       (workspace_id, actor_id, event, subject_id, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      workspaceId,
      actorId,
      input.event,
      input.subjectId ?? null,
      JSON.stringify(metadata),
    ],
  );
}
