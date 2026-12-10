import type { Pool } from 'pg';

export const INITIAL_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
export const INITIAL_OWNER_ID = '00000000-0000-4000-8000-000000000002';

export interface BootstrapOwnerInput {
  readonly workspaceName: string;
  readonly ownerDisplayName: string;
}

export interface BootstrapOwnerResult {
  readonly workspaceId: string;
  readonly ownerId: string;
}

export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapError';
  }
}

const LOCK_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 30_000;
const MAX_NAME_LENGTH = 200;
const BOOTSTRAP_LOCK_KEY_1 = 0x424f; // 'BO'
const BOOTSTRAP_LOCK_KEY_2 = 0x4f54; // 'OT'

function validateName(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BootstrapError(`${fieldName} must be a nonblank string`);
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new BootstrapError(
      `${fieldName} must be at most ${MAX_NAME_LENGTH} characters`,
    );
  }
  return name;
}

/**
 * Seed the initial workspace and human owner.
 *
 * This is a trusted, explicit CLI operation. It never creates credentials.
 * Reruns preserve existing names and preferences; they fail instead of taking
 * over a conflicting owner, workspace, kind, status or membership.
 */
export async function bootstrapOwner(
  pool: Pool,
  input: BootstrapOwnerInput,
): Promise<BootstrapOwnerResult> {
  const workspaceName = validateName(input.workspaceName, 'workspaceName');
  const ownerDisplayName = validateName(
    input.ownerDisplayName,
    'ownerDisplayName',
  );

  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}'`);
    await client.query(
      `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}'`,
    );
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      BOOTSTRAP_LOCK_KEY_1,
      BOOTSTRAP_LOCK_KEY_2,
    ]);

    const workspaceResult = await client.query<{ id: string; name: string }>(
      `SELECT id, name
         FROM public.workspaces
        WHERE id = $1`,
      [INITIAL_WORKSPACE_ID],
    );
    const workspace = workspaceResult.rows[0];

    if (workspace === undefined) {
      // An existing workspace name is preserved; it is never overwritten.
      await client.query(
        `INSERT INTO public.workspaces (id, name) VALUES ($1, $2)`,
        [INITIAL_WORKSPACE_ID, workspaceName],
      );
    }

    const ownerResult = await client.query<{
      id: string;
      workspace_id: string;
      kind: string;
      status: string;
    }>(
      `SELECT id, workspace_id, kind, status
         FROM public.principals
        WHERE id = $1`,
      [INITIAL_OWNER_ID],
    );
    const owner = ownerResult.rows[0];

    if (owner === undefined) {
      await client.query(
        `INSERT INTO public.principals
           (id, workspace_id, kind, display_name, status)
         VALUES ($1, $2, 'human', $3, 'active')`,
        [INITIAL_OWNER_ID, INITIAL_WORKSPACE_ID, ownerDisplayName],
      );
    } else {
      if (owner.workspace_id !== INITIAL_WORKSPACE_ID) {
        throw new BootstrapError(
          'initial owner principal belongs to a different workspace',
        );
      }
      if (owner.kind !== 'human') {
        throw new BootstrapError('initial owner principal is not a human');
      }
      if (owner.status !== 'active') {
        throw new BootstrapError('initial owner principal is not active');
      }
    }

    const membershipResult = await client.query<{ role: string }>(
      `SELECT role
         FROM public.memberships
        WHERE workspace_id = $1 AND principal_id = $2`,
      [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
    );
    const membership = membershipResult.rows[0];

    if (membership === undefined) {
      await client.query(
        `INSERT INTO public.memberships (workspace_id, principal_id, role)
         VALUES ($1, $2, 'owner')`,
        [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
      );
    } else if (membership.role !== 'owner') {
      throw new BootstrapError(
        'initial owner membership does not have owner role',
      );
    }

    const preferencesResult = await client.query<{
      locale: string;
      timezone: string;
      theme: string;
    }>(
      `SELECT locale, timezone, theme
         FROM public.preferences
        WHERE workspace_id = $1 AND principal_id = $2`,
      [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
    );

    if (preferencesResult.rows[0] === undefined) {
      await client.query(
        `INSERT INTO public.preferences
           (workspace_id, principal_id, locale, timezone, theme)
         VALUES ($1, $2, 'en', 'UTC', 'system')`,
        [INITIAL_WORKSPACE_ID, INITIAL_OWNER_ID],
      );
    }

    await client.query('COMMIT');
    return {
      workspaceId: INITIAL_WORKSPACE_ID,
      ownerId: INITIAL_OWNER_ID,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // A failed rollback leaves the transaction state uncertain; mark the
      // client for destruction instead of returning it to the pool.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(
      discardClient
        ? new Error('failed to roll back bootstrap transaction')
        : undefined,
    );
  }
}
