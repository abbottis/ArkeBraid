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
import { ideaSchema, taskSchema } from '@arkebraid/contracts';
import {
  authorizeProject,
  convertIdea,
  createIdea,
  DomainError,
  getIdea,
  listIdeas,
  trashIdea,
  updateIdea,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';
import { AuthHttpError } from '../auth/errors.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  convertIdea: vi.fn(),
  createIdea: vi.fn(),
  getIdea: vi.fn(),
  listIdeas: vi.fn(),
  trashIdea: vi.fn(),
  updateIdea: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, ideaId, taskId, tokenId] = [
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
const idea = ideaSchema.parse({
  id: ideaId,
  workspace_id: workspaceId,
  project_id: projectId,
  title: 'Invite reviewers',
  description: '  Authored note 💡\n',
  created_by_id: principalId,
  version: 3,
  created_at: instant,
  updated_at: instant,
  converted_at: null,
  converted_by_id: null,
  converted_task_id: null,
  trashed_at: null,
  trashed_by_id: null,
});
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: idea.title,
  description: idea.description,
  acceptance_criteria: '',
  lifecycle: 'open',
  assignee_id: null,
  assignee: null,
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
  origin_idea_id: ideaId,
});
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const collection = `/api/v1/projects/${projectId}/ideas`;
const detail = `/api/v1/ideas/${ideaId}`;
const convert = `${detail}/convert`;
const key = 'idea-conversion-fixture-01';
const headers = { 'if-match': '"3"', 'idempotency-key': key };

