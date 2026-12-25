import type { PoolClient } from 'pg';
import {
  projectMemberGrantSchema,
  projectMemberListResponseSchema,
  projectMemberRevokeResponseSchema,
  projectMemberSchema,
  type ProjectMember,
  type ProjectMemberListResponse,
  type ProjectMemberRevokeResponse,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  DomainError,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { audit, parsed } from './core.js';

type ProjectAccessRow = {
  level: 'read' | 'write';
  role: 'viewer' | 'contributor' | 'maintainer';
  pull_enabled: boolean;
};

type TargetPrincipalRow = {
  kind: string;
  status: string;
  display_name: string;
  workspace_role: string;
};

async function targetPrincipal(
  client: PoolClient,
  workspaceId: string,
  principalId: string,
): Promise<TargetPrincipalRow> {
  const result = await client.query<TargetPrincipalRow>(
    `SELECT p.kind, p.status, p.display_name, m.role AS workspace_role
     FROM public.principals AS p
     JOIN public.memberships AS m ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
     WHERE p.workspace_id = $1 AND p.id = $2
     FOR SHARE OF p, m`,
    [workspaceId, principalId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new DomainError('not_found');
  if (row.kind !== 'human' || row.workspace_role !== 'member')
    throw new DomainError('validation_failed');
  return row;
}

export async function listProjectMembers(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
): Promise<ProjectMemberListResponse> {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      false,
      'member.list',
    );
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    const scope = [current.workspaceId, projectId];
    const members = await client.query<{
      principal_id: string;
      display_name: string;
      status: string;
      role: string;
    }>(
      `SELECT p.id AS principal_id, p.display_name, p.status, a.role
       FROM public.project_access AS a
       JOIN public.principals AS p ON p.workspace_id = a.workspace_id AND p.id = a.principal_id
       JOIN public.memberships AS m ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id
       WHERE a.workspace_id = $1 AND a.project_id = $2 AND p.kind = 'human' AND m.role = 'member'
       ORDER BY lower(p.display_name) ASC, p.id ASC`,
      scope,
    );
    const available = await client.query<{
      principal_id: string;
      display_name: string;
    }>(
      `SELECT p.id AS principal_id, p.display_name
       FROM public.principals AS p
       JOIN public.memberships AS m ON m.workspace_id = p.workspace_id AND m.principal_id = p.id
       WHERE p.workspace_id = $1 AND p.kind = 'human' AND p.status = 'active' AND m.role = 'member'
         AND NOT EXISTS (
           SELECT 1 FROM public.project_access AS a
           WHERE a.workspace_id = p.workspace_id AND a.project_id = $2 AND a.principal_id = p.id
         )
       ORDER BY lower(p.display_name) ASC, p.id ASC`,
      scope,
    );
    return projectMemberListResponseSchema.parse({
      members: members.rows,
      available_humans: available.rows,
      returned: members.rows.length,
    });
  });
}

export async function setProjectMemberRole(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedPrincipalId: string,
  suppliedInput: unknown,
): Promise<ProjectMember> {
  const projectId = uuid(suppliedProjectId);
  const principalId = uuid(suppliedPrincipalId);
  const input = parsed(projectMemberGrantSchema, suppliedInput);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      true,
      'member.grant',
    );
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    const row = await targetPrincipal(client, current.workspaceId, principalId);
    if (row.status !== 'active') throw new DomainError('not_found');
    const level = input.role === 'viewer' ? 'read' : 'write';
    const existing = await client.query<ProjectAccessRow>(
      `SELECT level, role, pull_enabled FROM public.project_access
       WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3 FOR UPDATE`,
      [current.workspaceId, projectId, principalId],
    );
    const before = existing.rows[0] ?? null;
    await client.query(
      `INSERT INTO public.project_access (workspace_id, project_id, principal_id, level, role, pull_enabled, preset)
       VALUES ($1, $2, $3, $4, $5, false, NULL)
       ON CONFLICT (project_id, principal_id) DO UPDATE
       SET level = EXCLUDED.level, role = EXCLUDED.role, pull_enabled = EXCLUDED.pull_enabled, preset = NULL`,
      [current.workspaceId, projectId, principalId, level, input.role],
    );
    if (
      before === null ||
      before.level !== level ||
      before.role !== input.role ||
      before.pull_enabled
    ) {
      await audit(client, current, 'project_member_granted', projectId, {
        target_principal_id: principalId,
        before,
        after: { level, role: input.role },
      });
    }
    return projectMemberSchema.parse({
      principal_id: principalId,
      display_name: row.display_name,
      status: row.status,
      role: input.role,
    });
  });
}

export async function removeProjectMember(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedPrincipalId: string,
): Promise<ProjectMemberRevokeResponse> {
  const projectId = uuid(suppliedProjectId);
  const principalId = uuid(suppliedPrincipalId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'maintain',
      true,
      'member.revoke',
    );
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    await targetPrincipal(client, current.workspaceId, principalId);
    const existing = await client.query<ProjectAccessRow>(
      `SELECT level, role, pull_enabled FROM public.project_access
       WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3 FOR UPDATE`,
      [current.workspaceId, projectId, principalId],
    );
    const before = existing.rows[0];
    if (before === undefined) {
      return projectMemberRevokeResponseSchema.parse({
        project_id: projectId,
        principal_id: principalId,
        revoked: false,
      });
    }
    await client.query(
      `DELETE FROM public.project_access
       WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3`,
      [current.workspaceId, projectId, principalId],
    );
    await audit(client, current, 'project_member_revoked', projectId, {
      target_principal_id: principalId,
      before,
    });
    return projectMemberRevokeResponseSchema.parse({
      project_id: projectId,
      principal_id: principalId,
      revoked: true,
    });
  });
}
