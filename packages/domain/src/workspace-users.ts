import { createHash, randomBytes } from 'node:crypto';
import { lockAuthAdmin } from '@arkebraid/db';
import {
  acceptInviteResponseSchema,
  userInvitationCreateSchema,
  userInvitationIssueResponseSchema,
  userInvitationSchema,
  workspaceUserListResponseSchema,
  workspaceUserStateResponseSchema,
  type AcceptInviteResponse,
  type UserInvitation,
  type UserInvitationIssueResponse,
  type WorkspaceUserListResponse,
  type WorkspaceUserStateResponse,
} from '@arkebraid/contracts';
import {
  asActor,
  currentProof,
  DomainError,
  transaction,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { audit, parsed } from './core.js';

/** Seven-day invitation lifetime, mirrored by the database interval. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const INVITATION_COLUMNS = `id, login, display_name, project_id,
  project_role,
  CASE WHEN accepted_at IS NOT NULL THEN 'accepted'
       WHEN revoked_at IS NOT NULL THEN 'revoked'
       WHEN expires_at <= clock_timestamp() THEN 'expired'
       ELSE 'pending' END AS state,
  to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at,
  to_char(accepted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS accepted_at,
  to_char(revoked_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS revoked_at,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`;

interface WorkspaceUserRow {
  principal_id: string;
  display_name: string;
  status: 'active' | 'disabled';
  workspace_role: 'owner' | 'member';
  login: string | null;
  project_count: number;
  created_at: string;
}

interface InvitationRow {
  id: string;
  login: string;
  display_name: string;
  project_id: string | null;
  project_role: 'viewer' | 'contributor' | 'maintainer' | null;
  state: 'pending' | 'accepted' | 'revoked' | 'expired';
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface AcceptInviteRow {
  id: string;
  workspace_id: string;
  login: string;
  display_name: string;
  project_id: string | null;
  project_role: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

export async function listWorkspaceUsers(
  pool: Pool,
  actor: Actor,
): Promise<WorkspaceUserListResponse> {
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    const users = await client.query<WorkspaceUserRow>(
      `SELECT p.id AS principal_id, p.display_name, p.status, m.role AS workspace_role, acc.login,
        (SELECT count(*)::integer FROM public.project_access pa
          WHERE pa.workspace_id = p.workspace_id AND pa.principal_id = p.id) AS project_count,
        to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM public.principals p
      JOIN public.memberships m ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      LEFT JOIN LATERAL (
        SELECT a.login FROM public.auth_accounts a
        WHERE a.workspace_id = p.workspace_id AND a.principal_id = p.id
          AND a.kind = 'password' AND a.revoked_at IS NULL
        ORDER BY a.version DESC LIMIT 1
      ) acc ON true
      WHERE p.workspace_id = $1 AND p.kind = 'human'
      ORDER BY (m.role = 'owner') DESC, lower(p.display_name) ASC, p.id ASC`,
      [current.workspaceId],
    );
    const invitations = await client.query<InvitationRow>(
      `SELECT ${INVITATION_COLUMNS} FROM public.user_invitations
      WHERE workspace_id = $1
      ORDER BY created_at DESC, id DESC LIMIT 100`,
      [current.workspaceId],
    );
    return workspaceUserListResponseSchema.parse({
      users: users.rows,
      invitations: invitations.rows,
      returned: users.rows.length,
    });
  });
}

export async function createUserInvitation(
  pool: Pool,
  actor: Actor,
  suppliedInput: unknown,
): Promise<UserInvitationIssueResponse> {
  const input = parsed(userInvitationCreateSchema, suppliedInput);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      if (!owner) throw new DomainError('forbidden');
      await lockAuthAdmin(client);
      // auth_accounts_password_login_unique is global, so the conflict is
      // checked workspace-independently. A cross-workspace collision must
      // surface as invalid_transition, never as a unique violation.
      const activeAccount = await client.query(
        `SELECT 1 FROM public.auth_accounts
          WHERE kind = 'password' AND revoked_at IS NULL
            AND lower(login) = lower($1)`,
        [input.login],
      );
      if (activeAccount.rowCount !== 0)
        throw new DomainError('invalid_transition');
      const open = await client.query<{ id: string; expired: boolean }>(
        `SELECT id, expires_at <= clock_timestamp() AS expired
          FROM public.user_invitations
          WHERE workspace_id = $1 AND lower(login) = $2
            AND accepted_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [current.workspaceId, input.login],
      );
      const openInvite = open.rows[0];
      if (openInvite !== undefined) {
        if (!openInvite.expired) throw new DomainError('invalid_transition');
        await client.query(
          `UPDATE public.user_invitations SET revoked_at = clock_timestamp()
            WHERE id = $1`,
          [openInvite.id],
        );
      }
      if (input.project_id !== undefined) {
        const project = await client.query(
          `SELECT id FROM public.projects
            WHERE workspace_id = $1 AND id = $2 FOR SHARE`,
          [current.workspaceId, input.project_id],
        );
        if (project.rowCount !== 1) throw new DomainError('not_found');
      }
      const inviteToken = `ab_inv_${randomBytes(32).toString('base64url')}`;
      const tokenHash = createHash('sha256').update(inviteToken).digest('hex');
      const inserted = await client.query<InvitationRow>(
        `INSERT INTO public.user_invitations
            (workspace_id, login, display_name, token_hash, invited_by_id, project_id, project_role, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp() + interval '7 days')
          RETURNING ${INVITATION_COLUMNS}`,
        [
          current.workspaceId,
          input.login,
          input.display_name,
          tokenHash,
          current.principalId,
          input.project_id ?? null,
          input.project_role ?? null,
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new DomainError('service_unavailable');
      await audit(client, current, 'user_invitation_created', row.id, {
        project_id: input.project_id ?? null,
        project_role: input.project_role ?? null,
      });
      return userInvitationIssueResponseSchema.parse({
        invitation: userInvitationSchema.parse(row),
        invite_token: inviteToken,
      });
    },
  );
}

export async function revokeUserInvitation(
  pool: Pool,
  actor: Actor,
  suppliedInvitationId: string,
): Promise<UserInvitation> {
  const invitationId = uuid(suppliedInvitationId);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    const updated = await client.query<InvitationRow>(
      `UPDATE public.user_invitations SET revoked_at = clock_timestamp()
      WHERE workspace_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING ${INVITATION_COLUMNS}`,
      [current.workspaceId, invitationId],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      const existing = await client.query<InvitationRow>(
        `SELECT ${INVITATION_COLUMNS} FROM public.user_invitations
        WHERE workspace_id = $1 AND id = $2`,
        [current.workspaceId, invitationId],
      );
      const found = existing.rows[0];
      if (found === undefined) throw new DomainError('not_found');
      if (found.accepted_at !== null)
        throw new DomainError('invalid_transition');
      // Already revoked: return the existing invitation unchanged.
      return userInvitationSchema.parse(found);
    }
    await audit(client, current, 'user_invitation_revoked', row.id, {});
    return userInvitationSchema.parse(row);
  });
}

export async function disableWorkspaceUser(
  pool: Pool,
  actor: Actor,
  suppliedPrincipalId: string,
): Promise<WorkspaceUserStateResponse> {
  const targetId = uuid(suppliedPrincipalId);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    await lockAuthAdmin(client);
    const target = await client.query<{
      kind: string;
      status: string;
      role: string;
    }>(
      `SELECT p.kind, p.status, m.role
      FROM public.principals p
      JOIN public.memberships m ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
      WHERE p.workspace_id = $1 AND p.id = $2
      FOR UPDATE OF p, m`,
      [current.workspaceId, targetId],
    );
    const row = target.rows[0];
    if (row === undefined) throw new DomainError('not_found');
    if (row.kind !== 'human' || row.role === 'owner')
      throw new DomainError('forbidden');
    await client.query(
      `UPDATE public.principals SET status = 'disabled'
      WHERE workspace_id = $1 AND id = $2`,
      [current.workspaceId, targetId],
    );
    await client.query(
      `UPDATE public.auth_accounts SET revoked_at = clock_timestamp()
      WHERE workspace_id = $1 AND principal_id = $2 AND revoked_at IS NULL`,
      [current.workspaceId, targetId],
    );
    await client.query(
      `UPDATE public.sessions SET revoked_at = clock_timestamp()
      WHERE workspace_id = $1 AND principal_id = $2 AND revoked_at IS NULL`,
      [current.workspaceId, targetId],
    );
    await currentProof(client, current);
    await audit(client, current, 'user_disabled', targetId, {
      target_principal_id: targetId,
    });
    return workspaceUserStateResponseSchema.parse({
      principal_id: targetId,
      status: 'disabled',
    });
  });
}

export async function acceptUserInvitation(
  pool: Pool,
  input: { token: string; passwordHash: string; displayName?: string },
): Promise<AcceptInviteResponse> {
  return transaction(pool, async (client) => {
    await lockAuthAdmin(client);
    const tokenHash = createHash('sha256')
      .update(input.token.trim())
      .digest('hex');
    const found = await client.query<AcceptInviteRow>(
      `SELECT id, workspace_id, login, display_name, project_id, project_role, expires_at, accepted_at, revoked_at
      FROM public.user_invitations
      WHERE token_hash = $1
      FOR UPDATE`,
      [tokenHash],
    );
    const invite = found.rows[0];
    if (
      invite === undefined ||
      invite.accepted_at !== null ||
      invite.revoked_at !== null ||
      new Date(invite.expires_at).getTime() <= Date.now()
    )
      throw new DomainError('validation_failed');
    // The login uniqueness index is global, so a password account in any
    // workspace blocks this invitation from creating a conflicting account.
    const existing = await client.query(
      `SELECT 1 FROM public.auth_accounts
      WHERE kind = 'password' AND revoked_at IS NULL
        AND lower(login) = lower($1)`,
      [invite.login],
    );
    if (existing.rowCount !== 0) throw new DomainError('invalid_transition');
    const displayName = input.displayName ?? invite.display_name;
    const principal = await client.query<{ id: string }>(
      `INSERT INTO public.principals (workspace_id, kind, display_name, status)
      VALUES ($1, 'human', $2, 'active')
      RETURNING id`,
      [invite.workspace_id, displayName],
    );
    const principalId = principal.rows[0]?.id;
    if (principalId === undefined) throw new DomainError('service_unavailable');
    await client.query(
      `INSERT INTO public.memberships (workspace_id, principal_id, role)
      VALUES ($1, $2, 'member')`,
      [invite.workspace_id, principalId],
    );
    await client.query(
      `INSERT INTO public.preferences (workspace_id, principal_id, locale, timezone, theme)
      VALUES ($1, $2, 'en', 'UTC', 'system')`,
      [invite.workspace_id, principalId],
    );
    await client.query(
      `INSERT INTO public.auth_accounts
        (workspace_id, principal_id, kind, login, secret_hash, version)
      VALUES ($1, $2, 'password', $3, $4, 1)`,
      [invite.workspace_id, principalId, invite.login, input.passwordHash],
    );
    if (invite.project_id !== null && invite.project_role !== null) {
      const project = await client.query(
        `SELECT id FROM public.projects
        WHERE workspace_id = $1 AND id = $2 FOR SHARE`,
        [invite.workspace_id, invite.project_id],
      );
      if (project.rowCount !== 1) throw new DomainError('not_found');
      const level = invite.project_role === 'viewer' ? 'read' : 'write';
      await client.query(
        `INSERT INTO public.project_access
          (workspace_id, project_id, principal_id, level, role, pull_enabled)
        VALUES ($1, $2, $3, $4, $5, false)`,
        [
          invite.workspace_id,
          invite.project_id,
          principalId,
          level,
          invite.project_role,
        ],
      );
    }
    await client.query(
      `UPDATE public.user_invitations
      SET accepted_at = clock_timestamp(), accepted_principal_id = $2
      WHERE id = $1`,
      [invite.id, principalId],
    );
    await client.query(
      `INSERT INTO public.activity_log (workspace_id, actor_id, subject_id, event, metadata)
      VALUES ($1, $2, $3, 'user_invitation_accepted', '{}'::jsonb)`,
      [invite.workspace_id, principalId, invite.id],
    );
    return acceptInviteResponseSchema.parse({
      principal: {
        id: principalId,
        workspace_id: invite.workspace_id,
        kind: 'human',
        display_name: displayName,
      },
      workspace_role: 'member',
    });
  });
}