describe('idea HTTP integration', () => {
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
    vi.mocked(getIdea).mockResolvedValue(idea);
    vi.mocked(listIdeas).mockResolvedValue({
      ideas: [idea],
      returned: 1,
      next_cursor: null,
    });
    vi.mocked(createIdea).mockResolvedValue({ value: idea, replayed: false });
    vi.mocked(updateIdea).mockResolvedValue({
      ...idea,
      title: 'Updated title',
      version: 4,
    });
    vi.mocked(trashIdea).mockResolvedValue({
      value: {
        ...idea,
        trashed_at: instant,
        trashed_by_id: principalId,
        version: 4,
      },
      replayed: false,
    });
    vi.mocked(convertIdea).mockResolvedValue({ value: task, replayed: false });
  });

  it('lists the default open inbox under the project read ACL and looks up idea detail', async () => {
    const list = await request({ method: 'GET', url: collection });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      ideas: [idea],
      returned: 1,
      next_cursor: null,
    });
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'read',
    );
    expect(listIdeas).toHaveBeenCalledWith(pool, actor, projectId, {
      limit: 25,
      state: 'open',
    });
    const selected = await request({ method: 'GET', url: detail });
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toEqual(idea);
    expect(selected.headers.etag).toBe('"3"');
    expect(getIdea).toHaveBeenCalledWith(pool, actor, ideaId, 'read');
  });

  it('creates and edits the idea with the correct scoped selectors and headers', async () => {
    const created = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: { title: idea.title },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers).toMatchObject({
      location: detail,
      etag: '"3"',
      'idempotency-replayed': 'false',
    });
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'write',
    );
    expect(createIdea).toHaveBeenCalledWith(pool, actor, projectId, key, {
      title: idea.title,
      description: '',
      label_ids: [],
    });
    const updated = await request({
      method: 'PATCH',
      url: detail,
      headers: { 'if-match': '"3"' },
      payload: { title: 'Updated title' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.headers.etag).toBe('"4"');
    expect(getIdea).toHaveBeenCalledWith(pool, actor, ideaId, 'write');
    expect(updateIdea).toHaveBeenCalledWith(pool, actor, ideaId, 3, {
      title: 'Updated title',
    });
  });

  it('trashes an idea with version and key and returns the updated idea', async () => {
    const result = await request({ method: 'DELETE', url: detail, headers });
    expect(result.statusCode).toBe(200);
    expect(result.headers).toMatchObject({
      etag: '"4"',
      'idempotency-replayed': 'false',
    });
    expect(result.json()).toMatchObject({
      id: ideaId,
      trashed_by_id: principalId,
    });
    expect(trashIdea).toHaveBeenCalledWith(pool, actor, ideaId, 3, key);
  });

  it('normalizes absent conversion options and sends the task headers on success and replay', async () => {
    const result = await request({ method: 'POST', url: convert, headers });
    expect(result.statusCode).toBe(201);
    expect(result.headers).toMatchObject({
      location: `/api/v1/tasks/${taskId}`,
      etag: '"1"',
      'idempotency-replayed': 'false',
    });
    expect(result.json()).toEqual(task);
    expect(getIdea).toHaveBeenCalledWith(pool, actor, ideaId, 'write');
    expect(convertIdea).toHaveBeenCalledWith(pool, actor, ideaId, 3, key, {
      priority: 'normal',
      due_date: null,
    });
    vi.mocked(getIdea).mockResolvedValueOnce({
      ...idea,
      converted_at: instant,
      converted_by_id: principalId,
      converted_task_id: taskId,
      version: 4,
    });
    vi.mocked(convertIdea).mockResolvedValueOnce({
      value: task,
      replayed: true,
    });
    const replay = await request({
      method: 'POST',
      url: convert,
      headers,
      payload: {},
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers).toMatchObject({
      location: result.headers.location,
      etag: '"1"',
      'idempotency-replayed': 'true',
    });
    expect(replay.json()).toEqual(result.json());
    expect(convertIdea).toHaveBeenLastCalledWith(pool, actor, ideaId, 3, key, {
      priority: 'normal',
      due_date: null,
    });
  });

  it.each([
    [{ 'idempotency-key': key }, 'conflict_stale_version', 409],
    [{ ...headers, 'if-match': 'W/"3"' }, 'conflict_stale_version', 409],
    [{ 'if-match': '"3"' }, 'validation_failed', 400],
    [{ ...headers, 'idempotency-key': 'short' }, 'validation_failed', 400],
  ] as const)(
    'rejects malformed conversion preconditions %j',
    async (headers, code, status) => {
      const result = await request({ method: 'POST', url: convert, headers });
      expect(result.statusCode).toBe(status);
      expect(result.json().error.code).toBe(code);
      expect(convertIdea).not.toHaveBeenCalled();
    },
  );

  it.each([
    { origin_idea_id: ideaId },
    { title: 'Override source' },
    { due_date: '2027-02-29' },
    null,
  ])('rejects malformed conversion body %j', async (payload) => {
    const result = await request({
      method: 'POST',
      url: convert,
      headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });
    expect(result.statusCode).toBe(400);
    expect(convertIdea).not.toHaveBeenCalled();
  });

  it.each(['not_found', 'forbidden'] as const)(
    'checks current idea scope before conversion and replay (%s)',
    async (code) => {
      vi.mocked(getIdea).mockRejectedValueOnce(new DomainError(code));
      const result = await request({ method: 'POST', url: convert, headers });
      expect(result.statusCode).toBe(code === 'not_found' ? 404 : 403);
      expect(result.json().error.code).toBe(code);
      expect(convertIdea).not.toHaveBeenCalled();
    },
  );

  it.each([
    'conflict_idea_converted',
    'idea_trashed',
    'idempotency_conflict',
  ] as const)('returns a stable conversion conflict for %s', async (code) => {
    vi.mocked(convertIdea).mockRejectedValueOnce(new DomainError(code));
    const result = await request({
      method: 'POST',
      url: convert,
      headers,
      payload: {},
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().error.code).toBe(code);
    expect(result.headers['idempotency-replayed']).toBeUndefined();
  });

  it.each(['session', 'missing'] as const)(
    'requires valid current authentication and session CSRF (%s)',
    async (kind) => {
      vi.mocked(authenticateRequest).mockImplementationOnce(async (request) => {
        if (kind === 'missing')
          throw new AuthHttpError(
            401,
            'unauthenticated',
            'Authentication required.',
          );
        request.authIdentity = identity;
        request.authMethod = 'session';
        request.authActor = actor;
        return identity;
      });
      const result = await request({ method: 'POST', url: convert, headers });
      expect(result.statusCode).toBe(kind === 'session' ? 403 : 401);
      expect(getIdea).not.toHaveBeenCalled();
      expect(convertIdea).not.toHaveBeenCalled();
    },
  );
});
