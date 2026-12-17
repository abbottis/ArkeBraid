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
import { projectLabelSchema, taskSchema } from '@arkebraid/contracts';
import {
  authorizeProject,
  createProjectLabel,
  deleteProjectLabel,
  DomainError,
  getTask,
  listProjectLabels,
  setTaskLabels,
  updateProjectLabel,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  createProjectLabel: vi.fn(),
  deleteProjectLabel: vi.fn(),
  getTask: vi.fn(),
  listProjectLabels: vi.fn(),
  setTaskLabels: vi.fn(),
  updateProjectLabel: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, labelId, taskId, tokenId] = [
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
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Fixture task',
  description: '',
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
});
const label = projectLabelSchema.parse({
  id: labelId,
  workspace_id: workspaceId,
  project_id: projectId,
  name: 'Bug',
  color: 'red',
  description: '',
  version: 1,
  created_at: instant,
  updated_at: instant,
});
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const collection = `/api/v1/projects/${projectId}/labels`;
const detail = `${collection}/${labelId}`;
const taskLabels = `/api/v1/tasks/${taskId}/labels`;
const key = 'label-fixture-key-01';
const headers = { 'if-match': '"1"', 'idempotency-key': key };

describe('label HTTP integration', () => {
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
    vi.mocked(getTask).mockResolvedValue(task);
    vi.mocked(listProjectLabels).mockResolvedValue({
      labels: [label],
      returned: 1,
    });
    vi.mocked(createProjectLabel).mockResolvedValue({
      value: label,
      replayed: false,
    });
    vi.mocked(updateProjectLabel).mockResolvedValue({
      ...label,
      name: 'Renamed',
      version: 2,
    });
    vi.mocked(deleteProjectLabel).mockResolvedValue({
      value: label,
      replayed: false,
    });
    vi.mocked(setTaskLabels).mockResolvedValue({
      value: task,
      replayed: false,
    });
  });

  it('lists project labels under the read ACL', async () => {
    const list = await request({ method: 'GET', url: collection });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ labels: [label], returned: 1 });
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'read',
    );
    expect(listProjectLabels).toHaveBeenCalledWith(pool, actor, projectId);
  });

  it('creates a label with defaults and reports location, ETag and replay', async () => {
    const created = await request({
      method: 'POST',
      url: collection,
      headers: { 'idempotency-key': key },
      payload: { name: 'Bug' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers).toMatchObject({
      location: detail,
      etag: '"1"',
      'idempotency-replayed': 'false',
    });
    expect(created.json()).toEqual(label);
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'maintain',
    );
    expect(createProjectLabel).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      key,
      { name: 'Bug', color: 'slate', description: '' },
    );

    vi.mocked(createProjectLabel).mockResolvedValueOnce({
      value: label,
      replayed: true,
    });
    const replay = await request({
      method: 'POST',
      url: collection,
      headers: { 'idempotency-key': key },
      payload: { name: 'Bug' },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers).toMatchObject({
      location: detail,
      etag: '"1"',
      'idempotency-replayed': 'true',
    });
    expect(replay.json()).toEqual(label);
  });

  it('patches a label and returns the new ETag', async () => {
    const updated = await request({
      method: 'PATCH',
      url: detail,
      headers: { 'if-match': '"1"' },
      payload: { name: 'Renamed' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.headers.etag).toBe('"2"');
    expect(updated.json()).toEqual({ ...label, name: 'Renamed', version: 2 });
    expect(updateProjectLabel).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      labelId,
      1,
      { name: 'Renamed' },
    );
  });

  it('deletes a label with version and key and reports replay', async () => {
    const deleted = await request({
      method: 'DELETE',
      url: detail,
      headers,
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.headers).toMatchObject({
      etag: '"1"',
      'idempotency-replayed': 'false',
    });
    expect(deleted.json()).toEqual(label);
    expect(deleteProjectLabel).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      labelId,
      1,
      key,
    );

    vi.mocked(deleteProjectLabel).mockResolvedValueOnce({
      value: label,
      replayed: true,
    });
    const replay = await request({
      method: 'DELETE',
      url: detail,
      headers,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers).toMatchObject({
      etag: '"1"',
      'idempotency-replayed': 'true',
    });
    expect(replay.json()).toEqual(label);
  });

  it('replaces task labels with version and key and reports replay', async () => {
    const result = await request({
      method: 'PUT',
      url: taskLabels,
      headers,
      payload: { label_ids: [labelId] },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers).toMatchObject({
      etag: '"1"',
      'idempotency-replayed': 'false',
    });
    expect(result.json()).toEqual(task);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(setTaskLabels).toHaveBeenCalledWith(pool, actor, taskId, 1, key, {
      label_ids: [labelId],
    });

    vi.mocked(setTaskLabels).mockResolvedValueOnce({
      value: task,
      replayed: true,
    });
    const replay = await request({
      method: 'PUT',
      url: taskLabels,
      headers,
      payload: { label_ids: [] },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers).toMatchObject({
      etag: '"1"',
      'idempotency-replayed': 'true',
    });
    expect(replay.json()).toEqual(task);
  });

  it('rejects invalid label selectors', async () => {
    const patched = await request({
      method: 'PATCH',
      url: `${collection}/not-a-uuid`,
      headers: { 'if-match': '"1"' },
      payload: { name: 'Renamed' },
    });
    expect(patched.statusCode).toBe(400);
    expect(patched.json().error.code).toBe('validation_failed');
    const deleted = await request({
      method: 'DELETE',
      url: `${collection}/not-a-uuid`,
      headers,
    });
    expect(deleted.statusCode).toBe(400);
    expect(deleted.json().error.code).toBe('validation_failed');
    expect(updateProjectLabel).not.toHaveBeenCalled();
    expect(deleteProjectLabel).not.toHaveBeenCalled();
  });

  it.each([
    ['PATCH', detail, { 'if-match': '"1"' }, {}],
    ['PATCH', detail, { 'if-match': '"1"' }, { color: 'rainbow' }],
    ['POST', collection, { 'idempotency-key': key }, { name: '   ' }],
    [
      'POST',
      collection,
      { 'idempotency-key': key },
      { name: 'Bug', color: 'rainbow' },
    ],
    ['PUT', taskLabels, headers, { label_ids: ['not-a-uuid'] }],
  ] as const)(
    'rejects an invalid %s body',
    async (method, url, requestHeaders, payload) => {
      const result = await request({
        method,
        url,
        headers: requestHeaders,
        payload,
      });
      expect(result.statusCode).toBe(400);
      expect(result.json().error.code).toBe('validation_failed');
      expect(createProjectLabel).not.toHaveBeenCalled();
      expect(updateProjectLabel).not.toHaveBeenCalled();
      expect(setTaskLabels).not.toHaveBeenCalled();
    },
  );

  it('rejects a non-empty DELETE body', async () => {
    const result = await request({
      method: 'DELETE',
      url: detail,
      headers,
      payload: { unexpected: true },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(deleteProjectLabel).not.toHaveBeenCalled();
  });

  it('requires a current strong If-Match for versioned writes', async () => {
    for (const precondition of [undefined, 'W/"1"'] as const) {
      const partial =
        precondition === undefined ? {} : { 'if-match': precondition };
      const patched = await request({
        method: 'PATCH',
        url: detail,
        headers: partial,
        payload: { name: 'Renamed' },
      });
      expect(patched.statusCode).toBe(409);
      expect(patched.json().error.code).toBe('conflict_stale_version');
      const deleted = await request({
        method: 'DELETE',
        url: detail,
        headers: { ...partial, 'idempotency-key': key },
      });
      expect(deleted.statusCode).toBe(409);
      expect(deleted.json().error.code).toBe('conflict_stale_version');
      const replaced = await request({
        method: 'PUT',
        url: taskLabels,
        headers: { ...partial, 'idempotency-key': key },
        payload: { label_ids: [] },
      });
      expect(replaced.statusCode).toBe(409);
      expect(replaced.json().error.code).toBe('conflict_stale_version');
    }
    expect(updateProjectLabel).not.toHaveBeenCalled();
    expect(deleteProjectLabel).not.toHaveBeenCalled();
    expect(setTaskLabels).not.toHaveBeenCalled();
  });

  it.each(['createProjectLabel', 'updateProjectLabel'] as const)(
    'maps conflict_label_exists from %s to 409',
    async (operation) => {
      if (operation === 'createProjectLabel')
        vi.mocked(createProjectLabel).mockRejectedValueOnce(
          new DomainError('conflict_label_exists'),
        );
      else
        vi.mocked(updateProjectLabel).mockRejectedValueOnce(
          new DomainError('conflict_label_exists'),
        );
      const result =
        operation === 'createProjectLabel'
          ? await request({
              method: 'POST',
              url: collection,
              headers: { 'idempotency-key': key },
              payload: { name: 'Bug' },
            })
          : await request({
              method: 'PATCH',
              url: detail,
              headers: { 'if-match': '"1"' },
              payload: { name: 'Renamed' },
            });
      expect(result.statusCode).toBe(409);
      expect(result.json().error.code).toBe('conflict_label_exists');
    },
  );

  it('maps domain stale-version conflicts to 409 without replay state', async () => {
    vi.mocked(deleteProjectLabel).mockRejectedValueOnce(
      new DomainError('conflict_stale_version'),
    );
    const deleted = await request({
      method: 'DELETE',
      url: detail,
      headers,
    });
    expect(deleted.statusCode).toBe(409);
    expect(deleted.json().error.code).toBe('conflict_stale_version');
    expect(deleted.headers['idempotency-replayed']).toBeUndefined();

    vi.mocked(setTaskLabels).mockRejectedValueOnce(
      new DomainError('conflict_stale_version'),
    );
    const replaced = await request({
      method: 'PUT',
      url: taskLabels,
      headers,
      payload: { label_ids: [] },
    });
    expect(replaced.statusCode).toBe(409);
    expect(replaced.json().error.code).toBe('conflict_stale_version');
  });

  it('returns 404 when task labels reference an unknown or foreign label', async () => {
    vi.mocked(setTaskLabels).mockRejectedValueOnce(
      new DomainError('not_found'),
    );
    const result = await request({
      method: 'PUT',
      url: taskLabels,
      headers,
      payload: { label_ids: [labelId] },
    });
    expect(result.statusCode).toBe(404);
    expect(result.json().error.code).toBe('not_found');
  });
});
