import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthIdentity, Database } from '@arkebraid/db';
import {
  agentDetailResponseSchema,
  agentGrantResponseSchema,
  agentGrantRevokeResponseSchema,
  agentListResponseSchema,
  agentResponseSchema,
  agentTokenIssueResponseSchema,
  agentTokenRevokeResponseSchema,
} from '@arkebraid/contracts';
import { hashAgentToken } from './credentials.js';
import {
  createAgentForOwner,
  getAgentForOwner,
  issueAgentTokenForOwner,
  listAgentsForOwner,
  revokeAgentTokenForOwner,
  revokeProjectGrantForOwner,
  setProjectGrantForOwner,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { AuthHttpError } from './errors.js';
import { authenticateRequest } from './identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  createAgentForOwner: vi.fn(),
  getAgentForOwner: vi.fn(),
  issueAgentTokenForOwner: vi.fn(),
  listAgentsForOwner: vi.fn(),
  revokeAgentTokenForOwner: vi.fn(),
  revokeProjectGrantForOwner: vi.fn(),
  setProjectGrantForOwner: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const origin = 'https://api.example.test';

const ownerIdentity: AuthIdentity = {
  workspaceId,
  principalId: ownerId,
  kind: 'human',
  displayName: 'Fixture owner',
  credentialVersion: 1,
  workspaceRole: 'owner',
};
const ownerActor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session' as const,
    credentialVersion: 1,
    sessionHash: 'a'.repeat(64),
    generation: '1',
  },
};

const agentIdentity: AuthIdentity = {
  workspaceId,
  principalId: agentId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId,
};
const agentActor = {
  workspaceId,
  principalId: agentId,
  proof: {
    kind: 'api_token' as const,
    tokenId,
    tokenHash: 'b'.repeat(64),
  },
};

const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];

function ownerSession(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = ownerIdentity;
    request.authMethod = 'session';
    request.authActor = ownerActor;
    return ownerIdentity;
  });
}

function agentBearer(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = agentIdentity;
    request.authMethod = 'bearer';
    request.authActor = agentActor;
    return agentIdentity;
  });
}

