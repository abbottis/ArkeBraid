import { pathToFileURL } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import {
  createDatabase,
  INITIAL_OWNER_ID,
  INITIAL_WORKSPACE_ID,
  lockAuthAdmin,
  revokeAgentToken,
  writeAuthAudit,
  type Database,
} from '@arkebraid/db';
import {
  createAgentCredentials,
  issueAgentCredentials,
  provisionOwnerCredentials,
} from './credentials.js';

const ADMIN_COMMANDS = new Set([
  'provision-owner',
  'create-agent',
  'issue-token',
  'revoke-token',
  'reset-mfa',
  'unlink-oidc',
  'link-oidc',
]);

const STDIN_MAX_BYTES = 514;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class AdminCliError extends Error {
  constructor(
    message: string,
    readonly code:
      'invalid_arguments' | 'operation_failed' = 'invalid_arguments',
  ) {
    super(message);
    this.name = 'AdminCliError';
  }
}

export interface AdminCliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const defaultIo: AdminCliIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export async function readPasswordInput(
  input: AsyncIterable<Uint8Array>,
  maxBytes = STDIN_MAX_BYTES,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new AdminCliError('standard input is too long');
    }
    chunks.push(chunk);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks, total),
    );
  } catch {
    throw new AdminCliError('standard input must be valid UTF-8');
  }
}

export function readPasswordLine(raw: string): string {
  let password = raw;
  if (password.endsWith('\r\n')) {
    password = password.slice(0, -2);
  } else if (password.endsWith('\n')) {
    password = password.slice(0, -1);
  } else if (password.endsWith('\r')) {
    password = password.slice(0, -1);
  }
  if (password.includes('\n') || password.includes('\r')) {
    throw new AdminCliError('password must be a single line');
  }
  return password;
}

export function parseExpiresAt(value: string | undefined): Date {
  if (value === undefined || value.trim().length === 0) {
    throw new AdminCliError('TOKEN_EXPIRES_AT is required');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new AdminCliError('TOKEN_EXPIRES_AT must be a valid date');
  }
  return date;
}

export function parseUuid(value: string | undefined, field: string): string {
  if (value === undefined || !UUID_PATTERN.test(value)) {
    throw new AdminCliError(`${field} must be a valid UUID`);
  }
  return value;
}

