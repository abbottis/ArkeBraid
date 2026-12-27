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
  templateApplyResultSchema,
  templateListResponseSchema,
  templateRecordSchema,
} from '@arkebraid/contracts';
import {
  applyProjectTemplate,
  applyTaskTemplate,
  authorizeProject,
  captureProjectTemplate,
  captureTaskTemplate,
  exportTemplate,
  getTemplate,
  importTemplate,
  listTemplates,
  setTemplateArchived,
  updateTemplate,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';
import { classifyAgentRoute } from '../authorization/route-capabilities.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  applyProjectTemplate: vi.fn(),
  applyTaskTemplate: vi.fn(),
  authorizeProject: vi.fn(),
  captureProjectTemplate: vi.fn(),
  captureTaskTemplate: vi.fn(),
  exportTemplate: vi.fn(),
  getTemplate: vi.fn(),
  importTemplate: vi.fn(),
  listTemplates: vi.fn(),
  setTemplateArchived: vi.fn(),
  updateTemplate: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId, templateId] = [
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
const taskDocument = {
  format: 'arkebraid.template' as const,
  schema_version: 1 as const,
  kind: 'task' as const,
  name: 'Planned work',
  description: '',
  labels: [],
  dependencies: [],
  external_edges: [],
  nodes: [
    {
      key: 'n1',
      title: 'Planned task',
      description: '',
      acceptance_criteria: '',
      priority: 'normal' as const,
      pull_enabled: false,
      due_date: null,
      position: 0,
      parent: null,
      labels: [],
    },
  ],
};
const projectDocument = {
  format: 'arkebraid.template' as const,
  schema_version: 1 as const,
  kind: 'project' as const,
  name: 'Planned project',
  description: '',
  labels: [],
  dependencies: [],
  external_edges: [],
  project: {
    name: 'New project',
    description: '',
    objective: '',
    working_rules: '',
  },
  nodes: [],
};
const taskRecord = templateRecordSchema.parse({
  id: templateId,
  project_id: projectId,
  kind: 'task',
  state: 'active',
  name: 'Planned work',
  description: '',
  version: 7,
  created_by_id: principalId,
  created_at: instant,
  updated_at: instant,
  archived_at: null,
  archived_by_id: null,
  payload: taskDocument,
});
const projectRecord = templateRecordSchema.parse({
  ...taskRecord,
  kind: 'project',
  name: 'Planned project',
  payload: projectDocument,
});
const appliedTask = templateApplyResultSchema.parse({
  project_id: projectId,
  tasks: [{ key: 'n1', task_id: id(6), version: 1 }],
  labels: [],
  warnings: [],
});
const appliedProject = templateApplyResultSchema.parse({
  project_id: id(7),
  tasks: [],
  labels: [],
  warnings: [],
});
const base = `/api/v1/projects/${projectId}/templates`;
const key = 'template-fixture-key-01';

describe('reusable template HTTP integration', () => {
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
    vi.mocked(listTemplates).mockResolvedValue(
      templateListResponseSchema.parse({
        templates: [
          {
            id: templateId,
            project_id: projectId,
            kind: 'task',
            state: 'active',
            name: 'Planned work',
            description: '',
            version: 7,
            created_by_id: principalId,
            created_at: instant,
            updated_at: instant,
            archived_at: null,
            archived_by_id: null,
          },
        ],
        returned: 1,
        next_cursor: null,
      }),
    );
    vi.mocked(getTemplate).mockResolvedValue(taskRecord);
    vi.mocked(exportTemplate).mockResolvedValue(taskDocument);
    vi.mocked(captureTaskTemplate).mockResolvedValue({
      value: taskRecord,
      replayed: false,
    });
    vi.mocked(captureProjectTemplate).mockResolvedValue({
      value: projectRecord,
      replayed: false,
    });
    vi.mocked(importTemplate).mockResolvedValue({
      value: taskRecord,
      replayed: true,
    });
    vi.mocked(updateTemplate).mockResolvedValue({
      ...taskRecord,
      name: 'Renamed plan',
      version: 8,
    });
    vi.mocked(setTemplateArchived).mockResolvedValue({
      ...taskRecord,
      state: 'archived',
      version: 9,
      archived_at: instant,
      archived_by_id: principalId,
    });
    vi.mocked(applyTaskTemplate).mockResolvedValue({
      value: appliedTask,
      replayed: false,
    });
    vi.mocked(applyProjectTemplate).mockResolvedValue({
      value: appliedProject,
      replayed: false,
    });
  });

  it('lists summaries with the project read policy and bounded query', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}?archived=true`,
    });
    expect(result.statusCode).toBe(200);
    expect(listTemplates).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      expect.objectContaining({ limit: 20, archived: true }),
    );
    expect(result.json().templates[0]).not.toHaveProperty('payload');
    expect(templateListResponseSchema.safeParse(result.json()).success).toBe(
      true,
    );
  });

  it('rejects an oversized listing limit before the domain call', async () => {
    const result = await request({ method: 'GET', url: `${base}?limit=51` });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(listTemplates).not.toHaveBeenCalled();
  });

  it('returns the exact current template version as a strong ETag', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${templateId}`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"7"');
    expect(result.json().payload.kind).toBe('task');
    expect(templateRecordSchema.safeParse(result.json()).success).toBe(true);
  });

  it('rejects an undeclared query on detail and export without reading', async () => {
    const detail = await request({
      method: 'GET',
      url: `${base}/${templateId}?limit=10`,
    });
    expect(detail.statusCode).toBe(400);
    expect(detail.json().error.code).toBe('validation_failed');
    const exported = await request({
      method: 'GET',
      url: `${base}/${templateId}/export?format=v1`,
    });
    expect(exported.statusCode).toBe(400);
    expect(exported.json().error.code).toBe('validation_failed');
    expect(getTemplate).not.toHaveBeenCalled();
    expect(exportTemplate).not.toHaveBeenCalled();
  });

  it('exports the standalone portable document without a wrapper', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${templateId}/export`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual(taskDocument);
    expect(exportTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      templateId,
    );
  });

  it('captures a task template with creation headers and replay marker', async () => {
    vi.mocked(captureTaskTemplate).mockResolvedValue({
      value: taskRecord,
      replayed: true,
    });
    const result = await request({
      method: 'POST',
      url: `${base}/capture-task`,
      headers: { 'idempotency-key': key },
      payload: { task_id: id(6), name: 'Renamed' },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`${base}/${templateId}`);
    expect(result.headers.etag).toBe('"7"');
    expect(result.headers['idempotency-replayed']).toBe('true');
    expect(captureTaskTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      key,
      { task_id: id(6), name: 'Renamed' },
    );
  });

  it('captures a project template and imports a standalone document', async () => {
    const captured = await request({
      method: 'POST',
      url: `${base}/capture-project`,
      headers: { 'idempotency-key': key },
      payload: {},
    });
    expect(captured.statusCode).toBe(201);
    expect(captureProjectTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      key,
      {},
    );
    const imported = await request({
      method: 'POST',
      url: `${base}/import`,
      headers: { 'idempotency-key': key },
      payload: { document: taskDocument },
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.headers.location).toBe(`${base}/${templateId}`);
    expect(importTemplate).toHaveBeenCalledWith(pool, actor, projectId, key, {
      document: taskDocument,
    });
  });

  it('rejects an import whose wrapper or document is invalid', async () => {
    const result = await request({
      method: 'POST',
      url: `${base}/import`,
      headers: { 'idempotency-key': key },
      payload: { document: { kind: 'task' } },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(importTemplate).not.toHaveBeenCalled();
  });

  it('takes metadata edits from If-Match and never accepts a body version', async () => {
    const missing = await request({
      method: 'PATCH',
      url: `${base}/${templateId}`,
      payload: { name: 'Renamed plan' },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.code).toBe('conflict_stale_version');
    expect(updateTemplate).not.toHaveBeenCalled();

    const duplicate = await request({
      method: 'PATCH',
      url: `${base}/${templateId}`,
      headers: { 'if-match': '"7"' },
      payload: { expected_version: 7, name: 'Renamed plan' },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.code).toBe('validation_failed');

    const result = await request({
      method: 'PATCH',
      url: `${base}/${templateId}`,
      headers: { 'if-match': '"7"' },
      payload: { name: 'Renamed plan' },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe('"8"');
    expect(updateTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      templateId,
      { expected_version: 7, name: 'Renamed plan' },
    );
  });

  it('archives and restores only through the versioned archive action', async () => {
    const archived = await request({
      method: 'POST',
      url: `${base}/${templateId}/archive`,
      headers: { 'if-match': '"7"' },
      payload: { archived: true },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.headers.etag).toBe('"9"');
    expect(setTemplateArchived).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      templateId,
      { expected_version: 7, archived: true },
    );
    const restored = await request({
      method: 'POST',
      url: `${base}/${templateId}/archive`,
      headers: { 'if-match': '"9"' },
      payload: { archived: false },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().version).toBe(9);
  });

  it('applies a task template only by its stored kind', async () => {
    const result = await request({
      method: 'POST',
      url: `${base}/${templateId}/apply`,
      headers: { 'if-match': '"7"', 'idempotency-key': key },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.headers.location).toBe(`/api/v1/projects/${projectId}`);
    expect(result.json()).toEqual(appliedTask);
    expect(applyTaskTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      templateId,
      key,
      { expected_version: 7 },
    );
    expect(applyProjectTemplate).not.toHaveBeenCalled();
  });

  it('applies a project template and returns the new project Location', async () => {
    vi.mocked(getTemplate).mockResolvedValue(projectRecord);
    const result = await request({
      method: 'POST',
      url: `${base}/${templateId}/apply`,
      headers: { 'if-match': '"7"', 'idempotency-key': key },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`/api/v1/projects/${id(7)}`);
    expect(applyProjectTemplate).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      templateId,
      key,
      { expected_version: 7 },
    );
    expect(applyTaskTemplate).not.toHaveBeenCalled();
  });

  it('rejects a non-empty apply body and a missing version before apply', async () => {
    const body = await request({
      method: 'POST',
      url: `${base}/${templateId}/apply`,
      headers: { 'if-match': '"7"', 'idempotency-key': key },
      payload: { expected_version: 7 },
    });
    expect(body.statusCode).toBe(400);
    expect(body.json().error.code).toBe('validation_failed');
    const version = await request({
      method: 'POST',
      url: `${base}/${templateId}/apply`,
      headers: { 'idempotency-key': key },
    });
    expect(version.statusCode).toBe(409);
    expect(version.json().error.code).toBe('conflict_stale_version');
    expect(applyTaskTemplate).not.toHaveBeenCalled();
    expect(applyProjectTemplate).not.toHaveBeenCalled();
  });

  it('classifies every template write as human-only and reads as ordinary read', () => {
    for (const [method, path] of [
      ['POST', '/api/v1/projects/:project_id/templates/capture-task'],
      ['POST', '/api/v1/projects/:project_id/templates/capture-project'],
      ['POST', '/api/v1/projects/:project_id/templates/import'],
      ['PATCH', '/api/v1/projects/:project_id/templates/:template_id'],
      ['POST', '/api/v1/projects/:project_id/templates/:template_id/archive'],
      ['POST', '/api/v1/projects/:project_id/templates/:template_id/apply'],
    ] as const)
      expect(classifyAgentRoute(`${method} ${path}`, 'project:write')).toBe(
        'human-only',
      );
    for (const [method, path] of [
      ['GET', '/api/v1/projects/:project_id/templates'],
      ['GET', '/api/v1/projects/:project_id/templates/:template_id'],
      ['GET', '/api/v1/projects/:project_id/templates/:template_id/export'],
    ] as const)
      expect(classifyAgentRoute(`${method} ${path}`, 'project:read')).toBe(
        'read',
      );
  });
});
