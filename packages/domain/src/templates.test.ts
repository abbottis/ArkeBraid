import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  templateDocumentByteLength,
  templateDocumentByteLimit,
  templateDocumentSchema,
} from '../../contracts/src/templates.js';
import type { Actor } from './context.js';
import {
  applyProjectTemplate,
  applyTaskTemplate,
  captureProjectTemplate,
  captureTaskTemplate,
  exportTemplate,
  getTemplate,
  importTemplate,
  listTemplates,
  setTemplateArchived,
  updateTemplate,
} from './templates.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const otherProjectId = '00000000-0000-4000-8000-000000000004';
const sessionHash = 'a'.repeat(64);
const instant = '2026-12-16T00:00:00.000Z';

const owner: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

const agent: Actor = {
  workspaceId,
  principalId: '00000000-0000-4000-8000-0000000000aa',
  proof: {
    kind: 'api_token',
    tokenId: '00000000-0000-4000-8000-0000000000ab',
    tokenHash: 'b'.repeat(64),
  },
};

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface StoredIdempotency {
  request_hash: string;
  response: string;
  project_id: string | null;
  resource_id: string;
  response_status: number;
}

interface FakeState {
  project: Record<string, unknown>;
  tasks: Record<string, unknown>[];
  dependencies: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  templates: Record<string, unknown>[];
  idempotency: Map<string, StoredIdempotency>;
  activity: Record<string, unknown>[];
  access: 'read' | 'write' | null;
  principalKind: 'human' | 'agent';
  membershipRole: 'owner' | 'member';
  sessionRevoked: boolean;
  archivedProject: boolean;
  projectMissing: boolean;
  nextTaskId: number;
  nextProjectId: number;
  nextTaskNumber: number;
  createdProjects: Record<string, unknown>[];
  webhookEvents: Array<{
    event_type: string;
    payload: Record<string, unknown>;
  }>;
  taskInserts: number;
  failAfterTaskInserts: number | null;
  queries: { sql: string; params: readonly unknown[] }[];
}

function makeProject(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'ArkeBraid',
    description: 'A project',
    objective: 'Ship it',
    working_rules: 'Be careful',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    status: 'active',
    readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    version: 1,
    created_at: instant,
    updated_at: instant,
  };
}

function makeTask(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    parent_id: null,
    title: `Task ${id}`,
    description: '',
    acceptance_criteria: '',
    priority: 'normal',
    pull_enabled: false,
    due_date: null,
    position: 0,
    trashed_at: null,
    ...overrides,
  };
}

