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
import { taskExternalLinkSchema, taskSchema } from '@arkebraid/contracts';
import {
  addTaskLink,
  DomainError,
  getTask,
  listTaskLinks,
  removeTaskLink,
  syncTaskLinkStatus,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  addTaskLink: vi.fn(),
  getTask: vi.fn(),
  listTaskLinks: vi.fn(),
  removeTaskLink: vi.fn(),
  syncTaskLinkStatus: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, taskId, linkId, tokenId] = [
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
const link = taskExternalLinkSchema.parse({
  id: linkId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  progress_id: null,
  provider: 'github',
  kind: 'pull_request',
  repo_owner: 'fixture-owner',
  repo_name: 'fixture-repo',
  external_ref: '12',
  url: 'https://github.com/fixture-owner/fixture-repo/pull/12',
  title: '',
  cached_state: 'open',
  cached_synced_at: null,
  created_by_id: principalId,
  created_at: instant,
});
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
const collection = `/api/v1/tasks/${taskId}/links`;
const detail = `${collection}/${linkId}`;
const sync = `${detail}/sync`;
const key = 'link-fixture-key-01';
const headers = { 'if-match': '"1"', 'idempotency-key': key };
const ref = 'https://github.com/fixture-owner/fixture-repo/pull/12';

describe('task link HTTP integration', () => {
  let app: FastifyInstance;
  const request = (options: InjectOptions) => app.inject(options);
  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: { ...config, githubReadonlyToken: 'ghp_fixture_token' },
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
    vi.mocked(getTask).mockResolvedValue(task);
    vi.mocked(listTaskLinks).mockResolvedValue({ links: [link], returned: 1 });
    vi.mocked(addTaskLink).mockResolvedValue({ value: link, replayed: false });
    vi.mocked(removeTaskLink).mockResolvedValue({
      value: link,
      replayed: true,
    });
    vi.mocked(syncTaskLinkStatus).mockResolvedValue(link);
  });

  it('lists task links under the read ACL', async () => {
    const result = await request({ method: 'GET', url: collection });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ links: [link], returned: 1 });
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'read');
    expect(listTaskLinks).toHaveBeenCalledWith(pool, actor, taskId);
  });

  it('creates a link and reports location and replay state', async () => {
    const result = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: { ref },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(
      `/api/v1/tasks/${taskId}/links/${linkId}`,
    );
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.json()).toEqual(link);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(addTaskLink).toHaveBeenCalledWith(pool, actor, taskId, 1, key, {
      ref,
      progress_id: null,
      title: '',
    });
  });

  it('removes a link with version and key and reports replay', async () => {
    const result = await request({ method: 'DELETE', url: detail, headers });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('true');
    expect(result.json()).toEqual(link);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(removeTaskLink).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      linkId,
      1,
      key,
    );
  });

  it('syncs a link with the configured read-only GitHub token', async () => {
    const result = await request({ method: 'POST', url: sync });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual(link);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(syncTaskLinkStatus).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      linkId,
      { githubToken: 'ghp_fixture_token' },
    );
  });

  it('maps conflict_link_exists from addTaskLink to 409', async () => {
    vi.mocked(addTaskLink).mockRejectedValueOnce(
      new DomainError('conflict_link_exists'),
    );
    const result = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: { ref },
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().error.code).toBe('conflict_link_exists');
  });

  it('rejects an invalid link selector', async () => {
    const deleted = await request({
      method: 'DELETE',
      url: `${collection}/not-a-uuid`,
      headers,
    });
    expect(deleted.statusCode).toBe(400);
    expect(deleted.json().error.code).toBe('validation_failed');
    const synced = await request({
      method: 'POST',
      url: `${collection}/not-a-uuid/sync`,
    });
    expect(synced.statusCode).toBe(400);
    expect(synced.json().error.code).toBe('validation_failed');
    expect(removeTaskLink).not.toHaveBeenCalled();
    expect(syncTaskLinkStatus).not.toHaveBeenCalled();
  });

  it('rejects an empty link ref', async () => {
    const result = await request({
      method: 'POST',
      url: collection,
      headers,
      payload: { ref: '   ' },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(addTaskLink).not.toHaveBeenCalled();
  });

  it('maps a GitHub failure during sync to 503', async () => {
    vi.mocked(syncTaskLinkStatus).mockRejectedValueOnce(
      new DomainError('service_unavailable'),
    );
    const result = await request({ method: 'POST', url: sync });
    expect(result.statusCode).toBe(503);
    expect(result.json().error.code).toBe('service_unavailable');
  });
});
