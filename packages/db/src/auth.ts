import type { Pool, PoolClient } from 'pg';
import { INITIAL_OWNER_ID, INITIAL_WORKSPACE_ID } from './bootstrap.js';
type QueryExecutor = Pick<Pool, 'query'>;

export interface AuthIdentity {
  readonly principalId: string;
  readonly workspaceId: string;
  readonly kind: 'human' | 'agent';
  readonly displayName: string;
  readonly credentialVersion: number;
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

export type IssueAgentTokenResult = CreateAgentAccountResult;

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
}

interface IdentityRow {
  workspace_id: string;
  principal_id: string;
  display_name: string;
  version: string;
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
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      AUTH_ADMIN_LOCK_KEY_1,
      AUTH_ADMIN_LOCK_KEY_2,
    ]);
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

async function assertInitialOwner(client: PoolClient): Promise<void> {
  const result = await client.query<OwnerExistenceRow>(
    `SELECT p.kind, p.status, m.role
       FROM public.principals AS p
       JOIN public.memberships AS m
         ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1 AND p.id = $2`,
    [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
  );
  const row = result.rows[0];
  if (
    row === undefined ||
    row.kind !== 'human' ||
    row.status !== 'active' ||
    row.role !== 'owner'
  ) {
    throw new AuthError('initial owner is not available');
  }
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

  const result = await pool.query<IdentityRow>(
    `SELECT a.workspace_id,
            a.principal_id,
            p.display_name,
            a.version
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
  };
}

export async function provisionOwnerAccount(
  pool: Pool,
  input: ProvisionOwnerAccountInput,
): Promise<ProvisionOwnerAccountResult> {
  const login = validateLogin(input.login);
  validatePasswordHash(input.passwordHash);

  return withAuthAdminTransaction(pool, async (client) => {
    await assertInitialOwner(client);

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

export async function createAgentAccount(
  pool: Pool,
  input: CreateAgentAccountInput,
): Promise<CreateAgentAccountResult> {
  validateName(input.name);
  validateLabel(input.label);
  validateTokenHash(input.tokenHash);
  const expiresAt = validateExpiresAt(input.expiresAt);

  return withAuthAdminTransaction(pool, async (client) => {
    await assertInitialOwner(client);

    let principalId: string;
    try {
      const principal = await client.query<{ id: string }>(
        `INSERT INTO public.principals
           (workspace_id, kind, display_name, status)
         VALUES ($1, 'agent', $2, 'active')
         RETURNING id`,
        [INITIAL_WORKSPACE_ID, input.name],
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
      [INITIAL_WORKSPACE_ID, principalId],
    );
    await client.query(
      `INSERT INTO public.preferences
         (workspace_id, principal_id, locale, timezone, theme)
       VALUES ($1, $2, 'en', 'UTC', 'system')`,
      [INITIAL_WORKSPACE_ID, principalId],
    );

    let tokenId: string;
    try {
      const token = await client.query<{ id: string }>(
        `INSERT INTO public.auth_accounts
           (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
         VALUES ($1, $2, 'api_token', NULL, $3, 1, $4, $5, NULL, $6)
         RETURNING id`,
        [
          INITIAL_WORKSPACE_ID,
          principalId,
          input.tokenHash,
          input.label,
          expiresAt,
          INITIAL_OWNER_ID,
        ],
      );
      const row = token.rows[0];
      if (row === undefined) {
        throw new AuthError('agent token creation failed');
      }
      tokenId = row.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuthError('agent token already exists');
      }
      throw error;
    }

    await client.query(
      `INSERT INTO public.activity_log
         (workspace_id, actor_id, event, subject_id, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        INITIAL_WORKSPACE_ID,
        INITIAL_OWNER_ID,
        'agent_created',
        principalId,
        JSON.stringify({ label: input.label }),
      ],
    );
    await client.query(
      `INSERT INTO public.activity_log
         (workspace_id, actor_id, event, subject_id, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        INITIAL_WORKSPACE_ID,
        INITIAL_OWNER_ID,
        'agent_token_issued',
        tokenId,
        JSON.stringify({ principalId, label: input.label }),
      ],
    );

    return { principalId, tokenId, expiresAt };
  });
}

export async function issueAgentToken(
  pool: Pool,
  input: IssueAgentTokenInput,
): Promise<IssueAgentTokenResult> {
  const principalId = requireUuid(input.principalId, 'principalId');
  validateLabel(input.label);
  validateTokenHash(input.tokenHash);
  const expiresAt = validateExpiresAt(input.expiresAt);

  return withAuthAdminTransaction(pool, async (client) => {
    await assertInitialOwner(client);

    const agent = await client.query<{ id: string }>(
      `SELECT p.id
         FROM public.principals AS p
         JOIN public.memberships AS m
           ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
        WHERE p.workspace_id = $1
          AND p.id = $2
          AND p.kind = 'agent'
          AND p.status = 'active'
          AND m.role = 'member'`,
      [INITIAL_WORKSPACE_ID, principalId],
    );
    if (agent.rows[0] === undefined) {
      throw new AuthError('agent principal is not available');
    }

    let tokenId: string;
    try {
      const token = await client.query<{ id: string }>(
        `INSERT INTO public.auth_accounts
           (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
         VALUES ($1, $2, 'api_token', NULL, $3, 1, $4, $5, NULL, $6)
         RETURNING id`,
        [
          INITIAL_WORKSPACE_ID,
          principalId,
          input.tokenHash,
          input.label,
          expiresAt,
          INITIAL_OWNER_ID,
        ],
      );
      const row = token.rows[0];
      if (row === undefined) {
        throw new AuthError('agent token creation failed');
      }
      tokenId = row.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuthError('agent token already exists');
      }
      throw error;
    }

    await client.query(
      `INSERT INTO public.activity_log
         (workspace_id, actor_id, event, subject_id, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        INITIAL_WORKSPACE_ID,
        INITIAL_OWNER_ID,
        'agent_token_issued',
        tokenId,
        JSON.stringify({ principalId, label: input.label }),
      ],
    );

    return { principalId, tokenId, expiresAt };
  });
}

export async function revokeAgentToken(
  pool: Pool,
  tokenId: string,
): Promise<boolean> {
  const id = requireUuid(tokenId, 'tokenId');

  return withAuthAdminTransaction(pool, async (client) => {
    await assertInitialOwner(client);

    const result = await client.query<{ id: string }>(
      `UPDATE public.auth_accounts
          SET revoked_at = now()
        WHERE id = $1
          AND workspace_id = $2
          AND kind = 'api_token'
          AND revoked_at IS NULL
        RETURNING id`,
      [id, INITIAL_WORKSPACE_ID],
    );
    if (result.rows[0] === undefined) {
      return false;
    }

    await client.query(
      `INSERT INTO public.activity_log
         (workspace_id, actor_id, event, subject_id, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        INITIAL_WORKSPACE_ID,
        INITIAL_OWNER_ID,
        'agent_token_revoked',
        id,
        JSON.stringify({}),
      ],
    );
    return true;
  });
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
