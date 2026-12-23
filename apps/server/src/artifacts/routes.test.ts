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
  artifactReferenceSchema,
  projectArtifactReferenceSummarySchema,
  taskSchema,
} from '@arkebraid/contracts';
import {
  addTaskArtifactReference,
  authorizeProject,
  DomainError,
  getTask,
  listProjectArtifactReferences,
  listTaskArtifactReferences,
  removeTaskArtifactReference,
  summarizeProjectArtifactReferences,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  addTaskArtifactReference: vi.fn(),
  authorizeProject: vi.fn(),
  getTask: vi.fn(),
  listProjectArtifactReferences: vi.fn(),
  listTaskArtifactReferences: vi.fn(),
  removeTaskArtifactReference: vi.fn(),
  summarizeProjectArtifactReferences: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, taskId, referenceId, tokenId] = [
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
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Fixture task',
  description: '',
  acceptance_criteria: '',
  lifecycle: 'open',
  assignee_id: principalId,
  assignee: { id: principalId, kind: 'agent', display_name: 'Fixture agent' },
  pull_enabled: false,
  priority: 'normal',
  position: 1,
  due_date: null,
  version: 1,
  created_by_id: principalId,
  trashed_at: null,
  trashed_by_id: null,
  created_at: instant,
  updated_at: instant,
});
const reference = artifactReferenceSchema.parse({
  id: referenceId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  progress_id: null,
  provider: 'https',
  kind: 'document_url',
  repo_owner: null,
  repo_name: null,
  external_ref: null,
  url: 'https://example.com/spec?page=2',
  title: 'Fixture document',
  label: 'Spec',
  source: 'user',
  revision: null,
  commit: null,
  version: null,
  cached_state: null,
  cached_synced_at: null,
  created_by_id: principalId,
  created_at: instant,
});
const summary = projectArtifactReferenceSummarySchema.parse({
  summary: {
    total: 1,
    by_kind: { document_url: 1 },
    by_provider: { https: 1 },
  },
});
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
const config = {
  origin,
  sessionSecret: 'fixture-only-session-secret-private-0123456789',
  cookieSecure: true,
  trustedProxies: [] as string[],
};
const collection = `/api/v1/tasks/${taskId}/references`;
const detail = `${collection}/${referenceId}`;
const projectCollection = `/api/v1/projects/${projectId}/references`;
const key = 'reference-fixture-key-01';
const headers = { 'if-match': '"1"', 'idempotency-key': key };

describe('artifact reference HTTP integration', () => {
  let app: FastifyInstance;
  const request = (options: InjectOptions) => app.inject(options);
  beforeAll(async () => {
    app = buildApp({ logger: false, auth: { pool, config } });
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
    vi.mocked(getTask).mockResolvedValue(task);
    vi.mocked(authorizeProject).mockResolvedValue(project);
    vi.mocked(listTaskArtifactReferences).mockResolvedValue({
      references: [reference],
      returned: 1,
      next_cursor: null,
    });
    vi.mocked(addTaskArtifactReference).mockResolvedValue({
      value: reference,
      replayed: false,
    });
    vi.mocked(removeTaskArtifactReference).mockResolvedValue({
      value: reference,
      replayed: true,
    });
    vi.mocked(listProjectArtifactReferences).mockResolvedValue({
      references: [reference],
      returned: 1,
      next_cursor: null,
    });
    vi.mocked(summarizeProjectArtifactReferences).mockResolvedValue(summary);
  });

  it('lists task references under the read ACL', async () => {
    const result = await request({ method: 'GET', url: collection });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({
      references: [reference],
      returned: 1,
      next_cursor: null,
    });
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'read');
    expect(listTaskArtifactReferences).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      { limit: 10 },
    );
  });

  it('creates a reference and reports location and replay state', async () => {
    const result = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: {
        kind: 'document_url',
        url: 'https://example.com/spec?page=2#fragment',
        label: 'Spec',
      },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(detail);
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.json()).toEqual(reference);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(addTaskArtifactReference).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      1,
      key,
      {
        kind: 'document_url',
        url: 'https://example.com/spec?page=2#fragment',
        progress_id: null,
        title: '',
        label: 'Spec',
        source: 'user',
        revision: null,
        commit: null,
        version: null,
      },
    );
  });

  it('removes a reference with version and key and reports replay', async () => {
    const result = await request({ method: 'DELETE', url: detail, headers });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('true');
    expect(result.json()).toEqual(reference);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(removeTaskArtifactReference).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      referenceId,
      1,
      key,
    );
  });

  it('lists project references with a scoped summary', async () => {
    const result = await request({ method: "GET", url: projectCollection });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({
      references: [reference],
      returned: 1,
      next_cursor: null,
      summary,
    });
    expect(listProjectArtifactReferences).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      { limit: 10 },
    );
    expect(summarizeProjectArtifactReferences).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
    );
  });

  it('forwards bounded pagination and search filters on the project listing', async () => {
    const result = await request({
      method: 'GET',
      url: `${projectCollection}?limit=5&kind=document_url&q=spec`,
    });
    expect(result.statusCode).toBe(200);
    expect(listProjectArtifactReferences).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      { limit: 5, kind: 'document_url', q: 'spec' },
    );
  });

  it('maps conflict_link_exists to 409', async () => {
    vi.mocked(addTaskArtifactReference).mockRejectedValueOnce(
      new DomainError('conflict_link_exists'),
    );
    const result = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: { kind: 'ci_run', ref: 'abbottis/ArkeBraid#9' },
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().error.code).toBe('conflict_link_exists');
  });

  it('rejects an invalid reference selector', async () => {
    const result = await request({
      method: 'DELETE',
      url: `${collection}/not-a-uuid`,
      headers,
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(removeTaskArtifactReference).not.toHaveBeenCalled();
  });
});
