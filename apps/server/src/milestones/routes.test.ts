import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { AuthIdentity, Database } from '@arkebraid/db';
import {
  milestoneListResponseSchema,
  milestoneMembershipSchema,
  milestoneRecordSchema,
} from '@arkebraid/contracts';
import {
  authorizeProject,
  createMilestone,
  getMilestone,
  getTask,
  getTaskMilestone,
  listMilestones,
  setMilestoneArchived,
  setTaskMilestone,
  updateMilestone,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';
import { classifyAgentRoute } from '../authorization/route-capabilities.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  createMilestone: vi.fn(),
  getMilestone: vi.fn(),
  getTask: vi.fn(),
  getTaskMilestone: vi.fn(),
  listMilestones: vi.fn(),
  setMilestoneArchived: vi.fn(),
  setTaskMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId, milestoneId, taskId] = [
  1, 2, 3, 4, 5, 6,
].map(id) as [string, string, string, string, string, string];
const origin = 'https://api.example.test';
const instant = '2026-11-19T00:00:00.000Z';
const actor: Actor = {
  workspaceId,
  principalId,
  proof: { kind: 'api_token', tokenId, tokenHash: '0'.repeat(64) },
};
const identity: AuthIdentity = {
  workspaceId,
  principalId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId,
};
const project = {
  id: projectId,
  workspace_id: workspaceId,
  name: 'Fixture project',
  description: '',
  objective: '',
  working_rules: '',
  repo_url: null,
  repo_default_branch: null,
  repo_monorepo_dir: null,
  readiness_policy: {
    mode: 'advisory' as const,
    require_description: true,
    require_acceptance_criteria: false,
  },
  status: 'active' as const,
  version: 2,
  created_at: instant,
  updated_at: instant,
};
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];

const summary = {
  id: milestoneId,
  project_id: projectId,
  state: 'active' as const,
  name: 'Launch',
  description: 'First public release',
  target_date: '2026-03-31',
  version: 7,
  created_by_id: principalId,
  created_at: instant,
  updated_at: instant,
  archived_at: null,
  archived_by_id: null,
};
const record = milestoneRecordSchema.parse({
  ...summary,
  progress: {
    total: 3,
    open: 1,
    in_progress: 1,
    done: 1,
    cancelled: 1,
    complete: false,
  },
});
const archivedRecord = milestoneRecordSchema.parse({
  ...record,
  state: 'archived',
  version: 9,
  archived_at: instant,
  archived_by_id: principalId,
});
const membership = milestoneMembershipSchema.parse({
  task_id: taskId,
  project_id: projectId,
  milestone_id: milestoneId,
  task_version: 4,
});

const base = `/api/v1/projects/${projectId}/milestones`;
const taskBase = `/api/v1/tasks/${taskId}/milestone`;
const key = 'milestone-fixture-key-01';