async function withAdminTx<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '5000ms'`);
    await client.query(`SET LOCAL statement_timeout = '30000ms'`);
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
        ? new Error('failed to roll back admin transaction')
        : undefined,
    );
  }
}

export async function runAdminCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  stdin: string,
  io: AdminCliIo = defaultIo,
): Promise<number> {
  const command = argv[2];
  if (
    command === undefined ||
    argv.length > 3 ||
    !ADMIN_COMMANDS.has(command)
  ) {
    io.stderr(`${JSON.stringify({ ok: false, error: 'invalid_arguments' })}\n`);
    return 1;
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    io.stderr(`${JSON.stringify({ ok: false, error: 'invalid_arguments' })}\n`);
    return 1;
  }

  let database: Database | undefined;
  try {
    database = createDatabase(databaseUrl);
    const pool = database.pool;

    switch (command) {
      case 'provision-owner': {
        const login = env.OWNER_LOGIN?.trim();
        if (login === undefined || login.length === 0) {
          throw new AdminCliError('OWNER_LOGIN is required');
        }
        const password = readPasswordLine(stdin);
        const result = await provisionOwnerCredentials(pool, {
          login,
          password,
        });
        io.stdout(
          `${JSON.stringify({ ok: true, credentialId: result.credentialId, version: result.version })}\n`,
        );
        return 0;
      }
      case 'create-agent': {
        const name = env.AGENT_NAME?.trim();
        if (name === undefined || name.length === 0) {
          throw new AdminCliError('AGENT_NAME is required');
        }
        const label = env.TOKEN_LABEL ?? '';
        const expiresAt = parseExpiresAt(env.TOKEN_EXPIRES_AT);
        const result = await createAgentCredentials(pool, {
          name,
          label,
          expiresAt,
        });
        io.stdout(
          `${JSON.stringify({ ok: true, principalId: result.principalId, tokenId: result.tokenId, expiresAt: result.expiresAt.toISOString(), token: result.token })}\n`,
        );
        return 0;
      }
      case 'issue-token': {
        const principalId = parseUuid(env.AGENT_ID, 'AGENT_ID');
        const label = env.TOKEN_LABEL ?? '';
        const expiresAt = parseExpiresAt(env.TOKEN_EXPIRES_AT);
        const result = await issueAgentCredentials(pool, {
          principalId,
          label,
          expiresAt,
        });
        io.stdout(
          `${JSON.stringify({ ok: true, principalId: result.principalId, tokenId: result.tokenId, expiresAt: result.expiresAt.toISOString(), token: result.token })}\n`,
        );
        return 0;
      }
      case 'revoke-token': {
        const tokenId = parseUuid(env.TOKEN_ID, 'TOKEN_ID');
        const revoked = await revokeAgentToken(pool, tokenId);
        io.stdout(`${JSON.stringify({ ok: true, revoked })}\n`);
        return 0;
      }
      case 'reset-mfa': {
        const principalId = parseUuid(env.PRINCIPAL_ID, 'PRINCIPAL_ID');
        const revokedSessions = await withAdminTx(pool, async (client) => {
          const principal = await client.query(
            `SELECT id FROM public.principals
              WHERE workspace_id = $1 AND id = $2 AND kind = 'human'
              FOR SHARE`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          if (principal.rows[0] === undefined) {
            throw new AdminCliError(
              'principal is not available',
              'operation_failed',
            );
          }
          await client.query(
            `DELETE FROM public.mfa_totp_factors
              WHERE workspace_id = $1 AND principal_id = $2`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          await client.query(
            `DELETE FROM public.mfa_recovery_codes
              WHERE workspace_id = $1 AND principal_id = $2`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          const updated = await client.query(
            `UPDATE public.sessions
                SET revoked_at = clock_timestamp()
              WHERE workspace_id = $1 AND principal_id = $2 AND revoked_at IS NULL`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          await writeAuthAudit(client, {
            workspaceId: INITIAL_WORKSPACE_ID,
            actorId: INITIAL_OWNER_ID,
            event: 'mfa_reset_by_admin',
            subjectId: principalId,
          });
          return updated.rowCount ?? 0;
        });
        io.stdout(`${JSON.stringify({ ok: true, revokedSessions })}\n`);
        return 0;
      }
      case 'unlink-oidc': {
        const principalId = parseUuid(env.PRINCIPAL_ID, 'PRINCIPAL_ID');
        const unlinked = await withAdminTx(pool, async (client) => {
          const principal = await client.query(
            `SELECT id FROM public.principals
              WHERE workspace_id = $1 AND id = $2 AND kind = 'human'`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          if (principal.rows[0] === undefined) {
            throw new AdminCliError(
              'principal is not available',
              'operation_failed',
            );
          }
          const deleted = await client.query(
            `DELETE FROM public.oidc_identities
              WHERE workspace_id = $1 AND principal_id = $2`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          await writeAuthAudit(client, {
            workspaceId: INITIAL_WORKSPACE_ID,
            actorId: INITIAL_OWNER_ID,
            event: 'oidc_unlinked_by_admin',
            subjectId: principalId,
          });
          return deleted.rowCount ?? 0;
        });
        io.stdout(`${JSON.stringify({ ok: true, unlinked })}\n`);
        return 0;
      }
      case 'link-oidc': {
        const principalId = parseUuid(env.PRINCIPAL_ID, 'PRINCIPAL_ID');
        const issuer = env.OIDC_ISSUER?.trim();
        if (
          issuer === undefined ||
          !/^https:\/\//.test(issuer) ||
          issuer.length > 500
        ) {
          throw new AdminCliError(
            'OIDC_ISSUER must be an https URL of at most 500 characters',
          );
        }
        const subject = env.OIDC_SUBJECT?.trim();
        if (
          subject === undefined ||
          subject.length < 1 ||
          subject.length > 255
        ) {
          throw new AdminCliError(
            'OIDC_SUBJECT must be between 1 and 255 characters',
          );
        }
        await withAdminTx(pool, async (client) => {
          const principal = await client.query(
            `SELECT id FROM public.principals
              WHERE workspace_id = $1 AND id = $2 AND kind = 'human' AND status = 'active'`,
            [INITIAL_WORKSPACE_ID, principalId],
          );
          if (principal.rows[0] === undefined) {
            throw new AdminCliError(
              'principal is not available',
              'operation_failed',
            );
          }
          await client.query(
            `INSERT INTO public.oidc_identities
                (workspace_id, principal_id, issuer, subject)
              VALUES ($1, $2, $3, $4)`,
            [INITIAL_WORKSPACE_ID, principalId, issuer, subject],
          );
          await writeAuthAudit(client, {
            workspaceId: INITIAL_WORKSPACE_ID,
            actorId: INITIAL_OWNER_ID,
            event: 'oidc_linked_by_admin',
            subjectId: principalId,
          });
        });
        io.stdout(`${JSON.stringify({ ok: true, linked: true })}\n`);
        return 0;
      }
      default:
        throw new AdminCliError('unknown command');
    }
  } catch (error) {
    const code =
      error instanceof AdminCliError ? error.code : 'operation_failed';
    io.stderr(`${JSON.stringify({ ok: false, error: code })}\n`);
    return 1;
  } finally {
    if (database !== undefined) {
      try {
        await database.close();
      } catch {
        // Closing is best-effort after the operation has finished.
      }
    }
  }
}

const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  let stdin = '';
  let inputError = false;
  try {
    if (process.argv[2] === 'provision-owner') {
      if (process.stdin.isTTY)
        throw new AdminCliError(
          'owner password input requires a protected pipe',
        );
      stdin = await readPasswordInput(process.stdin);
    }
  } catch {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: 'invalid_arguments' })}\n`,
    );
    process.exitCode = 1;
    inputError = true;
  }
  if (!inputError) {
    process.exitCode = await runAdminCli(process.argv, process.env, stdin);
  }
}
