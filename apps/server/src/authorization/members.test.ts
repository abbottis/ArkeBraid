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
  identityResponseSchema,
  projectMemberListResponseSchema,
  projectMemberSchema,
  projectMemberRevokeResponseSchema,
} from '@arkebraid/contracts';
import {
  authorizeProject,
  DomainError,
  listProjectMembers,
  removeProjectMember,
  setProjectMemberRole,
  type Actor,
  type Project,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  listProjectMembers: vi.fn(),
  removeProjectMember: vi.fn(),
  setProjectMemberRole: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, memberPrincipalId, tokenId] = [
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
  workspaceRole: 'member',
  tokenId,
};
const project: Project = {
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
    mode: 'advisory',
    require_description: true,
    require_acceptance_criteria: false,
  },
  status: 'active',
  version: 2,
  created_at: instant,
  updated_at: instant,
};
const member = projectMemberSchema.parse({
  principal_id: memberPrincipalId,
  display_name: 'Fixture member',
  status: 'active',
  role: 'maintainer',
});
const memberList = projectMemberListResponseSchema.parse({
  members: [member],
  available_humans: [],
  returned: 1,
});
const revoke = projectMemberRevokeResponseSchema.parse({
  project_id: projectId,
  principal_id: memberPrincipalId,
  revoked: true,
});
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const collection = `/api/v1/projects/${projectId}/members`;
const detail = `${collection}/${memberPrincipalId}`;

describe('project member HTTP integration', () => {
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
    vi.mocked(listProjectMembers).mockResolvedValue(memberList);
    vi.mocked(setProjectMemberRole).mockResolvedValue(member);
    vi.mocked(removeProjectMember).mockResolvedValue(revoke);
  });

  it('lists project members under the maintain ACL without caching', async () => {
    const list = await request({ method: 'GET', url: collection });
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json()).toEqual(memberList);
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'maintain',
    );
    expect(listProjectMembers).toHaveBeenCalledWith(pool, actor, projectId);
  });

  it('sets a member role from the validated grant body', async () => {
    const result = await request({
      method: 'PUT',
      url: detail,
      payload: { role: 'maintainer' },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual(member);
    expect(setProjectMemberRole).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      memberPrincipalId,
      { role: 'maintainer' },
    );
  });

  it('rejects an invalid member role before touching the domain', async () => {
    const result = await request({
      method: 'PUT',
      url: detail,
      payload: { role: 'invalid' },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(setProjectMemberRole).not.toHaveBeenCalled();
  });

  it('revokes a member and reports the revocation', async () => {
    const result = await request({ method: 'DELETE', url: detail });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual(revoke);
    expect(removeProjectMember).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      memberPrincipalId,
    );
  });

  it('rejects a non-empty DELETE body before touching the domain', async () => {
    const result = await request({
      method: 'DELETE',
      url: detail,
      payload: { unexpected: true },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(removeProjectMember).not.toHaveBeenCalled();
  });

  it('maps a domain forbidden decision to 403', async () => {
    vi.mocked(authorizeProject).mockRejectedValueOnce(
      new DomainError('forbidden'),
    );
    const result = await request({ method: 'GET', url: collection });
    expect(result.statusCode).toBe(403);
    expect(result.json().error.code).toBe('forbidden');
    expect(listProjectMembers).not.toHaveBeenCalled();
  });

  it('returns the authenticated workspace role from /me', async () => {
    const result = await request({ method: 'GET', url: '/api/v1/me' });
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(identityResponseSchema.parse(result.json())).toEqual({
      principal: {
        id: principalId,
        workspace_id: workspaceId,
        kind: 'agent',
        display_name: 'Fixture agent',
      },
      workspace_role: 'member',
    });
  });
});