describe('milestone HTTP integration', () => {
  let app: FastifyInstance;
  const request = (options: InjectOptions) => app.inject(options);
  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: {
          origin,
          sessionSecret: 'fixture-only-session-secret-private-0123456789',
          cookieSecure: true,
          trustedProxies: [],
        },
      },
    });
    await app.ready();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    vi.mocked(authenticateRequest).mockImplementation(async (request) => {
      request.authIdentity = identity;
      request.authMethod = 'bearer';
      request.authActor = actor;
      return identity;
    });
    vi.mocked(authorizeProject).mockResolvedValue(project);
    vi.mocked(getTask).mockResolvedValue({ id: taskId } as never);
    vi.mocked(listMilestones).mockResolvedValue(
      milestoneListResponseSchema.parse({
        milestones: [summary],
        returned: 1,
        next_cursor: null,
      }),
    );
    vi.mocked(getMilestone).mockResolvedValue(record);
    vi.mocked(createMilestone).mockResolvedValue({
      value: record,
      replayed: false,
    });
    vi.mocked(updateMilestone).mockResolvedValue({
      ...record,
      name: 'Renamed milestone',
      version: 8,
    });
    vi.mocked(setMilestoneArchived).mockResolvedValue(archivedRecord);
    vi.mocked(getTaskMilestone).mockResolvedValue(membership);
    vi.mocked(setTaskMilestone).mockResolvedValue({
      value: membership,
      replayed: false,
    });
  });

  it('lists milestone summaries with the project read policy', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}?archived=true`,
    });
    expect(result.statusCode).toBe(200);
    expect(listMilestones).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      expect.objectContaining({ limit: 20, archived: true }),
    );
    expect(milestoneListResponseSchema.safeParse(result.json()).success).toBe(
      true,
    );
  });

  it('rejects an oversized listing limit before the domain call', async () => {
    const result = await request({ method: 'GET', url: `${base}?limit=51` });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(listMilestones).not.toHaveBeenCalled();
  });

  it('creates a milestone with creation headers and replay marker', async () => {
    const result = await request({
      method: 'POST',
      url: base,
      headers: { 'idempotency-key': key },
      payload: { name: 'Launch', target_date: '2026-03-31' },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`${base}/${milestoneId}`);
    expect(result.headers.etag).toBe('"7"');
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(createMilestone).toHaveBeenCalledWith(pool, actor, projectId, key, {
      name: 'Launch',
      description: '',
      target_date: '2026-03-31',
    });
  });

  it('rejects a year-zero target and a blank name before create', async () => {
    const zero = await request({
      method: 'POST',
      url: base,
      headers: { 'idempotency-key': key },
      payload: { name: 'Launch', target_date: '0000-01-01' },
    });
    expect(zero.statusCode).toBe(400);
    expect(zero.json().error.code).toBe('validation_failed');
    const blank = await request({
      method: 'POST',
      url: base,
      headers: { 'idempotency-key': key },
      payload: { name: '   ' },
    });
    expect(blank.statusCode).toBe(400);
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('returns the exact current milestone version as a strong ETag', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${milestoneId}`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"7"');
    expect(result.json().progress.complete).toBe(false);
    expect(milestoneRecordSchema.safeParse(result.json()).success).toBe(true);
  });

  it('rejects an undeclared query on detail without reading', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${milestoneId}?limit=10`,
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(getMilestone).not.toHaveBeenCalled();
  });

  it('takes metadata edits from If-Match and never accepts a body version', async () => {
    const missing = await request({
      method: 'PATCH',
      url: `${base}/${milestoneId}`,
      payload: { name: 'Renamed milestone' },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.code).toBe('conflict_stale_version');
    expect(updateMilestone).not.toHaveBeenCalled();

    const duplicate = await request({
      method: 'PATCH',
      url: `${base}/${milestoneId}`,
      headers: { 'if-match': '"7"' },
      payload: { expected_version: 7, name: 'Renamed milestone' },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.code).toBe('validation_failed');

    const empty = await request({
      method: 'PATCH',
      url: `${base}/${milestoneId}`,
      headers: { 'if-match': '"7"' },
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('validation_failed');
    expect(updateMilestone).not.toHaveBeenCalled();

    const result = await request({
      method: 'PATCH',
      url: `${base}/${milestoneId}`,
      headers: { 'if-match': '"7"' },
      payload: { name: 'Renamed milestone' },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"8"');
    expect(updateMilestone).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      milestoneId,
      { expected_version: 7, name: 'Renamed milestone' },
    );
  });

  it('archives and restores only through the versioned archive action', async () => {
    const archived = await request({
      method: 'POST',
      url: `${base}/${milestoneId}/archive`,
      headers: { 'if-match': '"7"' },
      payload: { archived: true },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.headers.etag).toBe('"9"');
    expect(setMilestoneArchived).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      milestoneId,
      { expected_version: 7, archived: true },
    );
    const restored = await request({
      method: 'POST',
      url: `${base}/${milestoneId}/archive`,
      headers: { 'if-match': '"9"' },
      payload: { archived: false },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().state).toBe('archived');
  });

  it('reads the membership envelope and emits the task version ETag', async () => {
    const result = await request({ method: 'GET', url: taskBase });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"4"');
    expect(getTaskMilestone).toHaveBeenCalledWith(pool, actor, taskId);
    expect(result.json()).toEqual(membership);
  });

  it('assigns and clears membership with the task If-Match', async () => {
    const assigned = await request({
      method: 'PUT',
      url: taskBase,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { milestone_id: milestoneId },
    });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.headers.etag).toBe('"4"');
    expect(assigned.headers['idempotency-replayed']).toBe('false');
    expect(setTaskMilestone).toHaveBeenCalledWith(pool, actor, taskId, 4, key, {
      milestone_id: milestoneId,
    });
    const cleared = await request({
      method: 'PUT',
      url: taskBase,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { milestone_id: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(setTaskMilestone).toHaveBeenLastCalledWith(
      pool,
      actor,
      taskId,
      4,
      key,
      { milestone_id: null },
    );
  });

  it('rejects a membership body without a version or with an unknown key', async () => {
    const version = await request({
      method: 'PUT',
      url: taskBase,
      headers: { 'idempotency-key': key },
      payload: { milestone_id: milestoneId },
    });
    expect(version.statusCode).toBe(409);
    expect(version.json().error.code).toBe('conflict_stale_version');
    const unknown = await request({
      method: 'PUT',
      url: taskBase,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { milestone_id: milestoneId, expected_version: 4 },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.code).toBe('validation_failed');
    expect(setTaskMilestone).not.toHaveBeenCalled();
  });

  it('classifies milestone writes as human-only and reads as ordinary read', () => {
    for (const [method, path, policy] of [
      ['POST', '/api/v1/projects/:project_id/milestones', 'project:write'],
      [
        'PATCH',
        '/api/v1/projects/:project_id/milestones/:milestone_id',
        'project:write',
      ],
      [
        'POST',
        '/api/v1/projects/:project_id/milestones/:milestone_id/archive',
        'project:write',
      ],
      ['PUT', '/api/v1/tasks/:task_id/milestone', 'task:write'],
    ] as const)
      expect(classifyAgentRoute(`${method} ${path}`, policy)).toBe(
        'human-only',
      );
    for (const [method, path, policy] of [
      ['GET', '/api/v1/projects/:project_id/milestones', 'project:read'],
      [
        'GET',
        '/api/v1/projects/:project_id/milestones/:milestone_id',
        'project:read',
      ],
      ['GET', '/api/v1/tasks/:task_id/milestone', 'task:read'],
    ] as const)
      expect(classifyAgentRoute(`${method} ${path}`, policy)).toBe('read');
  });
});
