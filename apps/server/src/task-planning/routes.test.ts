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
import { taskPlanningSchema } from '@arkebraid/contracts';
import {
  authorizeProject,
  getTask,
  getTaskPlanning,
  updateTaskPlanning,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';
import { classifyAgentRoute } from '../authorization/route-capabilities.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  getTask: vi.fn(),
  getTaskPlanning: vi.fn(),
  updateTaskPlanning: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId, taskId] = [
  1, 2, 3, 4, 5,
].map(id) as [string, string, string, string, string];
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

const projection = taskPlanningSchema.parse({
  task_id: taskId,
  project_id: projectId,
  estimate_minutes: null,
  task_version: 4,
});
const base = `/api/v1/tasks/${taskId}/planning`;
const key = 'task-planning-fixture-key-01';

describe('task planning HTTP integration', () => {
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
    vi.mocked(getTaskPlanning).mockResolvedValue(projection);
    vi.mocked(updateTaskPlanning).mockResolvedValue({
      value: { ...projection, estimate_minutes: 45, task_version: 5 },
      replayed: false,
    });
  });

  it('reads the planning projection with the task read policy and ETag', async () => {
    const result = await request({ method: 'GET', url: base });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"4"');
    expect(getTaskPlanning).toHaveBeenCalledWith(pool, actor, taskId);
    expect(taskPlanningSchema.safeParse(result.json()).success).toBe(true);
    expect(result.json().estimate_minutes).toBeNull();
  });

  it('rejects an undeclared query on planning without reading', async () => {
    const result = await request({ method: 'GET', url: `${base}?limit=10` });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(getTaskPlanning).not.toHaveBeenCalled();
  });

  it('requires a strong If-Match before any planning write', async () => {
    const missing = await request({
      method: 'PATCH',
      url: base,
      headers: { 'idempotency-key': key },
      payload: { estimate_minutes: 45 },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.code).toBe('conflict_stale_version');
    expect(updateTaskPlanning).not.toHaveBeenCalled();
  });

  it('requires an idempotency key on planning writes', async () => {
    const result = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"4"' },
      payload: { estimate_minutes: 45 },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(updateTaskPlanning).not.toHaveBeenCalled();
  });

  it('rejects a body that is not exactly the planning projection', async () => {
    const extra = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { estimate_minutes: 45, title: 'Nope' },
    });
    expect(extra.statusCode).toBe(400);
    expect(extra.json().error.code).toBe('validation_failed');
    const missingKey = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: {},
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json().error.code).toBe('validation_failed');
    expect(updateTaskPlanning).not.toHaveBeenCalled();
  });

  it('writes an estimate with the task If-Match and replay marker', async () => {
    const result = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { estimate_minutes: 45 },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"5"');
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(updateTaskPlanning).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      4,
      key,
      { estimate_minutes: 45 },
    );
  });

  it('accepts an explicit null to clear back to unknown', async () => {
    vi.mocked(updateTaskPlanning).mockResolvedValue({
      value: { ...projection, estimate_minutes: null, task_version: 6 },
      replayed: false,
    });
    const result = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"5"', 'idempotency-key': key },
      payload: { estimate_minutes: null },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"6"');
    expect(updateTaskPlanning).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      5,
      key,
      { estimate_minutes: null },
    );
  });

  it('marks a replayed planning write with the replay header', async () => {
    vi.mocked(updateTaskPlanning).mockResolvedValue({
      value: { ...projection, estimate_minutes: 45, task_version: 5 },
      replayed: true,
    });
    const result = await request({
      method: 'PATCH',
      url: base,
      headers: { 'if-match': '"4"', 'idempotency-key': key },
      payload: { estimate_minutes: 45 },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('true');
  });

  it('classifies planning writes as task.update and reads as ordinary read', () => {
    expect(
      classifyAgentRoute('GET /api/v1/tasks/:task_id/planning', 'task:read'),
    ).toBe('read');
    expect(
      classifyAgentRoute('PATCH /api/v1/tasks/:task_id/planning', 'task:write'),
    ).toBe('task.update');
  });
});
