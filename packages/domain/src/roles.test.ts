import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { ProjectExport } from '@arkebraid/contracts';
import {
  DomainError,
  fenceActor,
  transaction,
  type Actor,
  type Pool,
} from './context.js';
import { createProject, createTask } from './core.js';
import { authorizeProject, getProject, updateProject } from './index.js';
import { transitionProject } from './project-lifecycle.js';
import { createProjectLabel } from './labels.js';
import {
  listProjectMembers,
  removeProjectMember,
  setProjectMemberRole,
} from './project-members.js';
import { createWebhook } from './webhooks.js';
import { recoverTask } from './execution.js';
import { importProjectCreate } from './portability-import.js';
import { listAgentsForOwner } from './agent-administration.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerPrincipalId = '00000000-0000-4000-8000-000000000002';
const memberPrincipalId = '00000000-0000-4000-8000-000000000010';
const disabledPrincipalId = '00000000-0000-4000-8000-000000000011';
const nonMemberPrincipalId = '00000000-0000-4000-8000-000000000012';
const targetPrincipalId = '00000000-0000-4000-8000-000000000013';
const agentPrincipalId = '00000000-0000-4000-8000-000000000014';
const projectId = '00000000-0000-4000-8000-000000000020';
const taskId = '00000000-0000-4000-8000-000000000030';
const labelId = '00000000-0000-4000-8000-000000000040';
const missingPrincipalId = '00000000-0000-4000-8000-0000000000ff';
const humanSessionHash = 'a'.repeat(64);
const disabledSessionHash = 'd'.repeat(64);
const tokenHash = 'b'.repeat(64);
const iso = '2026-01-01T00:00:00.000Z';

