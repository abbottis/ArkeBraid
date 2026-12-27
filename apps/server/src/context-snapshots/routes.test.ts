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
  contextPolicySchema,
  contextSnapshotReadSchema,
} from '@arkebraid/contracts';
import {
  authorizeProject,
  currentContextPolicy,
  getClaimContext,
  getTask,
  setContextPolicy,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  currentContextPolicy: vi.fn(),
  getClaimContext: vi.fn(),
  getTask: vi.fn(),
  setContextPolicy: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, taskId, tokenId, generation] = [
  1, 2, 3, 4, 5, 6,
].map(id) as [string, string, string, string, string, string];
const origin = 'https://api.example.test';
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
const project = { id: projectId, workspace_id: workspaceId };
const task = { id: taskId, workspace_id: workspaceId, project_id: projectId };
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];

const policy = contextPolicySchema.parse({
  project_id: projectId,
  mode: 'disabled',
  revision_id: null,
  revision_version: null,
  actor_id: null,
  changed_at: null,
});
const read = contextSnapshotReadSchema.parse({
  state: 'captured',
  task_id: taskId,
  generation,
  schema_version: 1,
  captured_at: '2026-12-16T00:00:00.000Z',
  author_id: principalId,
  project_version: 4,
  task_version: 7,
  metadata: {
    decisions: [],
    dependencies: [],
    handoffs: [],
    artifacts: [],
    evidence: [],
    redacted_cross_project: false,
    truncated_sections: [],
    missing_sections: [],
  },
  text: { state: 'restricted' },
});

const policyBase = `/api/v1/projects/${projectId}/context-policy`;
const contextBase = `/api/v1/tasks/${taskId}/claim-context/${generation}`;

describe('context-snapshot HTTP integration', () => {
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
    vi.mocked(authorizeProject).mockResolvedValue(project as never);
    vi.mocked(getTask).mockResolvedValue(task as never);
    vi.mocked(currentContextPolicy).mockResolvedValue(policy);
    vi.mocked(getClaimContext).mockResolvedValue(read);
    vi.mocked(setContextPolicy).mockResolvedValue({
      replayed: false,
      value: policy,
    });
  });

  it('reads the default-off policy through the project read policy', async () => {
    const result = await request({ method: 'GET', url: policyBase });
    expect(result.statusCode).toBe(200);
    expect(currentContextPolicy).toHaveBeenCalledWith(pool, actor, projectId);
    expect(contextPolicySchema.parse(result.json())).toEqual(policy);
  });

  it('toggles the policy with the owner policy, version and idempotency key', async () => {
    const result = await request({
      method: 'PUT',
      url: policyBase,
      headers: {
        'idempotency-key': 'context-toggle-1',
        'if-match': '"1"',
      },
      payload: { mode: 'enabled' },
    });
    expect(result.statusCode).toBe(200);
    expect(setContextPolicy).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      1,
      'context-toggle-1',
      { mode: 'enabled' },
    );
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(contextPolicySchema.parse(result.json())).toEqual(policy);
  });

  it('rejects an unsupported policy body before the domain', async () => {
    const result = await request({
      method: 'PUT',
      url: policyBase,
      headers: { 'idempotency-key': 'context-toggle-2' },
      payload: { mode: 'review' },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json()).toMatchObject({
      error: { code: 'validation_failed' },
    });
    expect(setContextPolicy).not.toHaveBeenCalled();
  });

  it('reads one exact claim generation through the task read policy', async () => {
    const result = await request({ method: 'GET', url: contextBase });
    expect(result.statusCode).toBe(200);
    expect(getClaimContext).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      generation,
    );
    expect(contextSnapshotReadSchema.parse(result.json())).toEqual(read);
  });

  it('refuses an unauthenticated caller on every route', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue(undefined as never);
    for (const options of [
      { method: 'GET', url: policyBase },
      { method: 'GET', url: contextBase },
    ] as const) {
      const result = await request(options);
      expect(result.statusCode).toBe(401);
    }
  });
});
