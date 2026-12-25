import {
  createAgentPrincipalInTransaction,
  getAgentDetailInTransaction,
  issueAgentTokenInTransaction,
  listAgentsInTransaction,
  lockAuthAdmin,
  revokeAgentTokenInTransaction,
  type AgentDetail,
  type AgentGrantMetadata,
  type AgentSummary,
  type AgentTokenMetadata,
  type AuthAdminScope,
} from '@arkebraid/db';
import {
  agentCapabilitiesForPreset,
  agentGrantLevelSchema,
  agentNameSchema,
  agentTokenLabelSchema,
  isAgentPreset,
  type AgentCapability,
  type AgentPreset,
} from '@arkebraid/contracts';
import {
  DomainError,
  asActor,
  authorizedProject,
  exactKeys,
  grantAuditState,
  uuid,
  type Actor,
  type Pool,
  type ProjectRole,
} from './context.js';
import { audit, parsed } from './core.js';

export interface IssueAgentTokenForOwnerInput {
  readonly [key: string]: unknown;
  readonly agentId: string;
  readonly tokenHash: string;
  readonly label: string;
  readonly expiresAt: Date;
}

export interface ProjectGrantForOwnerInput {
  readonly [key: string]: unknown;
  readonly projectId: string;
  readonly agentId: string;
  readonly level: 'read' | 'write';
  readonly pullEnabled: boolean;
  /**
   * Omitted preserves the stored preset (legacy when the grant has none);
   * an explicit null is the owner's authorized clear. A null is allowed on a
   * read grant so a dormant preset survives a downgrade.
   */
  readonly preset?: AgentPreset | null;
}

/**
 * Explicit owner read of one agent's grant including its stored preset and
 * the capability set it currently grants. Distinct from the legacy grant
 * metadata shape, which never carries a preset.
 */
export interface AgentGrantCapabilities {
  readonly projectId: string;
  readonly projectName: string;
  readonly level: 'read' | 'write';
  readonly pullEnabled: boolean;
  readonly preset: AgentPreset | null;
  readonly capabilities: AgentCapability[];
}

function ownerScope(actor: Actor): AuthAdminScope {
  return {
    workspaceId: actor.workspaceId,
    ownerPrincipalId: actor.principalId,
  };
}

function requireOwnerSession(
  owner: boolean,
  proofKind: Actor['proof']['kind'],
): void {
  // The browser flow is limited to a live human owner session. API-token
  // principals never administer agents, even when they hold project access.
  if (!owner || proofKind !== 'session') throw new DomainError('forbidden');
}

function mapAuthError(error: unknown): DomainError {
  if (error instanceof DomainError) return error;
  const message = error instanceof Error ? error.message : '';
  if (message === 'agent name already exists') {
    return new DomainError('validation_failed');
  }
  if (
    message === 'name must not be empty' ||
    message === 'name is too long' ||
    message === 'label is too long' ||
    message.startsWith('tokenHash must be') ||
    message.startsWith('expiresAt must be')
  ) {
    return new DomainError('validation_failed');
  }
  if (message === 'agent principal is not available') {
    return new DomainError('not_found');
  }
  if (message === 'owner is not available') {
    return new DomainError('forbidden');
  }
  return new DomainError('service_unavailable');
}

async function call<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw mapAuthError(error);
  }
}

export async function listAgentsForOwner(
  pool: Pool,
  actor: Actor,
): Promise<{ agents: AgentSummary[] }> {
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await lockAuthAdmin(client);
    const agents = await call(() =>
      listAgentsInTransaction(client, ownerScope(current)),
    );
    return { agents };
  });
}

export async function getAgentForOwner(
  pool: Pool,
  actor: Actor,
  agentId: string,
): Promise<{ detail: AgentDetail }> {
  const id = uuid(agentId);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await lockAuthAdmin(client);
    const detail = await call(() =>
      getAgentDetailInTransaction(client, ownerScope(current), id),
    );
    if (detail === null) throw new DomainError('not_found');
    return { detail };
  });
}