describe('owner agent administration HTTP boundary', () => {
  let app: FastifyInstance;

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

  afterAll(async () => app.close());

  beforeEach(() => {
    vi.mocked(listAgentsForOwner).mockResolvedValue({
      agents: [
        {
          id: agentId,
          name: 'Fixture agent',
          status: 'active',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
        },
      ],
    });
    vi.mocked(getAgentForOwner).mockResolvedValue({
      detail: {
        agent: {
          id: agentId,
          name: 'Fixture agent',
          status: 'active',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
        },
        tokens: [],
        grants: [],
      },
    });
    vi.mocked(createAgentForOwner).mockResolvedValue({
      agent: {
        id: agentId,
        name: 'Fixture agent',
        status: 'active',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    });
    vi.mocked(issueAgentTokenForOwner).mockResolvedValue({
      token: {
        id: tokenId,
        agentId,
        label: 'Browser token',
        expiresAt: new Date('2026-02-01T00:00:00.000Z'),
        revokedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    vi.mocked(revokeAgentTokenForOwner).mockResolvedValue({
      tokenId,
      revoked: true,
    });
    vi.mocked(setProjectGrantForOwner).mockResolvedValue({
      grant: {
        projectId,
        projectName: 'Fixture project',
        level: 'write',
        pullEnabled: true,
      },
      changed: true,
    });
    vi.mocked(revokeProjectGrantForOwner).mockResolvedValue({
      projectId,
      agentId,
      revoked: true,
    });
  });

  it('denies an anonymous request before any domain work', async () => {
    vi.mocked(authenticateRequest).mockRejectedValueOnce(
      new AuthHttpError(401, 'unauthenticated', 'Authentication required.'),
    );
    const response = await app.inject({ method: 'GET', url: '/api/v1/agents' });
    expect(response.statusCode).toBe(401);
    expect(listAgentsForOwner).not.toHaveBeenCalled();
  });

  it('lists agents for a live owner session with no-store and the canonical origin', async () => {
    ownerSession();
    const response = await app.inject({ method: 'GET', url: '/api/v1/agents' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json();
    expect(body).toEqual({
      agents: [
        {
          id: agentId,
          name: 'Fixture agent',
          status: 'active',
          created_at: '2026-01-02T00:00:00.000Z',
        },
      ],
      api_origin: origin,
    });
    expect(agentListResponseSchema.safeParse(body).success).toBe(true);
    expect(listAgentsForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      ownerActor,
    );
  });

  it('passes an API-token actor to the domain, which owns the authorization decision', async () => {
    agentBearer();
    const response = await app.inject({ method: 'GET', url: '/api/v1/agents' });
    expect(response.statusCode).toBe(200);
    expect(listAgentsForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
    );
  });

  it('rejects a cookie-session mutation without a CSRF token', async () => {
    ownerSession();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: { name: 'New agent' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'forbidden' });
    expect(createAgentForOwner).not.toHaveBeenCalled();
  });

  it('creates an agent through the domain for a bearer owner session', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: { name: 'New agent' },
    });
    expect(response.statusCode).toBe(200);
    expect(createAgentForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      'New agent',
    );
    const body = response.json();
    expect(body).toEqual({
      agent: {
        id: agentId,
        name: 'Fixture agent',
        status: 'active',
        created_at: '2026-01-02T00:00:00.000Z',
      },
    });
    expect(agentResponseSchema.safeParse(body).success).toBe(true);
  });

  it('returns the flat agent detail contract with snake_case tokens and grants', async () => {
    ownerSession();
    vi.mocked(getAgentForOwner).mockResolvedValueOnce({
      detail: {
        agent: {
          id: agentId,
          name: 'Fixture agent',
          status: 'active',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
        },
        tokens: [
          {
            id: tokenId,
            agentId,
            label: 'Browser token',
            expiresAt: new Date('2026-02-01T00:00:00.000Z'),
            revokedAt: null,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ],
        grants: [
          {
            projectId,
            projectName: 'Fixture project',
            level: 'write',
            pullEnabled: true,
          },
        ],
      },
    });
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/agents/${agentId}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toEqual({
      agent: {
        id: agentId,
        name: 'Fixture agent',
        status: 'active',
        created_at: '2026-01-02T00:00:00.000Z',
      },
      tokens: [
        {
          id: tokenId,
          agent_id: agentId,
          label: 'Browser token',
          expires_at: '2026-02-01T00:00:00.000Z',
          revoked_at: null,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      grants: [
        {
          project_id: projectId,
          project_name: 'Fixture project',
          level: 'write',
          pull_enabled: true,
        },
      ],
    });
    expect(agentDetailResponseSchema.safeParse(body).success).toBe(true);
    expect(body.detail).toBeUndefined();
  });

  it('rejects an invalid agent name without touching the domain', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      headers: { 'x-csrf-token': 'fixture' },
      payload: { name: '' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'validation_failed' });
    expect(createAgentForOwner).not.toHaveBeenCalled();
  });

  it('discloses a token once and passes only its digest to the domain', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/agents/${agentId}/tokens`,
      payload: {
        label: 'Browser token',
        expires_at: '2026-02-01T00:00:00.000Z',
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json() as {
      token: { id: string };
      token_value: string;
      api_origin: string;
    };
    expect(body.token_value).toMatch(/^ab_[A-Za-z0-9_-]{43}$/);
    expect(body.api_origin).toBe(origin);
    expect(body.token).toEqual({
      id: tokenId,
      agent_id: agentId,
      label: 'Browser token',
      expires_at: '2026-02-01T00:00:00.000Z',
      revoked_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
    });
    expect(agentTokenIssueResponseSchema.safeParse(body).success).toBe(true);
    // The once-only raw value must not reappear in the persisted metadata.
    expect(JSON.stringify(body.token)).not.toContain(body.token_value);
    expect(issueAgentTokenForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      {
        agentId,
        tokenHash: hashAgentToken(body.token_value),
        label: 'Browser token',
        expiresAt: new Date('2026-02-01T00:00:00.000Z'),
      },
    );
  });

  it('revokes a token and rejects a body on the command', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/agents/${agentId}/tokens/${tokenId}/revoke`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toEqual({ token_id: tokenId, revoked: true });
    expect(agentTokenRevokeResponseSchema.safeParse(body).success).toBe(true);
    expect(revokeAgentTokenForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      agentId,
      tokenId,
    );

    const withBody = await app.inject({
      method: 'POST',
      url: `/api/v1/agents/${agentId}/tokens/${tokenId}/revoke`,
      payload: {},
    });
    expect(withBody.statusCode).toBe(400);
  });

  it('grants and revokes project access through the domain', async () => {
    agentBearer();
    const grant = await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${projectId}/grants/${agentId}`,
      payload: { level: 'write', pull_enabled: true },
    });
    expect(grant.statusCode).toBe(200);
    const grantBody = grant.json();
    expect(grantBody).toEqual({
      grant: {
        project_id: projectId,
        project_name: 'Fixture project',
        level: 'write',
        pull_enabled: true,
      },
      changed: true,
    });
    expect(agentGrantResponseSchema.safeParse(grantBody).success).toBe(true);
    expect(setProjectGrantForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      { projectId, agentId, level: 'write', pullEnabled: true },
    );

    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}/grants/${agentId}`,
    });
    expect(revoke.statusCode).toBe(200);
    const revokeBody = revoke.json();
    expect(revokeBody).toEqual({
      project_id: projectId,
      agent_id: agentId,
      revoked: true,
    });
    expect(agentGrantRevokeResponseSchema.safeParse(revokeBody).success).toBe(
      true,
    );
    expect(revokeProjectGrantForOwner).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      projectId,
      agentId,
    );
  });

  it('rejects a grant that requests pull without write', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${projectId}/grants/${agentId}`,
      headers: { 'x-csrf-token': 'fixture' },
      payload: { level: 'read', pull_enabled: true },
    });
    expect(response.statusCode).toBe(400);
    expect(setProjectGrantForOwner).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin request and unsupported query fields', async () => {
    ownerSession();
    const crossOrigin = await app.inject({
      method: 'GET',
      url: '/api/v1/agents',
      headers: { origin: 'https://evil.example.test' },
    });
    expect(crossOrigin.statusCode).toBe(403);

    const query = await app.inject({
      method: 'GET',
      url: '/api/v1/agents?limit=1',
    });
    expect(query.statusCode).toBe(400);
  });
});