interface CredentialRow {
  id: string;
  workspaceId: string;
  principalId: string;
  kind: 'password' | 'api_token';
  version: number;
  secretHash: string;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

interface PrincipalRow {
  id: string;
  workspaceId: string;
  kind: 'human' | 'agent';
  status: 'active' | 'disabled';
  displayName: string;
}

interface MembershipRow {
  workspaceId: string;
  principalId: string;
  role: 'owner' | 'member';
}

interface SessionRow {
  sessionHash: string;
  workspaceId: string;
  principalId: string;
  credentialVersion: number;
  generation: string;
  revokedAt: Date | null;
  expiresAt: Date;
}

interface ProjectAccessRow {
  workspaceId: string;
  projectId: string;
  principalId: string;
  level: 'read' | 'write';
  role: 'viewer' | 'contributor' | 'maintainer';
  pullEnabled: boolean;
}

interface ProjectRecord {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  objective: string;
  workingRules: string;
  repoUrl: string | null;
  repoDefaultBranch: string | null;
  repoMonorepoDir: string | null;
  status: 'active' | 'paused' | 'archived';
  readinessPolicy: {
    mode: 'advisory' | 'strict';
    require_description: boolean;
    require_acceptance_criteria: boolean;
  };
  version: number;
  nextTaskNumber: number;
  createdAt: string;
  updatedAt: string;
}

interface TaskRecord {
  id: string;
  workspace_id: string;
  project_id: string;
}

interface RolesState {
  credentials: CredentialRow[];
  principals: PrincipalRow[];
  memberships: MembershipRow[];
  sessions: SessionRow[];
  projects: ProjectRecord[];
  projectAccess: ProjectAccessRow[];
  tasks: TaskRecord[];
  webhookEndpoints: Array<{ id: string }>;
}

type QueryResult = { rows: Record<string, unknown>[]; rowCount: number };

const EMPTY: QueryResult = { rows: [], rowCount: 0 };

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function projectRecord(): ProjectRecord {
  return {
    id: projectId,
    workspaceId,
    name: 'Roles project',
    description: '',
    objective: '',
    workingRules: '',
    repoUrl: null,
    repoDefaultBranch: null,
    repoMonorepoDir: null,
    status: 'active',
    readinessPolicy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    version: 1,
    nextTaskNumber: 1,
    createdAt: iso,
    updatedAt: iso,
  };
}

function rolesState(): RolesState {
  return {
    credentials: [
      {
        id: '00000000-0000-4000-8000-000000000050',
        workspaceId,
        principalId: memberPrincipalId,
        kind: 'password',
        version: 1,
        secretHash: 'c'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: '00000000-0000-4000-8000-000000000051',
        workspaceId,
        principalId: disabledPrincipalId,
        kind: 'password',
        version: 1,
        secretHash: 'c'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: '00000000-0000-4000-8000-000000000052',
        workspaceId,
        principalId: nonMemberPrincipalId,
        kind: 'password',
        version: 1,
        secretHash: 'c'.repeat(64),
        revokedAt: null,
        expiresAt: null,
      },
      {
        id: '00000000-0000-4000-8000-000000000053',
        workspaceId,
        principalId: agentPrincipalId,
        kind: 'api_token',
        version: 1,
        secretHash: tokenHash,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ],
    principals: [
      {
        id: ownerPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Owner',
      },
      {
        id: memberPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Member',
      },
      {
        id: disabledPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'disabled',
        displayName: 'Disabled subuser',
      },
      {
        id: nonMemberPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Non member',
      },
      {
        id: targetPrincipalId,
        workspaceId,
        kind: 'human',
        status: 'active',
        displayName: 'Target',
      },
      {
        id: agentPrincipalId,
        workspaceId,
        kind: 'agent',
        status: 'active',
        displayName: 'Agent',
      },
    ],
    memberships: [
      { workspaceId, principalId: ownerPrincipalId, role: 'owner' },
      { workspaceId, principalId: memberPrincipalId, role: 'member' },
      { workspaceId, principalId: disabledPrincipalId, role: 'member' },
      { workspaceId, principalId: nonMemberPrincipalId, role: 'member' },
      { workspaceId, principalId: targetPrincipalId, role: 'member' },
      { workspaceId, principalId: agentPrincipalId, role: 'member' },
    ],
    sessions: [
      {
        sessionHash: humanSessionHash,
        workspaceId,
        principalId: memberPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
      {
        sessionHash: disabledSessionHash,
        workspaceId,
        principalId: disabledPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
      {
        sessionHash: humanSessionHash,
        workspaceId,
        principalId: nonMemberPrincipalId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ],
    projects: [projectRecord()],
    projectAccess: [],
    tasks: [{ id: taskId, workspace_id: workspaceId, project_id: projectId }],
    webhookEndpoints: [],
  };
}

function grant(
  state: RolesState,
  principalId: string,
  role: ProjectAccessRow['role'],
  level: ProjectAccessRow['level'],
): void {
  state.projectAccess.push({
    workspaceId,
    projectId,
    principalId,
    role,
    level,
    pullEnabled: false,
  });
}

function sessionActor(
  principalId: string,
  sessionHash = humanSessionHash,
): Actor {
  return {
    workspaceId,
    principalId,
    proof: {
      kind: 'session',
      credentialVersion: 1,
      sessionHash,
      generation: '1',
    },
  };
}

function tokenActor(): Actor {
  return {
    workspaceId,
    principalId: agentPrincipalId,
    proof: {
      kind: 'api_token',
      tokenId: '00000000-0000-4000-8000-000000000053',
      tokenHash,
    },
  };
}

function toProjectRow(record: ProjectRecord): Record<string, unknown> {
  return {
    id: record.id,
    workspace_id: record.workspaceId,
    name: record.name,
    description: record.description,
    objective: record.objective,
    working_rules: record.workingRules,
    repo_url: record.repoUrl,
    repo_default_branch: record.repoDefaultBranch,
    repo_monorepo_dir: record.repoMonorepoDir,
    status: record.status,
    readiness_policy: record.readinessPolicy,
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  };
}

function toAccessRow(row: ProjectAccessRow): Record<string, unknown> {
  return {
    level: row.level,
    role: row.role,
    pull_enabled: row.pullEnabled,
  };
}

function baseTask(id: string): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    project_id: projectId,
    number: 1,
    title: 'Existing task',
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    assignee_id: null,
    assignee_name: null,
    assignee_kind: null,
    pull_enabled: false,
    priority: 'normal',
    position: 1,
    parent_id: null,
    origin_idea_id: null,
    due_date: null,
    version: 1,
    created_by_id: ownerPrincipalId,
    trashed_at: null,
    trashed_by_id: null,
    created_at: iso,
    updated_at: iso,
    cursor_created_at: iso,
    claim_generation: null,
    claim_principal_id: null,
    claim_acquired_at: null,
    claim_last_progress_at: null,
    claim_acknowledged_handoff_id: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    completion_id: null,
    completion_generation: null,
    completion_author_id: null,
    completion_result: null,
    completion_created_at: null,
    blocking_question_count: 0,
    external_link_count: 0,
    child_count: 0,
    open_child_count: 0,
    blocking_prerequisite_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    labels: [],
  };
}

function route(
  state: RolesState,
  rawSql: string,
  params: readonly unknown[],
): QueryResult {
  const sql = normalize(rawSql);

  if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return EMPTY;
  if (sql.startsWith('SET LOCAL')) return EMPTY;
  if (sql.includes('pg_advisory_xact_lock')) return EMPTY;
  if (sql.includes('WITH expired AS')) return EMPTY;
  if (sql.includes('INSERT INTO public.idempotency_records')) return EMPTY;
  if (sql.includes('DELETE FROM public.idempotency_records')) return EMPTY;
  if (sql.includes('FROM public.idempotency_records')) return EMPTY;
  if (sql.includes('INSERT INTO public.activity_log')) return EMPTY;

  if (sql.includes("kind = 'password' AND version = $3")) {
    const row = state.credentials.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === Number(params[2]) &&
        entry.revokedAt === null,
    );
    return row === undefined ? EMPTY : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('secret_hash = $4') && sql.includes('FOR SHARE')) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null,
    );
    return row === undefined ? EMPTY : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes("kind = 'api_token'") &&
    sql.includes('expires_at > clock_timestamp()')
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null &&
        (entry.expiresAt?.getTime() ?? 0) > Date.now(),
    );
    return row === undefined ? EMPTY : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    const row = state.sessions.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.credentialVersion === Number(params[2]) &&
        entry.sessionHash === params[3] &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? EMPTY
      : { rows: [{ id: params[1] }], rowCount: 1 };
  }

  if (
    sql.includes(
      'SELECT kind, status FROM public.principals WHERE workspace_id = $1 AND id = $2 FOR SHARE',
    )
  ) {
    const row = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return row === undefined
      ? EMPTY
      : {
          rows: [{ kind: row.kind, status: row.status }],
          rowCount: 1,
        };
  }

  if (sql.includes('FOR SHARE OF p, m')) {
    const principal = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    const membership = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    if (principal === undefined || membership === undefined) return EMPTY;
    return {
      rows: [
        {
          kind: principal.kind,
          status: principal.status,
          display_name: principal.displayName,
          workspace_role: membership.role,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    return row === undefined
      ? EMPTY
      : { rows: [{ role: row.role }], rowCount: 1 };
  }

  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.credentialVersion === Number(params[3]) &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? EMPTY
      : { rows: [{ session_hash: row.sessionHash }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.projects AS p') &&
    sql.includes('p.id, p.workspace_id')
  ) {
    const record = state.projects.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return record === undefined
      ? EMPTY
      : { rows: [toProjectRow(record)], rowCount: 1 };
  }

  if (sql.includes('FROM public.principals') && sql.includes('NOT EXISTS')) {
    const rows = state.principals
      .filter(
        (principal) =>
          principal.workspaceId === params[0] &&
          principal.kind === 'human' &&
          principal.status === 'active' &&
          state.memberships.some(
            (membership) =>
              membership.workspaceId === principal.workspaceId &&
              membership.principalId === principal.id &&
              membership.role === 'member',
          ) &&
          !state.projectAccess.some(
            (access) =>
              access.workspaceId === principal.workspaceId &&
              access.projectId === params[1] &&
              access.principalId === principal.id,
          ),
      )
      .map((principal) => ({
        principal_id: principal.id,
        display_name: principal.displayName,
      }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.project_access AS a')) {
    const rows = state.projectAccess
      .filter(
        (access) =>
          access.workspaceId === params[0] && access.projectId === params[1],
      )
      .map((access) => {
        const principal = state.principals.find(
          (entry) =>
            entry.workspaceId === access.workspaceId &&
            entry.id === access.principalId,
        );
        const membership = state.memberships.find(
          (entry) =>
            entry.workspaceId === access.workspaceId &&
            entry.principalId === access.principalId,
        );
        if (
          principal === undefined ||
          membership === undefined ||
          principal.kind !== 'human' ||
          membership.role !== 'member'
        )
          return null;
        return {
          principal_id: principal.id,
          display_name: principal.displayName,
          status: principal.status,
          role: access.role,
        };
      })
      .flatMap((row) => (row ? [row as Record<string, unknown>] : []));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.project_access')) {
    const rows = state.projectAccess
      .filter(
        (access) =>
          access.workspaceId === params[0] &&
          access.projectId === params[1] &&
          access.principalId === params[2],
      )
      .map(toAccessRow);
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('SELECT project_id FROM public.tasks')) {
    const task = state.tasks.find(
      (entry) => entry.workspace_id === params[0] && entry.id === params[1],
    );
    return task === undefined
      ? EMPTY
      : { rows: [{ project_id: task.project_id }], rowCount: 1 };
  }

  if (sql.includes('FROM public.tasks AS t JOIN public.projects AS p')) {
    return { rows: [baseTask(String(params[2]))], rowCount: 1 };
  }

  if (sql.includes('UPDATE public.projects SET next_task_number')) {
    const record = state.projects.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    if (record === undefined || record.nextTaskNumber >= Number(params[2]))
      return EMPTY;
    const number = record.nextTaskNumber;
    record.nextTaskNumber += 1;
    return { rows: [{ number }], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.tasks')) {
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.includes('UPDATE public.projects AS p')) {
    const record = state.projects.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    if (record === undefined) return EMPTY;
    if (sql.includes('SET status=$3'))
      record.status = String(params[2]) as ProjectRecord['status'];
    record.version += 1;
    record.updatedAt = new Date().toISOString();
    return { rows: [toProjectRow(record)], rowCount: 1 };
  }

  if (sql.includes('FROM public.claims')) return EMPTY;

  if (sql.includes('WITH locked AS MATERIALIZED')) {
    return {
      rows: [{ versions_available: true, changed: 0 }],
      rowCount: 1,
    };
  }

  if (sql.includes('SELECT id FROM public.webhook_endpoints')) {
    const rows = state.webhookEndpoints.map((endpoint) => ({
      id: endpoint.id,
    }));
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('INSERT INTO public.project_labels')) {
    return {
      rows: [
        {
          id: labelId,
          workspace_id: params[0],
          project_id: params[1],
          name: params[2],
          color: params[3],
          description: params[4],
          version: 1,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('INSERT INTO public.project_access')) {
    const existing = state.projectAccess.find(
      (access) =>
        access.workspaceId === params[0] &&
        access.projectId === params[1] &&
        access.principalId === params[2],
    );
    if (existing === undefined) {
      state.projectAccess.push({
        workspaceId: String(params[0]),
        projectId: String(params[1]),
        principalId: String(params[2]),
        level: String(params[3]) as ProjectAccessRow['level'],
        role: String(params[4]) as ProjectAccessRow['role'],
        pullEnabled: params[5] === true,
      });
    } else {
      existing.level = String(params[3]) as ProjectAccessRow['level'];
      existing.role = String(params[4]) as ProjectAccessRow['role'];
      existing.pullEnabled = params[5] === true;
    }
    return EMPTY;
  }

  if (sql.includes('DELETE FROM public.project_access')) {
    const index = state.projectAccess.findIndex(
      (access) =>
        access.workspaceId === params[0] &&
        access.projectId === params[1] &&
        access.principalId === params[2],
    );
    if (index >= 0) state.projectAccess.splice(index, 1);
    return EMPTY;
  }

  throw new Error(`Unrouted roles SQL: ${sql}`);
}

class FakeRolesClient {
  constructor(private readonly state: RolesState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}

  on(): void {}

  off(): void {}
}

function rolesPool(state: RolesState): Pool {
  return {
    connect: async () => new FakeRolesClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

async function expectDomainError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect(error).toMatchObject({ code });
}

function emptyBundle(): ProjectExport {
  return {
    format: 'arkebraid.project.export',
    schema_version: 1,
    exported_at: iso,
    project: {
      id: projectId,
      name: 'Imported',
      description: '',
      objective: '',
      working_rules: '',
      status: 'active',
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      created_at: iso,
      updated_at: iso,
    },
    participants: [],
    labels: [],
    ideas: [],
    tasks: [],
    dependencies: [],
    external_dependencies: [],
    manual_blockers: [],
    task_completions: [],
    questions: [],
    answer_revisions: [],
    question_events: [],
    task_progress: [],
    comments: [],
    external_links: [],
  };
}

const webhookInput = {
  name: 'Primary hook',
  url: 'https://example.com/hooks/primary',
  event_types: ['task.created'],
};

describe('fenceActor decoupling', () => {
  it('reports a human member session as non-owner', async () => {
    const pool = rolesPool(rolesState());
    await expect(
      transaction(pool, (client) =>
        fenceActor(client, sessionActor(memberPrincipalId)),
      ),
    ).resolves.toBe(false);
  });

  it('rejects a disabled subuser as unauthenticated', async () => {
    const pool = rolesPool(rolesState());
    await expectDomainError(
      transaction(pool, (client) =>
        fenceActor(
          client,
          sessionActor(disabledPrincipalId, disabledSessionHash),
        ),
      ),
      'unauthenticated',
    );
  });
});

describe('viewer role', () => {
  it('reads as viewer and refuses project writes', async () => {
    const state = rolesState();
    grant(state, memberPrincipalId, 'viewer', 'read');
    const pool = rolesPool(state);
    const actor = sessionActor(memberPrincipalId);

    const viewed = await getProject(pool, actor, projectId);
    expect(viewed.current_role).toBe('viewer');

    await expectDomainError(
      createTask(pool, actor, 'roles-viewer-create-1', {
        project_id: projectId,
        title: 'Viewer task',
        description: '',
        acceptance_criteria: '',
        assignee_id: null,
        pull_enabled: false,
        priority: 'normal',
        due_date: null,
        label_ids: [],
      }),
      'forbidden',
    );
    await expectDomainError(
      updateProject(pool, actor, projectId, 1, { name: 'Renamed' }),
      'forbidden',
    );
    await expectDomainError(
      transitionProject(pool, actor, projectId, 1, { action: 'pause' }),
      'forbidden',
    );
    await expectDomainError(
      createProjectLabel(pool, actor, projectId, 'roles-viewer-label-1', {
        name: 'Viewer label',
        color: 'blue',
        description: '',
      }),
      'forbidden',
    );
    await expectDomainError(
      listProjectMembers(pool, actor, projectId),
      'forbidden',
    );
  });
});

describe('contributor role', () => {
  it('writes tasks but refuses maintenance and owner commands', async () => {
    const state = rolesState();
    grant(state, memberPrincipalId, 'contributor', 'write');
    const pool = rolesPool(state);
    const actor = sessionActor(memberPrincipalId);

    const authorized = await authorizeProject(pool, actor, projectId, 'write');
    expect(authorized.current_role).toBe('contributor');

    const created = await createTask(pool, actor, 'roles-contrib-create-1', {
      project_id: projectId,
      title: 'Contributed task',
      description: '',
      acceptance_criteria: '',
      assignee_id: null,
      pull_enabled: false,
      priority: 'normal',
      due_date: null,
      label_ids: [],
    });
    expect(created.replayed).toBe(false);

    await expectDomainError(
      updateProject(pool, actor, projectId, 1, { name: 'Renamed' }),
      'forbidden',
    );
    await expectDomainError(
      transitionProject(pool, actor, projectId, 1, { action: 'pause' }),
      'forbidden',
    );
    await expectDomainError(
      createProjectLabel(pool, actor, projectId, 'roles-contrib-label-1', {
        name: 'Contributor label',
        color: 'blue',
        description: '',
      }),
      'forbidden',
    );
    await expectDomainError(
      setProjectMemberRole(pool, actor, projectId, targetPrincipalId, {
        role: 'viewer',
      }),
      'forbidden',
    );

    await expectDomainError(
      createProject(pool, actor, 'roles-contrib-project-1', {
        name: 'Contributor project',
        description: '',
        objective: '',
        working_rules: '',
      }),
      'forbidden',
    );
    await expectDomainError(listAgentsForOwner(pool, actor), 'forbidden');
    await expectDomainError(
      createWebhook(
        pool,
        actor,
        Buffer.alloc(32),
        'roles-contrib-hook-1',
        webhookInput,
      ),
      'forbidden',
    );
    await expectDomainError(
      recoverTask(pool, actor, taskId, 1, 'roles-contrib-recover-1', {
        action: 'start',
        generation: null,
        reason: 'Owner only',
      }),
      'forbidden',
    );
    await expectDomainError(
      importProjectCreate(pool, actor, 'roles-contrib-import-1', {
        strategy: 'create_new',
        dry_run: true,
        bundle: emptyBundle(),
      }),
      'forbidden',
    );
  });
});

describe('maintainer role', () => {
  it('maintains content and membership but refuses owner commands', async () => {
    const state = rolesState();
    grant(state, memberPrincipalId, 'maintainer', 'write');
    const pool = rolesPool(state);
    const actor = sessionActor(memberPrincipalId);

    const updated = await updateProject(pool, actor, projectId, 1, {
      name: 'Maintained',
    });
    expect(updated.version).toBe(2);

    const paused = await transitionProject(pool, actor, projectId, 2, {
      action: 'pause',
    });
    expect(paused.status).toBe('paused');

    const label = await createProjectLabel(
      pool,
      actor,
      projectId,
      'roles-maint-label-1',
      { name: 'Maintainer label', color: 'blue', description: '' },
    );
    expect(label.value.color).toBe('blue');

    const members = await listProjectMembers(pool, actor, projectId);
    expect(
      members.members.some(
        (member) => member.principal_id === memberPrincipalId,
      ),
    ).toBe(true);

    const granted = await setProjectMemberRole(
      pool,
      actor,
      projectId,
      targetPrincipalId,
      { role: 'viewer' },
    );
    expect(granted).toMatchObject({
      principal_id: targetPrincipalId,
      role: 'viewer',
    });

    grant(state, targetPrincipalId, 'viewer', 'read');
    const removed = await removeProjectMember(
      pool,
      actor,
      projectId,
      targetPrincipalId,
    );
    expect(removed.revoked).toBe(true);

    await expectDomainError(
      createProject(pool, actor, 'roles-maint-project-1', {
        name: 'Maintainer project',
        description: '',
        objective: '',
        working_rules: '',
      }),
      'forbidden',
    );
    await expectDomainError(listAgentsForOwner(pool, actor), 'forbidden');
    await expectDomainError(
      createWebhook(
        pool,
        actor,
        Buffer.alloc(32),
        'roles-maint-hook-1',
        webhookInput,
      ),
      'forbidden',
    );
    await expectDomainError(
      recoverTask(pool, actor, taskId, 1, 'roles-maint-recover-1', {
        action: 'start',
        generation: null,
        reason: 'Owner only',
      }),
      'forbidden',
    );
    await expectDomainError(
      importProjectCreate(pool, actor, 'roles-maint-import-1', {
        strategy: 'create_new',
        dry_run: true,
        bundle: emptyBundle(),
      }),
      'forbidden',
    );
  });
});

describe('non-member', () => {
  it('cannot read or update a project without an access row', async () => {
    const pool = rolesPool(rolesState());
    const actor = sessionActor(nonMemberPrincipalId);

    await expectDomainError(getProject(pool, actor, projectId), 'not_found');
    await expectDomainError(
      updateProject(pool, actor, projectId, 1, { name: 'Renamed' }),
      'not_found',
    );
  });
});

describe('agent api_token', () => {
  it('cannot administer members even with write access and is forbidden at read level', async () => {
    const writeState = rolesState();
    grant(writeState, agentPrincipalId, 'contributor', 'write');
    const writePool = rolesPool(writeState);
    const writeActor = tokenActor();

    await expectDomainError(
      listProjectMembers(writePool, writeActor, projectId),
      'forbidden',
    );
    await expectDomainError(
      setProjectMemberRole(
        writePool,
        writeActor,
        projectId,
        targetPrincipalId,
        { role: 'viewer' },
      ),
      'forbidden',
    );
    await expectDomainError(
      removeProjectMember(writePool, writeActor, projectId, targetPrincipalId),
      'forbidden',
    );

    const readState = rolesState();
    grant(readState, agentPrincipalId, 'viewer', 'read');
    const readPool = rolesPool(readState);
    const readActor = tokenActor();

    await expectDomainError(
      updateProject(readPool, readActor, projectId, 1, {
        name: 'Renamed',
      }),
      'forbidden',
    );
    await expectDomainError(
      transitionProject(readPool, readActor, projectId, 1, {
        action: 'pause',
      }),
      'forbidden',
    );
    await expectDomainError(
      createProjectLabel(
        readPool,
        readActor,
        projectId,
        'roles-agent-label-1',
        {
          name: 'Agent label',
          color: 'blue',
          description: '',
        },
      ),
      'forbidden',
    );
    await expectDomainError(
      listProjectMembers(readPool, readActor, projectId),
      'forbidden',
    );
  });
});

describe('member administration validations', () => {
  it('rejects agent and owner targets as invalid', async () => {
    const state = rolesState();
    grant(state, memberPrincipalId, 'maintainer', 'write');
    const pool = rolesPool(state);
    const actor = sessionActor(memberPrincipalId);

    await expectDomainError(
      setProjectMemberRole(pool, actor, projectId, agentPrincipalId, {
        role: 'viewer',
      }),
      'validation_failed',
    );
    await expectDomainError(
      setProjectMemberRole(pool, actor, projectId, ownerPrincipalId, {
        role: 'viewer',
      }),
      'validation_failed',
    );
    await expectDomainError(
      removeProjectMember(pool, actor, projectId, agentPrincipalId),
      'validation_failed',
    );
    await expectDomainError(
      removeProjectMember(pool, actor, projectId, ownerPrincipalId),
      'validation_failed',
    );
  });

  it('reports a missing target principal as not found', async () => {
    const state = rolesState();
    grant(state, memberPrincipalId, 'maintainer', 'write');
    const pool = rolesPool(state);
    const actor = sessionActor(memberPrincipalId);

    await expectDomainError(
      setProjectMemberRole(pool, actor, projectId, missingPrincipalId, {
        role: 'viewer',
      }),
      'not_found',
    );
    await expectDomainError(
      removeProjectMember(pool, actor, projectId, missingPrincipalId),
      'not_found',
    );
  });
});