export async function createAgentForOwner(
  pool: Pool,
  actor: Actor,
  name: string,
): Promise<{ agent: AgentSummary }> {
  const validated = parsed(agentNameSchema, name);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await lockAuthAdmin(client);
    const principalId = await call(() =>
      createAgentPrincipalInTransaction(client, ownerScope(current), validated),
    );
    const detail = await call(() =>
      getAgentDetailInTransaction(client, ownerScope(current), principalId),
    );
    if (detail === null) throw new DomainError('service_unavailable');
    return { agent: detail.agent };
  });
}

export async function issueAgentTokenForOwner(
  pool: Pool,
  actor: Actor,
  input: IssueAgentTokenForOwnerInput,
): Promise<{ token: AgentTokenMetadata }> {
  if (!exactKeys(input, ['agentId', 'tokenHash', 'label', 'expiresAt'])) {
    throw new DomainError('validation_failed');
  }
  const agentId = uuid(input.agentId);
  const label = parsed(agentTokenLabelSchema, input.label);
  if (
    typeof input.tokenHash !== 'string' ||
    !(input.expiresAt instanceof Date) ||
    Number.isNaN(input.expiresAt.getTime())
  ) {
    throw new DomainError('validation_failed');
  }
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await lockAuthAdmin(client);
    const result = await call(() =>
      issueAgentTokenInTransaction(client, ownerScope(current), {
        principalId: agentId,
        tokenHash: input.tokenHash,
        label,
        expiresAt: input.expiresAt,
      }),
    );
    return {
      token: {
        id: result.tokenId,
        agentId: result.principalId,
        label,
        expiresAt: result.expiresAt,
        revokedAt: null,
        createdAt: result.createdAt,
      },
    };
  });
}

export async function revokeAgentTokenForOwner(
  pool: Pool,
  actor: Actor,
  agentId: string,
  tokenId: string,
): Promise<{ tokenId: string; revoked: boolean }> {
  const agent = uuid(agentId);
  const token = uuid(tokenId);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await lockAuthAdmin(client);
    const detail = await call(() =>
      getAgentDetailInTransaction(client, ownerScope(current), agent),
    );
    if (detail === null) throw new DomainError('not_found');
    const metadata = detail.tokens.find((entry) => entry.id === token);
    if (metadata === undefined) throw new DomainError('not_found');
    if (metadata.revokedAt !== null) {
      return { tokenId: token, revoked: false };
    }
    const revoked = await call(() =>
      revokeAgentTokenInTransaction(client, ownerScope(current), token),
    );
    return { tokenId: token, revoked };
  });
}

/**
 * Explicit owner-session read of one agent's grant. Returns `not_found` when
 * the agent holds no grant on the project, so an owner client can tell a new
 * grant from an existing one without guessing. A persisted preset that is not
 * a known preset fails closed (`service_unavailable`) instead of being
 * displayed as legacy.
 */
export async function getProjectGrantForOwner(
  pool: Pool,
  actor: Actor,
  projectId: string,
  agentId: string,
): Promise<{ grant: AgentGrantCapabilities }> {
  const projectUuid = uuid(projectId);
  const agent = uuid(agentId);
  return asActor(pool, actor, projectUuid, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectUuid,
      'read',
    );
    const detail = await call(() =>
      getAgentDetailInTransaction(client, ownerScope(current), agent),
    );
    if (detail === null) throw new DomainError('not_found');
    const existing = await client.query<{
      level: string;
      pull_enabled: boolean;
      preset: string | null;
    }>(
      `SELECT level, pull_enabled, preset
         FROM public.project_access
        WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3`,
      [current.workspaceId, projectUuid, agent],
    );
    const row = existing.rows[0];
    if (row === undefined) throw new DomainError('not_found');
    const level = parsed(agentGrantLevelSchema, row.level);
    const preset: AgentPreset | null =
      row.preset === null
        ? null
        : isAgentPreset(row.preset)
          ? row.preset
          : (() => {
              throw new DomainError('service_unavailable');
            })();
    // A read grant leaves a stored preset dormant: only the read capability is
    // currently reachable, and the preset is retained so an owner can restore
    // it with a later write upgrade. The preset never overrides the existing
    // pull, task, human or lifecycle checks.
    const capabilities: AgentCapability[] =
      level === 'read' ? ['read'] : agentCapabilitiesForPreset(preset);
    return {
      grant: {
        projectId: projectUuid,
        projectName: project.name,
        level,
        pullEnabled: row.pull_enabled,
        preset,
        capabilities,
      },
    };
  });
}

