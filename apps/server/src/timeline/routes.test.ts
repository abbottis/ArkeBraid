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
import { timelineListResponseSchema } from '@arkebraid/contracts';
import { authorizeProject, listTimeline, type Actor } from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';
import { classifyAgentRoute } from '../authorization/route-capabilities.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  listTimeline: vi.fn(),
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

const entries = timelineListResponseSchema.parse({
  entries: [
    {
      kind: 'milestone',
      id: milestoneId,
      date: '2028-03-04',
      title: 'Launch',
    },
    {
      kind: 'task',
      id: taskId,
      date: '2028-03-04',
      title: 'Write the plan',
      number: 4,
      lifecycle: 'done',
      prerequisite_ids: [],
    },
  ],
  returned: 2,
  has_undated_tasks: true,
  dependencies_incomplete: false,
  next_cursor: 'ZmFrZS1jdXJzb3I',
});

const base = `/api/v1/projects/${projectId}/timeline`;
const valid = '?from_date=2028-03-01&to_date=2028-03-31';

describe('timeline HTTP integration', () => {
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
    vi.mocked(listTimeline).mockResolvedValue(entries);
  });

  it('lists the chronological projection with the project read policy', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}${valid}&limit=2&lifecycle=open`,
    });
    expect(result.statusCode).toBe(200);
    expect(listTimeline).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      expect.objectContaining({
        from_date: '2028-03-01',
        to_date: '2028-03-31',
        limit: 2,
        lifecycle: 'open',
      }),
    );
    expect(timelineListResponseSchema.parse(result.json())).toEqual(entries);
  });

  it('passes the cursor through unchanged', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}${valid}&cursor=ZmFrZS1jdXJzb3I`,
    });
    expect(result.statusCode).toBe(200);
    expect(listTimeline).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      expect.objectContaining({ cursor: 'ZmFrZS1jdXJzb3I' }),
    );
  });

  it('rejects missing, reversed, over-long and unsupported queries', async () => {
    for (const query of [
      '?to_date=2028-03-31',
      '?from_date=2028-03-01',
      '?from_date=2028-03-02&to_date=2028-03-01',
      '?from_date=2028-01-01&to_date=2029-01-01',
      '?from_date=2028-03-01&to_date=2028-03-31&limit=0',
      `${valid}&archived=true`,
      `${valid}&lifecycle=blocked`,
      `${valid}&assignee=mine`,
    ]) {
      const result = await request({ method: 'GET', url: `${base}${query}` });
      expect(result.statusCode).toBe(400);
      expect(result.json()).toMatchObject({
        error: { code: 'validation_failed' },
      });
    }
    expect(listTimeline).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated caller', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue(undefined as never);
    const result = await request({ method: 'GET', url: `${base}${valid}` });
    expect(result.statusCode).toBe(401);
  });

  it('is a plain read for the agent capability matrix', () => {
    expect(
      classifyAgentRoute(
        'GET /api/v1/projects/:project_id/timeline',
        'project:read',
      ),
    ).toBe('read');
  });
});