function seed(): FakeState {
  return {
    project: makeProject(),
    tasks: [],
    dependencies: [],
    labels: [],
    templates: [],
    idempotency: new Map(),
    activity: [],
    access: 'write',
    principalKind: 'human',
    membershipRole: 'owner',
    sessionRevoked: false,
    archivedProject: false,
    projectMissing: false,
    nextTaskId: 100,
    nextProjectId: 100,
    nextTaskNumber: 1,
    createdProjects: [],
    webhookEvents: [],
    taskInserts: 0,
    failAfterTaskInserts: null,
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function generatedId(
  state: FakeState,
  key: 'nextTaskId' | 'nextProjectId',
): string {
  state[key] += 1;
  return `00000000-0000-4000-8000-${String(state[key]).padStart(12, '0')}`;
}

let templateCounter = 0;

function route(
  state: FakeState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push({ sql, params });
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;

  if (sql.startsWith('INSERT INTO public.projects AS p')) {
    const id = generatedId(state, 'nextProjectId');
    const row: Record<string, unknown> = {
      id,
      workspace_id: params[0],
      name: params[1],
      description: params[2],
      objective: params[3],
      working_rules: params[4],
      repo_url: params[5],
      repo_default_branch: params[6],
      repo_monorepo_dir: params[7],
      status: 'active',
      readiness_policy: JSON.parse(String(params[8])),
      next_task_number: 0,
      version: 1,
      created_at: instant,
      updated_at: instant,
    };
    state.createdProjects.push(row);
    return { rows: [row], rowCount: 1 };
  }

  if (
    sql.includes(
      'UPDATE public.projects SET next_task_number=next_task_number+1',
    )
  ) {
    state.nextTaskNumber += 1;
    return {
      rows: [{ number: state.nextTaskNumber - 1 }],
      rowCount: 1,
    };
  }

  if (sql.startsWith('INSERT INTO public.tasks')) {
    state.taskInserts += 1;
    if (
      state.failAfterTaskInserts !== null &&
      state.taskInserts > state.failAfterTaskInserts
    )
      throw new Error('injected task insert failure');
    const id = generatedId(state, 'nextTaskId');
    const row = fullTask(id, {
      workspace_id: params[0],
      project_id: params[1],
      number: params[2],
      title: params[3],
      description: params[4],
      acceptance_criteria: params[5],
      assignee_id: params[6],
      pull_enabled: params[7],
      priority: params[8],
      position: params[9],
      due_date: params[10],
      created_by_id: params[11],
      parent_id: params[12],
      origin_idea_id: params[13],
    });
    state.tasks.push(row);
    return { rows: [{ id }], rowCount: 1 };
  }

  if (sql.includes('UPDATE public.tasks SET version=version+1')) {
    const ids = new Set((params[2] as string[]).map(String));
    let rowCount = 0;
    for (const row of state.tasks)
      if (ids.has(String(row.id))) {
        row.version = Number(row.version) + 1;
        rowCount += 1;
      }
    return { rows: [], rowCount };
  }

  if (sql.includes('FROM public.tasks AS t')) {
    const row = state.tasks.find(
      (entry) => entry.id === params[2] && entry.trashed_at === null,
    );
    return row === undefined ? empty : { rows: [row], rowCount: 1 };
  }

  if (sql.includes('WITH RECURSIVE ancestors'))
    return {
      rows: [
        {
          id: params[2],
          lifecycle: 'open',
          trashed: false,
          cycle: false,
        },
      ],
      rowCount: 1,
    };
  if (sql.startsWith('WITH RECURSIVE')) return empty;
  if (sql.includes('DELETE FROM public.idempotency_records AS r USING expired'))
    return empty;

  if (sql.includes('FROM public.task_review_pending')) return empty;

  if (
    sql.includes('FROM unnest($3::text[],$4::text[]) AS requested(key,name)')
  ) {
    const keys = (params[2] as string[]).map(String);
    const names = (params[3] as string[]).map(String);
    const rows: Array<{ key: string; id: string }> = [];
    for (let index = 0; index < keys.length; index += 1) {
      const label = state.labels.find(
        (entry) =>
          entry.id !== undefined &&
          String(entry.name).toLowerCase() === names[index]?.toLowerCase(),
      );
      if (label !== undefined)
        rows.push({ key: keys[index]!, id: String(label.id) });
    }
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.project_labels') && sql.includes('FOR SHARE')) {
    const ids = new Set((params[2] as string[]).map(String));
    const rows = state.labels.filter((row) => ids.has(String(row.id)));
    return { rows: rows.map((row) => ({ id: row.id })), rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO public.project_labels')) {
    const id = generatedId(state, 'nextProjectId');
    const row: Record<string, unknown> = {
      id,
      workspace_id: params[0],
      project_id: params[1],
      name: params[2],
      color: params[3],
      description: params[4],
      version: 1,
      created_at: instant,
      updated_at: instant,
    };
    state.labels.push(row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('INSERT INTO public.task_dependencies')) {
    const row = {
      workspace_id: params[0],
      project_id: params[1],
      prerequisite_project_id: params[2],
      dependent_task_id: params[3],
      prerequisite_task_id: params[4],
      created_by_id: params[5],
    };
    state.dependencies.push(row);
    return empty;
  }

  if (sql.startsWith('DELETE FROM public.task_labels')) return empty;

  if (sql.startsWith('INSERT INTO public.task_labels')) {
    const ids = (params[3] as string[]).map(String);
    for (const id of ids)
      state.labels.push({
        workspace_id: params[0],
        project_id: params[1],
        task_id: params[2],
        label_id: id,
        name: `Label ${id}`,
        color: 'blue',
        description: '',
      });
    return empty;
  }

  if (sql.includes('FROM public.webhook_endpoints'))
    return {
      rows: [{ id: '00000000-0000-4000-8000-0000000000b1' }],
      rowCount: 1,
    };
  if (sql.includes('INSERT INTO public.webhook_deliveries')) {
    state.webhookEvents.push({
      event_type: String(params[4]),
      payload: JSON.parse(String(params[6])),
    });
    return {
      rows: [{ id: '00000000-0000-4000-8000-0000000000b2' }],
      rowCount: 1,
    };
  }

  if (
    sql.includes('DELETE FROM public.idempotency_records WHERE principal_id=$1')
  )
    return empty;

  if (
    sql.includes(
      'FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation=$3 AND key_hash=$4 FOR UPDATE',
    )
  ) {
    const saved = state.idempotency.get(
      `${String(params[2])}:${String(params[3])}`,
    );
    return saved === undefined
      ? empty
      : { rows: [saved as unknown as Record<string, unknown>], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.idempotency_records')) {
    const key = `${String(params[2])}:${String(params[3])}`;
    state.idempotency.set(key, {
      request_hash: String(params[4]),
      response: JSON.parse(String(params[8])),
      project_id: params[5] === null ? null : String(params[5]),
      resource_id: String(params[6]),
      response_status: Number(params[7]),
    });
    return empty;
  }

  if (sql.includes("kind = 'api_token'"))
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: params[0] }], rowCount: 1 };

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  )
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('SELECT kind, status FROM public.principals'))
    return {
      rows: [{ kind: state.principalKind, status: 'active' }],
      rowCount: 1,
    };

  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: state.membershipRole }], rowCount: 1 };

  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return state.sessionRevoked
      ? empty
      : { rows: [{ session_hash: sessionHash }], rowCount: 1 };

  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return state.sessionRevoked
      ? empty
      : { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes('FROM public.projects AS p')) {
    if (state.projectMissing || String(params[1]) !== projectId) return empty;
    return {
      rows: [
        {
          ...state.project,
          status: state.archivedProject ? 'archived' : 'active',
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('FROM public.project_access')) {
    if (state.access === null) return empty;
    return {
      rows: [
        {
          level: state.access,
          role: state.access === 'write' ? 'contributor' : 'viewer-test',
          pull_enabled: false,
          preset: null,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('FROM public.tasks')) {
    const active = state.tasks.filter((task) => task.trashed_at === null);
    if (sql.includes('parent_id=ANY($3::uuid[])')) {
      const parents = new Set((params[2] as string[]).map(String));
      const limit = Number(params[3]);
      const rows = active
        .filter((task) => parents.has(String(task.parent_id)))
        .sort(
          (a, b) =>
            Number(a.position) - Number(b.position) ||
            String(a.id).localeCompare(String(b.id)),
        )
        .slice(0, limit);
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('AND id=$3 AND trashed_at IS NULL')) {
      const row = active.find((task) => task.id === params[2]);
      return row === undefined ? empty : { rows: [row], rowCount: 1 };
    }
    const limit = Number(params[2]);
    const rows = active
      .filter((task) => task.project_id === projectId)
      .sort(
        (a, b) =>
          Number(a.position) - Number(b.position) ||
          String(a.id).localeCompare(String(b.id)),
      )
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.task_dependencies')) {
    const selected = new Set((params[2] as string[]).map(String));
    const limit = Number(params[3]);
    if (sql.includes("'prerequisite'::text")) {
      const markers: Array<{
        node_id: string;
        direction: 'prerequisite' | 'dependent';
      }> = [];
      for (const nodeId of selected) {
        if (
          state.dependencies.some(
            (row) =>
              row.project_id === projectId &&
              String(row.dependent_task_id) === nodeId &&
              !selected.has(String(row.prerequisite_task_id)),
          )
        )
          markers.push({ node_id: nodeId, direction: 'prerequisite' });
        if (
          state.dependencies.some(
            (row) =>
              row.prerequisite_project_id === projectId &&
              String(row.prerequisite_task_id) === nodeId &&
              !selected.has(String(row.dependent_task_id)),
          )
        )
          markers.push({ node_id: nodeId, direction: 'dependent' });
      }
      markers.sort(
        (a, b) =>
          a.node_id.localeCompare(b.node_id) ||
          a.direction.localeCompare(b.direction),
      );
      return { rows: markers.slice(0, limit), rowCount: markers.length };
    }
    const rows = state.dependencies
      .filter(
        (row) =>
          selected.has(String(row.dependent_task_id)) &&
          selected.has(String(row.prerequisite_task_id)),
      )
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.task_labels AS tl')) {
    const selected = new Set((params[2] as string[]).map(String));
    const limit = Number(params[3]);
    const rows = state.labels
      .filter((row) => selected.has(String(row.task_id)))
      .sort(
        (a, b) =>
          String(a.name)
            .toLowerCase()
            .localeCompare(String(b.name).toLowerCase()) ||
          String(a.label_id).localeCompare(String(b.label_id)) ||
          String(a.task_id).localeCompare(String(b.task_id)),
      )
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('INSERT INTO public.task_templates')) {
    templateCounter += 1;
    const row: Record<string, unknown> = {
      id: `00000000-0000-4000-8000-${String(templateCounter).padStart(12, '0')}`,
      workspace_id: params[0],
      project_id: params[1],
      kind: params[2],
      state: 'active',
      name: params[3],
      description: params[4],
      payload_format: 'arkebraid.template',
      payload_version: 1,
      payload: JSON.parse(String(params[5])),
      version: 1,
      created_by_id: params[6],
      created_at: '2026-12-16T00:00:00.000001Z',
      updated_at: '2026-12-16T00:00:00.000001Z',
      archived_at: null,
      archived_by_id: null,
      cursor_created_at: '2026-12-16T00:00:00.000001Z',
    };
    state.templates.push(row);
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM public.task_templates') && sql.includes('AND id=$3')) {
    const row = state.templates.find(
      (template) =>
        template.id === params[2] && template.project_id === params[1],
    );
    return row === undefined ? empty : { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM public.task_templates') && sql.includes('LIMIT $6')) {
    const archived = params[2] === true;
    const afterAt = params[3] === null ? null : String(params[3]);
    const afterId = params[4] === null ? null : String(params[4]);
    const limit = Number(params[5]);
    const rows = state.templates
      .filter(
        (template) =>
          template.project_id === projectId &&
          (archived || template.state === 'active'),
      )
      .filter(
        (template) =>
          afterAt === null ||
          String(template.cursor_created_at) < afterAt ||
          (afterId !== null &&
            String(template.cursor_created_at) === afterAt &&
            String(template.id) < afterId),
      )
      .sort((a, b) => {
        const at = String(b.cursor_created_at).localeCompare(
          String(a.cursor_created_at),
        );
        return at !== 0 ? at : String(b.id).localeCompare(String(a.id));
      })
      .slice(0, limit);
    return { rows, rowCount: rows.length };
  }

  if (sql.startsWith('UPDATE public.task_templates SET name=$4')) {
    const row = state.templates.find((template) => template.id === params[2]);
    if (row === undefined || Number(row.version) !== Number(params[5]))
      return empty;
    row.name = params[3];
    row.description = params[4];
    row.version = Number(row.version) + 1;
    row.updated_at = '2026-12-16T00:00:02.000000Z';
    return { rows: [row], rowCount: 1 };
  }

  if (sql.startsWith('UPDATE public.task_templates SET state=$4')) {
    const row = state.templates.find((template) => template.id === params[2]);
    if (row === undefined || Number(row.version) !== Number(params[6]))
      return empty;
    row.state = params[3];
    row.archived_at = params[4];
    row.archived_by_id = params[5];
    row.version = Number(row.version) + 1;
    row.updated_at = '2026-12-16T00:00:02.000000Z';
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log')) {
    state.activity.push({ event: params[2], metadata: params[4] });
    return empty;
  }

  throw new Error(`Unrouted template SQL: ${sql}`);
}

class FakeTemplateClient {
  private snapshot: FakeState | undefined;

  constructor(private readonly state: FakeState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    const normalized = normalize(sql);
    if (normalized === 'BEGIN') {
      try {
        const result = await route(this.state, normalized, params ?? []);
        this.snapshot = JSON.parse(JSON.stringify(this.state)) as FakeState;
        this.snapshot.idempotency = new Map(
          [...this.state.idempotency].map(([key, value]) => [
            key,
            { ...value },
          ]),
        );
        return result;
      } catch (error) {
        console.error('BEGIN FAILED', error);
        throw error;
      }
    }
    if (normalized === 'ROLLBACK') {
      const result = await route(this.state, normalized, params ?? []);
      if (this.snapshot !== undefined) Object.assign(this.state, this.snapshot);
      return result;
    }
    return route(this.state, normalized, params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function templatePool(state: FakeState): Pool {
  return {
    connect: async () => new FakeTemplateClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

function task(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return makeTask(id, { project_id: projectId, ...overrides });
}

function fullTask(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    workspace_id: workspaceId,
    project_id: projectId,
    number: 1,
    title: `Task ${id}`,
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    parent_id: null,
    origin_idea_id: null,
    child_count: 0,
    open_child_count: 0,
    assignee_id: null,
    pull_enabled: false,
    priority: 'normal',
    position: 0,
    due_date: null,
    version: 1,
    created_by_id: ownerId,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    external_link_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    trashed_at: null,
    assignee_name: null,
    assignee_kind: null,
    claim_generation: null,
    claim_principal_id: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    claim_acquired_at: null,
    claim_last_progress_at: null,
    claim_acknowledged_handoff_id: null,
    completion_id: null,
    completion_generation: null,
    completion_author_id: null,
    completion_result: null,
    completion_created_at: null,
    labels: [],
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    ...overrides,
  };
}

function dependency(
  dependent: string,
  prerequisite: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    dependent_task_id: dependent,
    prerequisite_task_id: prerequisite,
    project_id: projectId,
    prerequisite_project_id: projectId,
    ...overrides,
  };
}

function label(
  taskId: string,
  labelId: string,
  name: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: labelId,
    task_id: taskId,
    label_id: labelId,
    name,
    color: 'blue',
    description: '',
    ...overrides,
  };
}

const rootId = '00000000-0000-4000-8000-000000000011';
const childOneId = '00000000-0000-4000-8000-000000000012';
const childTwoId = '00000000-0000-4000-8000-000000000013';
const outsideId = '00000000-0000-4000-8000-000000000014';

function subtreeState(): FakeState {
  const state = seed();
  state.tasks = [
    task(rootId, { title: 'Root', position: 0, due_date: '2026-12-20' }),
    task(childOneId, {
      title: 'Child one',
      parent_id: rootId,
      position: 1,
      acceptance_criteria: 'Done',
    }),
    task(childTwoId, { title: 'Child two', parent_id: rootId, position: 2 }),
    task(outsideId, { title: 'Outside', position: 3 }),
  ];
  state.dependencies = [
    dependency(childOneId, outsideId),
    dependency(childTwoId, childOneId),
    dependency(outsideId, childTwoId),
  ];
  state.labels = [
    label(rootId, '00000000-0000-4000-8000-000000000021', 'Alpha'),
    label(childOneId, '00000000-0000-4000-8000-000000000022', 'Beta'),
  ];
  return state;
}

describe('template capture', () => {
  it('captures a task subtree with local keys, internal refs and redaction', async () => {
    const state = subtreeState();
    const pool = templatePool(state);
    const result = await captureTaskTemplate(
      pool,
      owner,
      projectId,
      'capture-task-1',
      { task_id: rootId },
    );
    expect(result.replayed).toBe(false);
    const document = result.value.payload;
    expect(document.kind).toBe('task');
    expect(document.nodes).toHaveLength(3);
    expect(document.nodes.map((node) => node.key)).toEqual(['n1', 'n2', 'n3']);
    expect(document.nodes[0]?.parent).toBeNull();
    expect(document.nodes[1]?.parent).toBe('n1');
    expect(document.nodes[0]?.due_date).toBe('2026-12-20');
    expect(document.nodes[2]?.parent).toBe('n1');
    expect(document.dependencies).toEqual([
      { prerequisite: 'n2', dependent: 'n3' },
    ]);
    expect(document.external_edges).toEqual([
      { node: 'n2', direction: 'prerequisite' },
      { node: 'n3', direction: 'dependent' },
    ]);
    expect(document.labels.map((entry) => entry.name)).toEqual([
      'Alpha',
      'Beta',
    ]);
    expect(document.nodes[0]?.labels).toEqual(['l1']);
    expect(document.nodes[1]?.labels).toEqual(['l2']);
    // Only authored planned fields travel; no ids, actors or runtime state.
    const serialized = JSON.stringify(document);
    expect(serialized).not.toContain(rootId);
    expect(serialized).not.toContain(childOneId);
    expect(serialized).not.toContain(ownerId);
    expect(serialized).not.toContain('lifecycle');
    expect(serialized).not.toContain('assignee');
    // No task, outbox, webhook or schedule write happened.
    const writes = state.queries
      .map((entry) => entry.sql)
      .filter((sql) => sql.startsWith('INSERT INTO'));
    expect(writes).toEqual([
      expect.stringContaining('INSERT INTO public.task_templates'),
      expect.stringContaining('INSERT INTO public.activity_log'),
      expect.stringContaining('INSERT INTO public.idempotency_records'),
    ]);
    expect(state.tasks).toHaveLength(4);
    expect(state.activity).toHaveLength(1);
  });

  it('captures an empty project plan as an empty forest', async () => {
    const state = seed();
    const result = await captureProjectTemplate(
      templatePool(state),
      owner,
      projectId,
      'capture-project-empty',
      {},
    );
    expect(result.value.kind).toBe('project');
    expect(result.value.payload).toMatchObject({
      kind: 'project',
      nodes: [],
      project: {
        name: 'ArkeBraid',
        description: 'A project',
        objective: 'Ship it',
        working_rules: 'Be careful',
      },
      dependencies: [],
    });
  });

  it('detaches a nested selected root from its ancestor', async () => {
    const state = subtreeState();
    state.tasks = state.tasks.map((row) =>
      row.id === rootId ? { ...row, parent_id: outsideId } : row,
    );
    const result = await captureTaskTemplate(
      templatePool(state),
      owner,
      projectId,
      'nested-root',
      { task_id: rootId },
    );
    expect(result.value.payload.kind).toBe('task');
    expect(result.value.payload.nodes[0]?.parent).toBeNull();
    expect(JSON.stringify(result.value.payload)).not.toContain(outsideId);
  });

  it('captures a project plan with a forest and project metadata', async () => {
    const state = seed();
    state.tasks = [
      task(rootId, { title: 'Root', position: 0 }),
      task(childOneId, { title: 'Child', parent_id: rootId, position: 1 }),
      task(outsideId, { title: 'Second root', position: 2 }),
    ];
    const result = await captureProjectTemplate(
      templatePool(state),
      owner,
      projectId,
      'capture-project',
      { name: 'Release plan' },
    );
    expect(result.value.name).toBe('Release plan');
    expect(result.value.payload.nodes).toHaveLength(3);
    expect(result.value.payload.nodes.map((node) => node.parent)).toEqual([
      null,
      'n1',
      null,
    ]);
  });

  it('rejects a task subtree deeper than eight levels', async () => {
    const state = seed();
    const ids = Array.from(
      { length: 9 },
      (_, index) =>
        `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`,
    );
    state.tasks = ids.map((id, index) =>
      task(id, {
        title: `Depth ${index + 1}`,
        parent_id: index === 0 ? null : ids[index - 1],
        position: index,
      }),
    );
    await expect(
      captureTaskTemplate(templatePool(state), owner, projectId, 'depth-test', {
        task_id: ids[0]!,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects more than fifty project nodes', async () => {
    const state = seed();
    state.tasks = Array.from({ length: 51 }, (_, index) =>
      task(`00000000-0000-4000-8000-${String(index + 200).padStart(12, '0')}`, {
        title: `Task ${index}`,
        position: index,
      }),
    );
    await expect(
      captureProjectTemplate(
        templatePool(state),
        owner,
        projectId,
        'big-project',
        {},
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects more than twenty distinct labels', async () => {
    const state = seed();
    state.tasks = [task(rootId, { title: 'Root' })];
    state.labels = Array.from({ length: 21 }, (_, index) =>
      label(
        rootId,
        `00000000-0000-4000-8000-${String(index + 300).padStart(12, '0')}`,
        `Label ${String(index).padStart(2, '0')}`,
      ),
    );
    await expect(
      captureTaskTemplate(
        templatePool(state),
        owner,
        projectId,
        'labels-test',
        {
          task_id: rootId,
        },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

describe('template import, read and export', () => {
  it('imports a strict standalone document and round-trips it', async () => {
    const state = seed();
    const pool = templatePool(state);
    const document = {
      format: 'arkebraid.template',
      schema_version: 1,
      kind: 'task',
      name: 'Standalone',
      description: 'Portable',
      labels: [{ key: 'l1', name: 'Alpha', color: 'blue', description: '' }],
      nodes: [
        {
          key: 'n1',
          title: 'Only',
          description: '',
          acceptance_criteria: '',
          priority: 'normal',
          pull_enabled: false,
          due_date: null,
          position: 0,
          parent: null,
          labels: ['l1'],
        },
      ],
      dependencies: [],
      external_edges: [],
    };
    const imported = await importTemplate(pool, owner, projectId, 'import-1', {
      document,
    });
    expect(imported.value.payload).toEqual(document);
    expect(state.tasks).toEqual([]);
    expect(state.dependencies).toEqual([]);
    const read = await getTemplate(pool, owner, projectId, imported.value.id);
    expect(read.payload).toEqual(document);
    const exported = await exportTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
    );
    expect(exported).toEqual(document);
    // The stored snapshot is immutable; metadata changes do not touch it.
    await updateTemplate(pool, owner, projectId, imported.value.id, {
      expected_version: 1,
      name: 'Renamed',
    });
    const after = await getTemplate(pool, owner, projectId, imported.value.id);
    expect(after.payload.name).toBe('Standalone');
    expect(after.name).toBe('Renamed');
    const overlay = await exportTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
    );
    expect(overlay.name).toBe('Renamed');
    expect(overlay.nodes).toEqual(document.nodes);
  });

  it('rejects a non-strict or graph-invalid document', async () => {
    const state = seed();
    const pool = templatePool(state);
    await expect(
      importTemplate(pool, owner, projectId, 'bad-import', {
        document: {
          format: 'arkebraid.template',
          schema_version: 1,
          kind: 'task',
          name: 'Bad',
          nodes: [
            {
              key: 'n1',
              title: 'A',
              parent: 'n2',
            },
            {
              key: 'n2',
              title: 'B',
              parent: 'n1',
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(state.templates).toEqual([]);
  });
});

describe('template authorization and idempotency', () => {
  it('denies viewer writes, agent writes and cross-project access', async () => {
    const state = subtreeState();
    state.access = 'read';
    state.membershipRole = 'member';
    await expect(
      captureTaskTemplate(
        templatePool(state),
        owner,
        projectId,
        'viewer-test',
        {
          task_id: rootId,
        },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    const agentState = subtreeState();
    agentState.principalKind = 'agent';
    agentState.membershipRole = 'member';
    await expect(
      captureTaskTemplate(
        templatePool(agentState),
        agent,
        projectId,
        'agent-test',
        {
          task_id: rootId,
        },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    await expect(
      captureTaskTemplate(
        templatePool(subtreeState()),
        owner,
        otherProjectId,
        'cross-project',
        { task_id: rootId },
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('allows an existing named-agent read grant but no write', async () => {
    const state = subtreeState();
    state.principalKind = 'agent';
    state.membershipRole = 'member';
    state.access = 'read';
    const captured = await captureTaskTemplate(
      templatePool(subtreeState()),
      owner,
      projectId,
      'agent-read-source',
      { task_id: rootId },
    );
    state.templates = [
      {
        ...captured.value,
        payload: captured.value.payload,
        cursor_created_at: '2026-12-16T00:00:00.000001Z',
      },
    ];
    const read = await getTemplate(
      templatePool(state),
      agent,
      projectId,
      captured.value.id,
    );
    expect(read.id).toBe(captured.value.id);
    await expect(
      updateTemplate(templatePool(state), agent, projectId, captured.value.id, {
        expected_version: 1,
        name: 'Nope',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('fails a replay after the grant is revoked', async () => {
    const state = subtreeState();
    state.membershipRole = 'member';
    const pool = templatePool(state);
    await captureTaskTemplate(pool, owner, projectId, 'revoke-test', {
      task_id: rootId,
    });
    state.access = null;
    await expect(
      captureTaskTemplate(pool, owner, projectId, 'revoke-test', {
        task_id: rootId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects writes into an archived project', async () => {
    const state = subtreeState();
    state.archivedProject = true;
    await expect(
      captureTaskTemplate(
        templatePool(state),
        owner,
        projectId,
        'archived-test',
        {
          task_id: rootId,
        },
      ),
    ).rejects.toMatchObject({ code: 'project_archived' });
  });

  it('replays the same key and conflicts on a different intent', async () => {
    const state = subtreeState();
    const pool = templatePool(state);
    const first = await captureTaskTemplate(
      pool,
      owner,
      projectId,
      'same-key',
      {
        task_id: rootId,
      },
    );
    const second = await captureTaskTemplate(
      pool,
      owner,
      projectId,
      'same-key',
      {
        task_id: rootId,
      },
    );
    expect(second.replayed).toBe(true);
    expect(second.value.id).toBe(first.value.id);
    expect(state.templates).toHaveLength(1);
    await expect(
      captureTaskTemplate(pool, owner, projectId, 'same-key', {
        task_id: rootId,
        name: 'Different',
      }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' });
  });
});

describe('template metadata, archive and list', () => {
  it('updates only metadata and enforces optimistic versions', async () => {
    const state = seed();
    const pool = templatePool(state);
    const imported = await importTemplate(pool, owner, projectId, 'meta-test', {
      document: {
        format: 'arkebraid.template',
        schema_version: 1,
        kind: 'project',
        name: 'Plan',
        description: '',
        project: {
          name: 'Plan',
          description: '',
          objective: '',
          working_rules: '',
        },
        labels: [],
        nodes: [],
        dependencies: [],
        external_edges: [],
      },
    });
    const before = imported.value.payload;
    await expect(
      updateTemplate(pool, owner, projectId, imported.value.id, {
        expected_version: 9,
        name: 'Stale',
      }),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
    const updated = await updateTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
      { expected_version: 1, name: 'Fresh', description: 'Changed' },
    );
    expect(updated.version).toBe(2);
    expect(updated.name).toBe('Fresh');
    expect(updated.description).toBe('Changed');
    expect(updated.payload).toEqual(before);
    expect(state.activity.map((entry) => entry.event)).toEqual([
      'template_imported',
      'template_metadata_updated',
    ]);
  });

  it('archives and restores with optimistic versions', async () => {
    const state = seed();
    const pool = templatePool(state);
    const imported = await importTemplate(
      pool,
      owner,
      projectId,
      'archive-test',
      {
        document: {
          format: 'arkebraid.template',
          schema_version: 1,
          kind: 'project',
          name: 'Plan',
          description: '',
          project: {
            name: 'Plan',
            description: '',
            objective: '',
            working_rules: '',
          },
          labels: [],
          nodes: [],
          dependencies: [],
          external_edges: [],
        },
      },
    );
    const archived = await setTemplateArchived(
      pool,
      owner,
      projectId,
      imported.value.id,
      { expected_version: 1, archived: true },
    );
    expect(archived.state).toBe('archived');
    expect(archived.archived_at).not.toBeNull();
    expect(archived.archived_by_id).toBe(ownerId);
    expect(archived.payload).toEqual(imported.value.payload);
    const restored = await setTemplateArchived(
      pool,
      owner,
      projectId,
      imported.value.id,
      { expected_version: 2, archived: false },
    );
    expect(restored.state).toBe('active');
    expect(restored.archived_at).toBeNull();
    expect(restored.archived_by_id).toBeNull();
    expect(state.activity.map((entry) => entry.event)).toEqual([
      'template_imported',
      'template_archived',
      'template_restored',
    ]);
  });

  it('lists active rows by default and includes archived rows on request', async () => {
    const state = seed();
    const pool = templatePool(state);
    const ids: string[] = [];
    for (const name of ['One', 'Two', 'Three']) {
      const imported = await importTemplate(
        pool,
        owner,
        projectId,
        `list-${name.toLowerCase()}`,
        {
          document: {
            format: 'arkebraid.template',
            schema_version: 1,
            kind: 'project',
            name,
            description: '',
            project: {
              name,
              description: '',
              objective: '',
              working_rules: '',
            },
            labels: [],
            nodes: [],
            dependencies: [],
            external_edges: [],
          },
        },
      );
      ids.push(imported.value.id);
    }
    await setTemplateArchived(pool, owner, projectId, ids[2] as string, {
      expected_version: 1,
      archived: true,
    });
    const active = await listTemplates(pool, owner, projectId, { limit: 1 });
    const listSql = state.queries
      .filter(
        (query) =>
          query.sql.includes('FROM public.task_templates') &&
          query.sql.includes('LIMIT $6'),
      )
      .at(-1)?.sql;
    expect(listSql).toBeDefined();
    expect(listSql).not.toContain('payload');
    expect(active.templates.map((row) => row.name)).toEqual(['Two']);
    expect(active.returned).toBe(1);
    expect(active.next_cursor).not.toBeNull();
    const next = await listTemplates(pool, owner, projectId, {
      limit: 1,
      cursor: active.next_cursor,
    });
    expect(next.templates.map((row) => row.name)).toEqual(['One']);
    const all = await listTemplates(pool, owner, projectId, {
      limit: 10,
      archived: true,
    });
    expect(all.templates.map((row) => row.name)).toEqual([
      'Three',
      'Two',
      'One',
    ]);
    expect(all.templates[0]?.state).toBe('archived');
  });

  it('keeps long planned descriptions but not long metadata descriptions', async () => {
    const taskState = subtreeState();
    const long = 'D'.repeat(2_500);
    taskState.tasks = taskState.tasks.map((row) =>
      row.id === rootId ? { ...row, description: long } : row,
    );
    const captured = await captureTaskTemplate(
      templatePool(taskState),
      owner,
      projectId,
      'long-task-description',
      { task_id: rootId },
    );
    expect(captured.value.description).toBe('');
    expect(captured.value.payload.nodes[0]?.description).toBe(long);

    const projectState = seed();
    projectState.project = {
      ...projectState.project,
      description: long,
    };
    const plan = await captureProjectTemplate(
      templatePool(projectState),
      owner,
      projectId,
      'long-project-description',
      {},
    );
    expect(plan.value.description).toBe('');
    expect(plan.value.payload).toMatchObject({
      project: { description: long },
    });
  });

  it('rejects a rename that would make the export exceed the byte cap', async () => {
    const state = seed();
    const pool = templatePool(state);
    const nodes = Array.from({ length: 50 }, (_, index) => ({
      key: `n${index + 1}`,
      title: `T${index + 1}`,
      description: 'x'.repeat(20_000),
      acceptance_criteria: '',
    }));
    nodes[0]!.acceptance_criteria = 'y'.repeat(20_000);
    const document = {
      format: 'arkebraid.template',
      schema_version: 1,
      kind: 'project',
      name: 'A',
      description: '',
      project: {
        name: 'Planned',
        description: '',
        objective: '',
        working_rules: '',
      },
      labels: [],
      nodes,
      dependencies: [],
      external_edges: [],
    };
    const target = templateDocumentByteLimit - 100;
    let parsed = templateDocumentSchema.parse(document);
    const deficit = target - templateDocumentByteLength(parsed);
    expect(deficit).toBeGreaterThan(0);
    nodes[1]!.acceptance_criteria = 'z'.repeat(Math.min(20_000, deficit));
    parsed = templateDocumentSchema.parse(document);
    const remaining = target - templateDocumentByteLength(parsed);
    if (remaining > 0)
      nodes[2]!.acceptance_criteria = 'w'.repeat(Math.min(20_000, remaining));
    parsed = templateDocumentSchema.parse(document);
    expect(templateDocumentByteLength(parsed)).toBeGreaterThan(
      templateDocumentByteLimit - 300,
    );
    const imported = await importTemplate(pool, owner, projectId, 'cap-test', {
      document: parsed,
    });
    await expect(
      updateTemplate(pool, owner, projectId, imported.value.id, {
        expected_version: 1,
        name: 'B'.repeat(200),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(state.templates[0]?.name).toBe('A');
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.task_templates SET name=$4'),
      ),
    ).toBe(false);
  });
});

function taskPlan() {
  return templateDocumentSchema.parse({
    format: 'arkebraid.template',
    schema_version: 1,
    kind: 'task',
    name: 'Release plan',
    description: '',
    labels: [
      { key: 'l1', name: 'Alpha', color: 'blue', description: '' },
      { key: 'l2', name: 'Missing', color: 'green', description: '' },
    ],
    dependencies: [{ prerequisite: 'n3', dependent: 'n2' }],
    external_edges: [{ node: 'n2', direction: 'dependent' }],
    nodes: [
      {
        key: 'n1',
        title: 'Parent',
        description: 'Parent plan',
        acceptance_criteria: 'Ship',
        priority: 'high',
        pull_enabled: true,
        due_date: '2026-12-20',
        position: 0,
        parent: null,
        labels: ['l1', 'l2'],
      },
      {
        key: 'n2',
        title: 'Blocked',
        description: '',
        acceptance_criteria: '',
        priority: 'normal',
        pull_enabled: false,
        due_date: null,
        position: 1,
        parent: 'n1',
        labels: [],
      },
      {
        key: 'n3',
        title: 'Ready',
        description: '',
        acceptance_criteria: '',
        priority: 'normal',
        pull_enabled: false,
        due_date: null,
        position: 2,
        parent: 'n1',
        labels: ['l1'],
      },
    ],
  });
}

function projectPlan() {
  return templateDocumentSchema.parse({
    format: 'arkebraid.template',
    schema_version: 1,
    kind: 'project',
    name: 'Cloned plan',
    description: 'Project plan',
    labels: [
      { key: 'l1', name: 'Überprüfung', color: 'purple', description: '' },
    ],
    dependencies: [],
    external_edges: [],
    project: {
      name: 'Cloned project',
      description: 'Fresh project',
      objective: 'Ship cleanly',
      working_rules: 'Be careful',
    },
    nodes: [
      {
        key: 'n1',
        title: 'First',
        description: 'First plan',
        acceptance_criteria: 'Done',
        priority: 'normal',
        pull_enabled: false,
        due_date: '2026-12-21',
        position: 0,
        parent: null,
        labels: ['l1'],
      },
      {
        key: 'n2',
        title: 'Second',
        description: '',
        acceptance_criteria: '',
        priority: 'normal',
        pull_enabled: false,
        due_date: null,
        position: 1,
        parent: 'n1',
        labels: [],
      },
    ],
  });
}

describe('template apply', () => {
  it('applies a task plan with labels, dependencies and deferred readiness', async () => {
    const state = subtreeState();
    const pool = templatePool(state);
    const imported = await importTemplate(
      pool,
      owner,
      projectId,
      'apply-task',
      {
        document: taskPlan(),
      },
    );
    const applied = await applyTaskTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
      'apply-task-once',
      { expected_version: 1 },
    );

    expect(applied.value.project_id).toBe(projectId);
    expect(applied.value.tasks).toHaveLength(3);
    const byKey = new Map(
      applied.value.tasks.map((entry) => [entry.key, entry]),
    );
    const first = byKey.get('n1');
    const blocked = byKey.get('n2');
    const ready = byKey.get('n3');
    expect(first).toBeDefined();
    expect(blocked).toBeDefined();
    expect(ready).toBeDefined();

    const firstTask = state.tasks.find((entry) => entry.id === first!.task_id)!;
    expect(firstTask.parent_id).toBeNull();
    expect(firstTask.position).toBe(0);
    expect(firstTask.due_date).toBe('2026-12-20');
    expect(firstTask.pull_enabled).toBe(true);
    expect(firstTask.priority).toBe('high');
    expect(firstTask.assignee_id).toBeNull();
    expect(firstTask.lifecycle).toBe('open');
    expect(byKey.get('n1')?.version).toBe(3);
    expect(byKey.get('n2')?.version).toBe(2);
    expect(byKey.get('n3')?.version).toBe(2);

    const blockedTask = state.tasks.find(
      (entry) => entry.id === blocked!.task_id,
    )!;
    expect(blockedTask.parent_id).toBe(first!.task_id);
    expect(blockedTask.position).toBe(1);
    const readyTask = state.tasks.find((entry) => entry.id === ready!.task_id)!;
    expect(readyTask.parent_id).toBe(first!.task_id);

    expect(state.dependencies).toContainEqual(
      expect.objectContaining({
        dependent_task_id: blocked!.task_id,
        prerequisite_task_id: ready!.task_id,
      }),
    );
    expect(applied.value.labels).toEqual([
      {
        key: 'l1',
        label_id: '00000000-0000-4000-8000-000000000021',
        mapped: true,
      },
      { key: 'l2', label_id: null, mapped: false },
    ]);
    expect(applied.value.warnings).toEqual([
      { kind: 'external_edge', node: 'n2', direction: 'dependent' },
      { kind: 'unmapped_label', label: 'l2' },
    ]);

    const readyEvents = state.webhookEvents.filter(
      (event) => event.event_type === 'task.ready',
    );
    expect(readyEvents).toHaveLength(1);
    expect(readyEvents[0]?.payload.data).toEqual({
      task_id: ready!.task_id,
      number: 3,
    });
    expect(
      state.webhookEvents.filter(
        (event) => event.event_type === 'task.created',
      ),
    ).toHaveLength(3);

    const audit = state.activity.find(
      (entry) => entry.event === 'template_applied',
    );
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit?.metadata)).not.toContain('Parent plan');
    expect(JSON.parse(String(audit?.metadata))).toMatchObject({
      project_id: projectId,
      source_project_id: projectId,
      template_id: imported.value.id,
      template_version: 1,
      kind: 'task',
      task_count: 3,
      label_count: 2,
      warning_count: 2,
    });

    const replay = await applyTaskTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
      'apply-task-once',
      { expected_version: 1 },
    );
    expect(replay.value).toEqual(applied.value);
    expect(replay.replayed).toBe(true);
    expect(state.taskInserts).toBe(3);
    expect(state.webhookEvents).toHaveLength(4);
  });

  it('creates a fresh project from a project plan and replays the same key', async () => {
    const state = seed();
    const pool = templatePool(state);
    const imported = await importTemplate(
      pool,
      owner,
      projectId,
      'apply-project',
      { document: projectPlan() },
    );
    const applied = await applyProjectTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
      'apply-project-once',
      { expected_version: 1 },
    );

    expect(applied.value.project_id).not.toBe(projectId);
    expect(state.createdProjects).toHaveLength(1);
    const created = state.createdProjects[0]!;
    expect(created.name).toBe('Cloned project');
    expect(created.description).toBe('Fresh project');
    expect(created.objective).toBe('Ship cleanly');
    expect(created.working_rules).toBe('Be careful');
    expect(created.repo_url).toBeNull();
    expect(created.readiness_policy).toEqual({
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    });
    expect(applied.value.tasks).toHaveLength(2);
    const first = applied.value.tasks.find((entry) => entry.key === 'n1')!;
    const second = applied.value.tasks.find((entry) => entry.key === 'n2')!;
    expect(first.version).toBe(2);
    expect(second.version).toBe(1);
    const firstTask = state.tasks.find((entry) => entry.id === first.task_id)!;
    expect(firstTask.project_id).toBe(created.id);
    expect(secondTaskParent(state, second.task_id)).toBe(first.task_id);
    expect(applied.value.labels).toEqual([
      {
        key: 'l1',
        label_id: expect.any(String),
        mapped: true,
      },
    ]);
    expect(state.labels.some((row) => row.name === 'Überprüfung')).toBe(true);
    expect(applied.value.warnings).toEqual([]);

    const replay = await applyProjectTemplate(
      pool,
      owner,
      projectId,
      imported.value.id,
      'apply-project-once',
      { expected_version: 1 },
    );
    expect(replay.value).toEqual(applied.value);
    expect(replay.replayed).toBe(true);
    expect(state.createdProjects).toHaveLength(1);
    expect(state.tasks).toHaveLength(2);
  });

  it('rejects wrong scope, roles, archive, stale versions and agent actors', async () => {
    const state = seed();
    const pool = templatePool(state);
    const imported = await importTemplate(
      pool,
      owner,
      projectId,
      'apply-guard',
      {
        document: taskPlan(),
      },
    );
    const templateId = imported.value.id;

    await expect(
      applyTaskTemplate(
        pool,
        owner,
        otherProjectId,
        templateId,
        'apply-wrong-scope',
        { expected_version: 1 },
      ),
    ).rejects.toMatchObject({ code: 'not_found' });

    state.access = 'read';
    state.membershipRole = 'member';
    await expect(
      applyTaskTemplate(pool, owner, projectId, templateId, 'apply-viewer', {
        expected_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    state.access = 'write';

    state.principalKind = 'agent';
    await expect(
      applyTaskTemplate(pool, agent, projectId, templateId, 'apply-agent', {
        expected_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    state.principalKind = 'human';

    await expect(
      applyTaskTemplate(pool, owner, projectId, templateId, 'apply-stale', {
        expected_version: 2,
      }),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });

    state.archivedProject = true;
    await expect(
      applyTaskTemplate(pool, owner, projectId, templateId, 'apply-archived', {
        expected_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'project_archived' });
    state.archivedProject = false;

    await expect(
      applyProjectTemplate(
        pool,
        { ...owner, principalId: '00000000-0000-4000-8000-0000000000cc' },
        projectId,
        templateId,
        'apply-clone-role',
        { expected_version: 1 },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    await expect(
      applyProjectTemplate(pool, owner, projectId, templateId, 'apply-member', {
        expected_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });

    expect(state.taskInserts).toBe(0);
    expect(state.createdProjects).toHaveLength(0);
    expect(
      state.activity.some((entry) => entry.event === 'template_applied'),
    ).toBe(false);
  });

  it('rolls back the whole apply after a late task insert failure', async () => {
    const state = seed();
    const pool = templatePool(state);
    const imported = await importTemplate(
      pool,
      owner,
      projectId,
      'apply-rollback',
      { document: taskPlan() },
    );
    const baseline = {
      tasks: state.tasks.length,
      dependencies: state.dependencies.length,
      activity: state.activity.length,
      webhooks: state.webhookEvents.length,
      idempotency: state.idempotency.size,
    };
    state.failAfterTaskInserts = 1;

    await expect(
      applyTaskTemplate(
        pool,
        owner,
        projectId,
        imported.value.id,
        'apply-rollback-once',
        { expected_version: 1 },
      ),
    ).rejects.toMatchObject({ code: 'service_unavailable' });

    expect(state.tasks).toHaveLength(baseline.tasks);
    expect(state.dependencies).toHaveLength(baseline.dependencies);
    expect(state.activity).toHaveLength(baseline.activity);
    expect(state.webhookEvents).toHaveLength(baseline.webhooks);
    expect(state.idempotency.size).toBe(baseline.idempotency);
  });
});

function secondTaskParent(state: FakeState, taskId: string): unknown {
  return state.tasks.find((entry) => entry.id === taskId)?.parent_id;
}