export async function setProjectGrantForOwner(
  pool: Pool,
  actor: Actor,
  input: ProjectGrantForOwnerInput,
): Promise<{ grant: AgentGrantMetadata; changed: boolean }> {
  if (
    !exactKeys(input, [
      'projectId',
      'agentId',
      'level',
      'pullEnabled',
      'preset',
    ])
  ) {
    throw new DomainError('validation_failed');
  }
  const projectId = uuid(input.projectId);
  const agentId = uuid(input.agentId);
  const level = parsed(agentGrantLevelSchema, input.level);
  if (typeof input.pullEnabled !== 'boolean') {
    throw new DomainError('validation_failed');
  }
  if (
    input.preset !== undefined &&
    input.preset !== null &&
    !isAgentPreset(input.preset)
  ) {
    throw new DomainError('validation_failed');
  }
  const pullEnabled = input.pullEnabled;
  if (pullEnabled && level !== 'write') {
    throw new DomainError('validation_failed');
  }
  const role: ProjectRole = level === 'write' ? 'contributor' : 'viewer';
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'read',
      true,
    );
    const detail = await call(() =>
      getAgentDetailInTransaction(client, ownerScope(current), agentId),
    );
    if (detail === null) throw new DomainError('not_found');

    const existing = await client.query<{
      level: string;
      pull_enabled: boolean;
      preset: string | null;
    }>(
      `SELECT level, pull_enabled, preset
         FROM public.project_access
        WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3
        FOR UPDATE`,
      [current.workspaceId, projectId, agentId],
    );
    const before = existing.rows[0] ?? null;
    // Omitted keeps the stored preset; an explicit null clears it. A new
    // grant with no preset stays legacy-equivalent.
    const preset =
      input.preset === undefined ? (before?.preset ?? null) : input.preset;
    const after = { level, pull_enabled: pullEnabled, preset };
    const grant: AgentGrantMetadata = {
      projectId,
      projectName: project.name,
      level,
      pullEnabled,
    };
    if (
      before !== null &&
      before.level === level &&
      before.pull_enabled === pullEnabled &&
      before.preset === preset
    ) {
      return { grant, changed: false };
    }

    await client.query(
      `INSERT INTO public.project_access
         (workspace_id, project_id, principal_id, level, role, pull_enabled, preset)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (project_id, principal_id)
       DO UPDATE SET level = EXCLUDED.level, role = EXCLUDED.role, pull_enabled = EXCLUDED.pull_enabled, preset = EXCLUDED.preset`,
      [
        current.workspaceId,
        projectId,
        agentId,
        level,
        role,
        pullEnabled,
        preset,
      ],
    );
    await audit(client, current, 'project_access_granted', projectId, {
      target_principal_id: agentId,
      before: grantAuditState(before),
      after: grantAuditState(after),
    });
    return { grant, changed: true };
  });
}

export async function revokeProjectGrantForOwner(
  pool: Pool,
  actor: Actor,
  projectId: string,
  agentId: string,
): Promise<{ projectId: string; agentId: string; revoked: boolean }> {
  const projectUuid = uuid(projectId);
  const agent = uuid(agentId);
  return asActor(pool, actor, projectUuid, async (client, current, owner) => {
    requireOwnerSession(owner, current.proof.kind);
    await authorizedProject(client, current, owner, projectUuid, 'read', true);

    const existing = await client.query<{
      level: string;
      pull_enabled: boolean;
      preset: string | null;
    }>(
      `SELECT level, pull_enabled, preset
         FROM public.project_access
        WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3
        FOR UPDATE`,
      [current.workspaceId, projectUuid, agent],
    );
    const before = existing.rows[0] ?? null;
    if (before === null) {
      return { projectId: projectUuid, agentId: agent, revoked: false };
    }

    await client.query(
      `DELETE FROM public.project_access
        WHERE workspace_id = $1 AND project_id = $2 AND principal_id = $3`,
      [current.workspaceId, projectUuid, agent],
    );
    await audit(client, current, 'project_access_revoked', projectUuid, {
      target_principal_id: agent,
      before: grantAuditState(before),
      after: null,
    });
    return { projectId: projectUuid, agentId: agent, revoked: true };
  });
}
