import { describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import {
  createAgentForOwner,
  getAgentForOwner,
  getProjectGrantForOwner,
  issueAgentTokenForOwner,
  listAgentsForOwner,
  revokeAgentTokenForOwner,
  revokeProjectGrantForOwner,
  setProjectGrantForOwner,
  type IssueAgentTokenForOwnerInput,
} from './agent-administration.js';
import { DomainError, type Actor } from './context.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000003';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000011';
const projectId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);

interface Credential {
  id: string;
  workspaceId: string;
  principalId: string;
  kind: 'password' | 'api_token';
  version: number;
  secretHash: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  label: string;
}

interface Principal {
  id: string;
  workspaceId: string;
  kind: 'human' | 'agent';
  displayName: string;
  status: 'active' | 'disabled';
  createdAt: Date;
}

interface Membership {
  workspaceId: string;
  principalId: string;
  role: 'owner' | 'member';
}

interface Session {
  sessionHash: string;
  workspaceId: string;
  principalId: string;
  credentialVersion: number;
  generation: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

interface Project {
  id: string;
  workspaceId: string;
  name: string;
}

interface Grant {
  workspaceId: string;
  projectId: string;
  principalId: string;
  level: 'read' | 'write';
  role: 'viewer' | 'contributor' | 'maintainer';
  pullEnabled: boolean;
  preset: 'planner' | 'worker' | 'reviewer' | null;
}

interface AuditEntry {
  workspaceId: string;
  actorId: string;
  event: string;
  subjectId: string;
  metadata: Record<string, unknown>;
}

interface State {
  credentials: Credential[];
  principals: Principal[];
  memberships: Membership[];
  sessions: Session[];
  projects: Project[];
  grants: Grant[];
  audit: AuditEntry[];
  nextId: number;
}

function seedState(): State {
  return {
    credentials: [
      {
        id: '00000000-0000-4000-8000-000000000006',
        workspaceId,
        principalId: ownerId,
        kind: 'password',
        version: 1,
        secretHash: 'c'.repeat(64),
        expiresAt: null,
        revokedAt: null,
        label: '',
      },
      {
        id: tokenId,
        workspaceId,
        principalId: agentId,
        kind: 'api_token',
        version: 1,
        secretHash: tokenHash,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        revokedAt: null,
        label: 'Fixture token',
      },
    ],
    principals: [
      {
        id: ownerId,
        workspaceId,
        kind: 'human',
        displayName: 'Fixture owner',
        status: 'active',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: agentId,
        workspaceId,
        kind: 'agent',
        displayName: 'Fixture agent',
        status: 'active',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ],
    memberships: [
      { workspaceId, principalId: ownerId, role: 'owner' },
      { workspaceId, principalId: agentId, role: 'member' },
    ],
    sessions: [
      {
        sessionHash,
        workspaceId,
        principalId: ownerId,
        credentialVersion: 1,
        generation: '1',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        revokedAt: null,
      },
    ],
    projects: [{ id: projectId, workspaceId, name: 'Fixture project' }],
    grants: [],
    audit: [],
    nextId: 7,
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function projectRow(project: Project): Record<string, unknown> {
  return {
    id: project.id,
    workspace_id: project.workspaceId,
    name: project.name,
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    status: 'active',
    version: 1,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
  };
}

function route(
  state: State,
  sql: string,
  params: readonly unknown[],
): { rows: Record<string, unknown>[]; rowCount: number } {
  const empty = { rows: [], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;

  if (
    sql.includes('FROM public.principals AS p JOIN public.memberships AS m') &&
    sql.includes('FOR SHARE OF p, m')
  ) {
    const principal = state.principals.find(
      (row) =>
        row.workspaceId === params[0] &&
        row.id === params[1] &&
        row.kind === 'human' &&
        row.status === 'active',
    );
    const membership = state.memberships.find(
      (row) =>
        row.workspaceId === params[0] &&
        row.principalId === params[1] &&
        row.role === 'owner',
    );
    if (principal === undefined || membership === undefined) return empty;
    return {
      rows: [
        {
          kind: principal.kind,
          status: principal.status,
          role: membership.role,
        },
      ],
      rowCount: 1,
    };
  }

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE workspace_id = $1 AND principal_id = $2 AND kind = 'password' AND version = $3",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === params[2] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('SELECT kind, status FROM public.principals')) {
    const row = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return row === undefined
      ? empty
      : { rows: [{ kind: row.kind, status: row.status }], rowCount: 1 };
  }

  if (sql.includes('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    return row === undefined
      ? empty
      : { rows: [{ role: row.role }], rowCount: 1 };
  }

  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.credentialVersion === params[3] &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? empty
      : { rows: [{ session_hash: row.sessionHash }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    const row = state.sessions.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.credentialVersion === params[2] &&
        entry.sessionHash === params[3] &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: 'x' }], rowCount: 1 };
  }

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL AND expires_at > clock_timestamp()",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.principals')) {
    const id = `00000000-0000-4000-8000-00000000000${state.nextId++}`;
    state.principals.push({
      id,
      workspaceId: params[0] as string,
      kind: 'agent',
      displayName: params[1] as string,
      status: 'active',
      createdAt: new Date('2026-01-03T00:00:00.000Z'),
    });
    return { rows: [{ id }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.memberships')) {
    state.memberships.push({
      workspaceId: params[0] as string,
      principalId: params[1] as string,
      role: 'member',
    });
    return empty;
  }

  if (sql.includes('INSERT INTO public.preferences')) return empty;

  if (sql.includes('INSERT INTO public.activity_log')) {
    state.audit.push({
      workspaceId: params[0] as string,
      actorId: params[1] as string,
      event: params[2] as string,
      subjectId: params[3] as string,
      metadata: JSON.parse(params[4] as string) as Record<string, unknown>,
    });
    return empty;
  }

  if (
    sql.includes('SELECT p.id, p.display_name, p.status, p.created_at') &&
    sql.includes('ORDER BY p.created_at ASC, p.id ASC')
  ) {
    const rows = state.principals
      .filter(
        (principal) =>
          principal.workspaceId === params[0] && principal.kind === 'agent',
      )
      .map((principal) => ({
        id: principal.id,
        display_name: principal.displayName,
        status: principal.status,
        created_at: principal.createdAt,
      }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT p.id, p.display_name, p.status, p.created_at')) {
    const row = state.principals.find(
      (principal) =>
        principal.workspaceId === params[0] &&
        principal.id === params[1] &&
        principal.kind === 'agent',
    );
    return row === undefined
      ? empty
      : {
          rows: [
            {
              id: row.id,
              display_name: row.displayName,
              status: row.status,
              created_at: row.createdAt,
            },
          ],
          rowCount: 1,
        };
  }

  if (
    sql.includes(
      'SELECT id, principal_id, label, expires_at, revoked_at, created_at',
    )
  ) {
    const rows = state.credentials
      .filter(
        (entry) =>
          entry.workspaceId === params[0] &&
          entry.principalId === params[1] &&
          entry.kind === 'api_token',
      )
      .map((entry) => ({
        id: entry.id,
        principal_id: entry.principalId,
        label: entry.label,
        expires_at: entry.expiresAt,
        revoked_at: entry.revokedAt,
        created_at: new Date('2026-01-02T00:00:00.000Z'),
      }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT a.project_id, p.name AS project_name')) {
    const rows = state.grants
      .filter(
        (grant) =>
          grant.workspaceId === params[0] && grant.principalId === params[1],
      )
      .map((grant) => {
        const project = state.projects.find(
          (entry) => entry.id === grant.projectId,
        );
        return {
          project_id: grant.projectId,
          project_name: project?.name ?? '',
          level: grant.level,
          pull_enabled: grant.pullEnabled,
        };
      });
    return { rows, rowCount: rows.length };
  }

  if (
    sql.includes(
      'SELECT p.id FROM public.principals AS p JOIN public.memberships AS m',
    ) &&
    sql.includes("AND p.status = 'active'")
  ) {
    const row = state.principals.find(
      (principal) =>
        principal.workspaceId === params[0] &&
        principal.id === params[1] &&
        principal.kind === 'agent' &&
        principal.status === 'active',
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.auth_accounts')) {
    const id = `00000000-0000-4000-8000-00000000000${state.nextId++}`;
    state.credentials.push({
      id,
      workspaceId: params[0] as string,
      principalId: params[1] as string,
      kind: 'api_token',
      version: 1,
      secretHash: params[2] as string,
      expiresAt: params[4] as Date,
      revokedAt: null,
      label: params[3] as string,
    });
    return {
      rows: [{ id, created_at: new Date('2026-01-03T00:00:00.000Z') }],
      rowCount: 1,
    };
  }

  if (sql.includes('UPDATE public.auth_accounts SET revoked_at = now()')) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.kind === 'api_token' &&
        entry.revokedAt === null,
    );
    if (row === undefined) return empty;
    row.revokedAt = new Date();
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('FROM public.projects AS p') && sql.includes('FOR UPDATE')) {
    const row = state.projects.find(
      (project) =>
        project.workspaceId === params[0] && project.id === params[1],
    );
    return row === undefined ? empty : { rows: [projectRow(row)], rowCount: 1 };
  }

  if (sql.includes('FROM public.projects AS p')) {
    const row = state.projects.find(
      (project) =>
        project.workspaceId === params[0] && project.id === params[1],
    );
    return row === undefined ? empty : { rows: [projectRow(row)], rowCount: 1 };
  }

  if (
    sql.includes('SELECT level') &&
    sql.includes('FROM public.project_access') &&
    sql.includes('FOR UPDATE')
  ) {
    const row = state.grants.find(
      (grant) =>
        grant.workspaceId === params[0] &&
        grant.projectId === params[1] &&
        grant.principalId === params[2],
    );
    return row === undefined
      ? empty
      : {
          rows: [
            {
              level: row.level,
              pull_enabled: row.pullEnabled,
              preset: row.preset,
            },
          ],
          rowCount: 1,
        };
  }

  if (
    sql.includes('SELECT level, pull_enabled, preset') &&
    sql.includes('FROM public.project_access')
  ) {
    const row = state.grants.find(
      (grant) =>
        grant.workspaceId === params[0] &&
        grant.projectId === params[1] &&
        grant.principalId === params[2],
    );
    return row === undefined
      ? empty
      : {
          rows: [
            {
              level: row.level,
              pull_enabled: row.pullEnabled,
              preset: row.preset,
            },
          ],
          rowCount: 1,
        };
  }

  if (sql.includes('INSERT INTO public.project_access')) {
    const existing = state.grants.find(
      (grant) =>
        grant.projectId === params[1] && grant.principalId === params[2],
    );
    if (existing === undefined) {
      state.grants.push({
        workspaceId: params[0] as string,
        projectId: params[1] as string,
        principalId: params[2] as string,
        level: params[3] as 'read' | 'write',
        role: params[4] as 'viewer' | 'contributor' | 'maintainer',
        pullEnabled: params[5] as boolean,
        preset: (params[6] as 'planner' | 'worker' | 'reviewer' | null) ?? null,
      });
    } else {
      existing.level = params[3] as 'read' | 'write';
      existing.role = params[4] as 'viewer' | 'contributor' | 'maintainer';
      existing.pullEnabled = params[5] as boolean;
      existing.preset =
        (params[6] as 'planner' | 'worker' | 'reviewer' | null) ?? null;
    }
    return empty;
  }

  if (sql.includes('DELETE FROM public.project_access')) {
    const index = state.grants.findIndex(
      (grant) =>
        grant.workspaceId === params[0] &&
        grant.projectId === params[1] &&
        grant.principalId === params[2],
    );
    if (index === -1) return empty;
    state.grants.splice(index, 1);
    return { rows: [], rowCount: 1 };
  }

  throw new Error(`Unrouted SQL: ${sql}`);
}

class FakeClient {
  constructor(private readonly state: State) {}
  async query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    return route(this.state, normalize(sql), params ?? []);
  }
  release(): void {}
  on(): void {}
  off(): void {}
}

function fakePool(state: State): Pool {
  return {
    connect: async () => new FakeClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const ownerSession: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

const agentBearer: Actor = {
  workspaceId,
  principalId: agentId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

describe('owner agent administration', () => {
  it('lists agents for a live owner session', async () => {
    const state = seedState();
    const result = await listAgentsForOwner(fakePool(state), ownerSession);
    expect(result.agents).toHaveLength(1);
    expect(result.agents[0]).toMatchObject({
      id: agentId,
      name: 'Fixture agent',
    });
  });

  it('refuses an API-token principal even when it holds a valid credential', async () => {
    const state = seedState();
    await expect(
      listAgentsForOwner(fakePool(state), agentBearer),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses a session owner from another workspace', async () => {
    const state = seedState();
    const foreign: Actor = {
      workspaceId: otherWorkspaceId,
      principalId: ownerId,
      proof: {
        kind: 'session',
        credentialVersion: 1,
        sessionHash,
        generation: '1',
      },
    };
    await expect(
      listAgentsForOwner(fakePool(state), foreign),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('creates an agent without issuing a token and attributes the audit to the owner', async () => {
    const state = seedState();
    const result = await createAgentForOwner(
      fakePool(state),
      ownerSession,
      'New agent',
    );
    expect(result.agent.name).toBe('New agent');
    expect(state.credentials).toHaveLength(2);
    expect(state.audit).toEqual([
      expect.objectContaining({
        actorId: ownerId,
        event: 'agent_created',
        subjectId: result.agent.id,
      }),
    ]);
  });

  it('issues a token with only the hash persisted and audit attributed to the owner', async () => {
    const state = seedState();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    const input: IssueAgentTokenForOwnerInput = {
      agentId,
      tokenHash,
      label: 'Browser token',
      expiresAt,
    };
    const result = await issueAgentTokenForOwner(
      fakePool(state),
      ownerSession,
      input,
    );
    expect(result.token).toMatchObject({
      agentId,
      label: 'Browser token',
      revokedAt: null,
    });
    const stored = state.credentials.find(
      (entry) => entry.id === result.token.id,
    );
    expect(stored?.secretHash).toBe(tokenHash);
    expect(state.audit).toContainEqual(
      expect.objectContaining({
        actorId: ownerId,
        event: 'agent_token_issued',
        subjectId: result.token.id,
      }),
    );
  });

  it('revokes a token immediately and reports an already-revoked token as unchanged', async () => {
    const state = seedState();
    const first = await revokeAgentTokenForOwner(
      fakePool(state),
      ownerSession,
      agentId,
      tokenId,
    );
    expect(first).toEqual({ tokenId, revoked: true });
    expect(
      state.credentials.find((entry) => entry.id === tokenId)?.revokedAt,
    ).toBeInstanceOf(Date);
    const second = await revokeAgentTokenForOwner(
      fakePool(state),
      ownerSession,
      agentId,
      tokenId,
    );
    expect(second).toEqual({ tokenId, revoked: false });
  });

  it('grants read and write access inside the owner transaction', async () => {
    const state = seedState();
    const read = await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'read',
      pullEnabled: false,
    });
    expect(read.changed).toBe(true);
    expect(read.grant).toMatchObject({
      projectId,
      projectName: 'Fixture project',
      level: 'read',
      pullEnabled: false,
    });
    expect(state.audit).toContainEqual(
      expect.objectContaining({
        actorId: ownerId,
        event: 'project_access_granted',
        subjectId: projectId,
      }),
    );
    const unchanged = await setProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      { projectId, agentId, level: 'read', pullEnabled: false },
    );
    expect(unchanged.changed).toBe(false);
    const write = await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: true,
    });
    expect(write.changed).toBe(true);
    expect(write.grant.pullEnabled).toBe(true);
  });

  it('rejects pull access without write before touching the database', async () => {
    const state = seedState();
    await expect(
      setProjectGrantForOwner(fakePool(state), ownerSession, {
        projectId,
        agentId,
        level: 'read',
        pullEnabled: true,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(state.grants).toHaveLength(0);
  });

  it('preserves a stored preset when an older caller omits it', async () => {
    const state = seedState();
    const granted = await setProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      {
        projectId,
        agentId,
        level: 'write',
        pullEnabled: false,
        preset: 'worker',
      },
    );
    expect(granted.changed).toBe(true);
    expect(state.grants[0]?.preset).toBe('worker');

    // An older owner client or CLI submits the pre-preset shape: omitted.
    const omitted = await setProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      { projectId, agentId, level: 'write', pullEnabled: true },
    );
    expect(omitted.changed).toBe(true);
    expect(state.grants[0]?.preset).toBe('worker');

    // A dormant restricted preset survives a read downgrade.
    const downgraded = await setProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      { projectId, agentId, level: 'read', pullEnabled: false },
    );
    expect(downgraded.changed).toBe(true);
    expect(state.grants[0]).toMatchObject({ level: 'read', preset: 'worker' });

    // A dormant preset is retained for restoration, but only the read
    // capability is currently reachable while the grant is read-level.
    const dormant = await getProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      projectId,
      agentId,
    );
    expect(dormant.grant).toMatchObject({
      level: 'read',
      preset: 'worker',
      capabilities: ['read'],
    });
  });

  it('clears a preset only when the owner explicitly sends null', async () => {
    const state = seedState();
    await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
      preset: 'planner',
    });
    const cleared = await setProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      { projectId, agentId, level: 'write', pullEnabled: false, preset: null },
    );
    expect(cleared.changed).toBe(true);
    expect(state.grants[0]?.preset).toBeNull();
  });

  it('defaults a new grant to the legacy NULL preset and rejects an unknown one', async () => {
    const fresh = seedState();
    await setProjectGrantForOwner(fakePool(fresh), ownerSession, {
      projectId,
      agentId,
      level: 'read',
      pullEnabled: false,
    });
    expect(fresh.grants[0]?.preset).toBeNull();

    const bad = seedState();
    await expect(
      setProjectGrantForOwner(fakePool(bad), ownerSession, {
        projectId,
        agentId,
        level: 'write',
        pullEnabled: false,
        preset: 'owner' as never,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(bad.grants).toHaveLength(0);
  });

  it('revokes a grant and keeps an absent grant idempotent', async () => {
    const state = seedState();
    await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
    });
    const revoked = await revokeProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      projectId,
      agentId,
    );
    expect(revoked).toEqual({ projectId, agentId, revoked: true });
    expect(state.grants).toHaveLength(0);
    const again = await revokeProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      projectId,
      agentId,
    );
    expect(again.revoked).toBe(false);
  });

  it('returns not_found for an unknown agent', async () => {
    const state = seedState();
    await expect(
      getAgentForOwner(
        fakePool(state),
        ownerSession,
        '00000000-0000-4000-8000-000000000099',
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('does not let an API-token principal administer a grant', async () => {
    const state = seedState();
    await expect(
      setProjectGrantForOwner(fakePool(state), agentBearer, {
        projectId,
        agentId,
        level: 'read',
        pullEnabled: false,
      }),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it('reads an explicit grant preset and its capability set for the owner', async () => {
    const state = seedState();
    await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
      preset: 'worker',
    });
    const read = await getProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      projectId,
      agentId,
    );
    expect(read.grant).toMatchObject({
      projectId,
      projectName: 'Fixture project',
      level: 'write',
      pullEnabled: false,
      preset: 'worker',
    });
    expect(read.grant.capabilities).toEqual([
      'read',
      'reference',
      'collaborate',
      'execute',
    ]);
  });

  it('reports a legacy NULL grant with the full legacy capability set', async () => {
    const state = seedState();
    await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
    });
    const read = await getProjectGrantForOwner(
      fakePool(state),
      ownerSession,
      projectId,
      agentId,
    );
    expect(read.grant.preset).toBeNull();
    expect(read.grant.capabilities).toEqual([
      'read',
      'plan',
      'reference',
      'collaborate',
      'execute',
      'propose',
      'maintain',
    ]);
  });

  it('returns not_found for an agent without a grant and fails closed on an unknown preset', async () => {
    const absent = seedState();
    await expect(
      getProjectGrantForOwner(
        fakePool(absent),
        ownerSession,
        projectId,
        agentId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });

    const corrupt = seedState();
    corrupt.grants.push({
      workspaceId,
      projectId,
      principalId: agentId,
      level: 'write',
      role: 'contributor',
      pullEnabled: false,
      preset: 'bogus' as never,
    });
    await expect(
      getProjectGrantForOwner(
        fakePool(corrupt),
        ownerSession,
        projectId,
        agentId,
      ),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });

  it('refuses to expose a grant to an API-token principal', async () => {
    const state = seedState();
    await setProjectGrantForOwner(fakePool(state), ownerSession, {
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
      preset: 'worker',
    });
    await expect(
      getProjectGrantForOwner(fakePool(state), agentBearer, projectId, agentId),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});
