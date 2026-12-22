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
import { decisionDetailSchema } from '@arkebraid/contracts';
import * as contracts from '@arkebraid/contracts';
import {
  acceptDecision,
  authorizeProject,
  createDecision,
  getDecision,
  listDecisionActivity,
  listDecisionHistory,
  listDecisionRevisions,
  listDecisions,
  rejectDecision,
  searchProjectDecisions,
  supersedeDecision,
  updateDecision,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  acceptDecision: vi.fn(),
  authorizeProject: vi.fn(),
  createDecision: vi.fn(),
  getDecision: vi.fn(),
  listDecisionActivity: vi.fn(),
  listDecisionHistory: vi.fn(),
  listDecisionRevisions: vi.fn(),
  listDecisions: vi.fn(),
  rejectDecision: vi.fn(),
  searchProjectDecisions: vi.fn(),
  supersedeDecision: vi.fn(),
  updateDecision: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId, decisionId] = [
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
const decision = decisionDetailSchema.parse({
  id: decisionId,
  workspace_id: workspaceId,
  project_id: projectId,
  revision: 1,
  state: 'proposed',
  title: 'Ship staged ordering',
  body: 'Body',
  origin: {
    origin_kind: 'prose',
    origin_question_id: null,
    origin_answer_revision: null,
  },
  predecessor_id: null,
  successor_id: null,
  version: 1,
  created_by_id: principalId,
  created_by: { id: principalId, kind: 'human', display_name: 'Ada' },
  created_at: instant,
  updated_at: instant,
  links: [],
});
const envelope = { decision };
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const base = `/api/v1/projects/${projectId}/decisions`;
const key = 'decision-fixture-key-01';

describe('decision HTTP integration', () => {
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
    vi.mocked(createDecision).mockResolvedValue({
      value: envelope,
      replayed: false,
    });
    vi.mocked(updateDecision).mockResolvedValue({
      value: envelope,
      replayed: false,
    });
    vi.mocked(acceptDecision).mockResolvedValue({
      value: envelope,
      replayed: false,
    });
    vi.mocked(rejectDecision).mockResolvedValue({
      value: envelope,
      replayed: false,
    });
    vi.mocked(supersedeDecision).mockResolvedValue({
      value: envelope,
      replayed: false,
    });
    vi.mocked(getDecision).mockResolvedValue(decision);
    vi.mocked(listDecisions).mockResolvedValue({
      decisions: [decision],
      returned: 1,
      next_cursor: null,
    });
    vi.mocked(listDecisionHistory).mockResolvedValue({
      decision_id: decisionId,
      history: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(listDecisionRevisions).mockResolvedValue({
      decision_id: decisionId,
      revisions: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(listDecisionActivity).mockResolvedValue({
      activity: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(searchProjectDecisions).mockResolvedValue({
      items: [],
      returned: 0,
      next_cursor: null,
    });
  });

  it('lists decisions with the project read policy', async () => {
    const result = await request({ method: 'GET', url: base });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      decisions: [{ id: decisionId }],
      returned: 1,
    });
    expect(
      contracts.decisionListResponseSchema.safeParse(result.json()).success,
    ).toBe(true);
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'read',
    );
    expect(listDecisions).toHaveBeenCalledWith(pool, actor, projectId, {
      limit: 25,
    });
  });

  it('creates a decision with a project write policy and a project Location', async () => {
    const result = await request({
      method: 'POST',
      url: base,
      headers: { 'idempotency-key': key },
      payload: { title: 'Ship staged ordering' },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`${base}/${decisionId}`);
    expect(result.headers.etag).toBe('"1"');
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'write',
    );
  });

  it('revises a decision with the project write policy', async () => {
    const result = await request({
      method: 'PATCH',
      url: `${base}/${decisionId}`,
      headers: { 'idempotency-key': key, 'if-match': '"1"' },
      payload: { body: 'Revised body' },
    });
    expect(result.statusCode).toBe(200);
    expect(updateDecision).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      decisionId,
      1,
      { body: 'Revised body' },
      key,
    );
  });

  it('requires project maintain for accept, reject and supersede', async () => {
    for (const action of ['accept', 'reject'] as const) {
      const result = await request({
        method: 'POST',
        url: `${base}/${decisionId}/${action}`,
        headers: { 'idempotency-key': key, 'if-match': '"1"' },
        payload: { reason: 'reasoned' },
      });
      expect(result.statusCode).toBe(200);
      expect(authorizeProject).toHaveBeenCalledWith(
        pool,
        actor,
        projectId,
        'maintain',
      );
    }
    const supersede = await request({
      method: 'POST',
      url: `${base}/${decisionId}/supersede`,
      headers: { 'idempotency-key': key, 'if-match': '"1"' },
      payload: { title: 'Next decision', reason: 'superseded' },
    });
    expect(supersede.statusCode).toBe(200);
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'maintain',
    );
  });

  it('exposes history, revisions, activity and scoped search as reads', async () => {
    const reads: Array<[string, unknown]> = [
      [`${base}/${decisionId}`, getDecision],
      [`${base}/${decisionId}/history`, listDecisionHistory],
      [`${base}/${decisionId}/revisions`, listDecisionRevisions],
      [
        `/api/v1/projects/${projectId}/decision-activity?limit=10`,
        listDecisionActivity,
      ],
      [
        `/api/v1/projects/${projectId}/decision-search?q=ship`,
        searchProjectDecisions,
      ],
    ];
    for (const [url, handler] of reads) {
      const result = await request({ method: 'GET', url });
      expect(result.statusCode).toBe(200);
      expect(handler).toHaveBeenCalled();
    }
  });

  it('rejects an invalid list query', async () => {
    const result = await request({ method: 'GET', url: `${base}?limit=999` });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
  });
});
