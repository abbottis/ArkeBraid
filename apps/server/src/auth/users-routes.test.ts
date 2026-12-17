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
  acceptInviteResponseSchema,
  type UserInvitation,
  userInvitationSchema,
  workspaceUserListResponseSchema,
  workspaceUserStateResponseSchema,
} from '@arkebraid/contracts';
import {
  acceptUserInvitation,
  createUserInvitation,
  disableWorkspaceUser,
  DomainError,
  listWorkspaceUsers,
  revokeUserInvitation,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { AuthHttpError } from './errors.js';
import { authenticateRequest } from './identity.js';
import { verifyPassword } from './password.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  acceptUserInvitation: vi.fn(),
  createUserInvitation: vi.fn(),
  disableWorkspaceUser: vi.fn(),
  listWorkspaceUsers: vi.fn(),
  revokeUserInvitation: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const agentId = '00000000-0000-4000-8000-000000000004';
const invitationId = '00000000-0000-4000-8000-000000000005';
const tokenId = '00000000-0000-4000-8000-000000000006';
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

const memberIdentity: AuthIdentity = {
  workspaceId,
  principalId: memberId,
  kind: 'human',
  displayName: 'Fixture member',
  credentialVersion: 1,
  workspaceRole: 'member',
};
const memberActor = {
  workspaceId,
  principalId: memberId,
  proof: {
    kind: 'session' as const,
    credentialVersion: 1,
    sessionHash: 'c'.repeat(64),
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

const invitation: UserInvitation = {
  id: invitationId,
  login: 'new.user',
  display_name: 'New User',
  project_id: null,
  project_role: null,
  state: 'pending',
  expires_at: '2026-01-09T00:00:00.000Z',
  accepted_at: null,
  revoked_at: null,
  created_at: '2026-01-02T00:00:00.000Z',
};

// The HTTP boundary persists sessions through the auth store, so the fake pool
// keeps session rows keyed by the store's session hash and answers the rate
// limiter with a single in-window hit.
const sessions = new Map<string, unknown>();
const query = vi.fn(
  async (q: {
    text: string;
    values?: unknown[];
  }): Promise<{ rows: unknown[]; rowCount: number }> => {
    const text = q.text;
    const values = q.values ?? [];
    if (text.startsWith('SELECT data FROM sessions')) {
      const key = String(values[0]);
      const data = sessions.get(key);
      return data === undefined
        ? { rows: [], rowCount: 0 }
        : { rows: [{ data }], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO sessions')) {
      const key = String(values[0]);
      sessions.set(
        key,
        typeof values[4] === 'string' ? JSON.parse(values[4]) : {},
      );
      return { rows: [{ session_hash: values[0] }], rowCount: 1 };
    }
    if (text.startsWith('UPDATE sessions')) {
      sessions.set(
        String(values[0]),
        typeof values[4] === 'string' ? JSON.parse(values[4]) : {},
      );
      return { rows: [{ session_hash: values[0] }], rowCount: 1 };
    }
    if (text.startsWith('DELETE FROM sessions')) {
      sessions.delete(String(values[0]));
      return { rows: [], rowCount: 0 };
    }
    return { rows: [{ current: 1, ttl: 60_000 }], rowCount: 1 };
  },
);
const pool = { query } as unknown as Database['pool'];

function ownerSession(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = ownerIdentity;
    request.authMethod = 'session';
    request.authActor = ownerActor;
    return ownerIdentity;
  });
}

function memberSession(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = memberIdentity;
    request.authMethod = 'session';
    request.authActor = memberActor;
    return memberIdentity;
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

/** Fetch a short-lived anonymous session and its CSRF token for cookie writes. */
async function csrfSession(
  app: FastifyInstance,
): Promise<{ cookie: string; csrfToken: string }> {
  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/csrf',
  });
  expect(response.statusCode).toBe(200);
  const raw = response.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? raw[0] : String(raw);
  const cookie = setCookie!.split(';')[0]!;
  const csrfToken = (response.json() as { csrf_token: string }).csrf_token;
  return { cookie, csrfToken };
}

describe('workspace user administration HTTP boundary', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: {
          origin,
          sessionSecret: 'fixture-only-session-secret-private-0123456789',
          cookieSecure: false,
          trustedProxies: [],
        },
      },
    });
    await app.ready();
  });

  afterAll(async () => app.close());

  beforeEach(() => {
    vi.mocked(listWorkspaceUsers).mockResolvedValue({
      users: [
        {
          principal_id: ownerId,
          display_name: 'Fixture owner',
          status: 'active',
          workspace_role: 'owner',
          login: 'owner@example.test',
          project_count: 2,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      invitations: [],
      returned: 1,
    });
    vi.mocked(createUserInvitation).mockResolvedValue({
      invitation,
      invite_token: 'ab_inv_fixture_invitation_token_value',
    });
    vi.mocked(revokeUserInvitation).mockResolvedValue(invitation);
    vi.mocked(disableWorkspaceUser).mockResolvedValue({
      principal_id: memberId,
      status: 'disabled',
    });
    vi.mocked(acceptUserInvitation).mockResolvedValue({
      principal: {
        id: memberId,
        workspace_id: workspaceId,
        kind: 'human',
        display_name: 'New User',
      },
      workspace_role: 'member',
    });
  });

  it('denies an anonymous request before any domain work', async () => {
    vi.mocked(authenticateRequest).mockRejectedValueOnce(
      new AuthHttpError(401, 'unauthenticated', 'Authentication required.'),
    );
    const response = await app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(response.statusCode).toBe(401);
    expect(listWorkspaceUsers).not.toHaveBeenCalled();
  });

  it('lists workspace users for a live owner session', async () => {
    ownerSession();
    const response = await app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json();
    expect(body).toEqual({
      users: [
        {
          principal_id: ownerId,
          display_name: 'Fixture owner',
          status: 'active',
          workspace_role: 'owner',
          login: 'owner@example.test',
          project_count: 2,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      invitations: [],
      returned: 1,
    });
    expect(workspaceUserListResponseSchema.safeParse(body).success).toBe(true);
    expect(listWorkspaceUsers).toHaveBeenCalledExactlyOnceWith(
      pool,
      ownerActor,
    );
  });

  it('rejects a member session with 403 forbidden', async () => {
    memberSession();
    vi.mocked(listWorkspaceUsers).mockRejectedValueOnce(
      new DomainError('forbidden'),
    );
    const response = await app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'forbidden' });
    expect(listWorkspaceUsers).toHaveBeenCalledExactlyOnceWith(
      pool,
      memberActor,
    );
  });

  it('rejects an agent bearer token with 403 forbidden', async () => {
    agentBearer();
    vi.mocked(listWorkspaceUsers).mockRejectedValueOnce(
      new DomainError('forbidden'),
    );
    const response = await app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'forbidden' });
  });

  it('creates an invitation through the domain without a replay', async () => {
    agentBearer();
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users/invitations',
      headers: {
        'idempotency-key': 'invite-key-0001',
        cookie,
        'x-csrf-token': csrfToken,
      },
      payload: { login: 'new.user', display_name: 'New User' },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers['idempotency-replayed']).toBeUndefined();
    const body = response.json();
    expect(body).toEqual({
      invitation,
      invite_token: 'ab_inv_fixture_invitation_token_value',
    });
    expect(createUserInvitation).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      { login: 'new.user', display_name: 'New User' },
    );
  });

  it('revokes a pending invitation through the domain', async () => {
    agentBearer();
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/users/invitations/${invitationId}/revoke`,
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(invitation);
    expect(userInvitationSchema.safeParse(response.json()).success).toBe(true);
    expect(revokeUserInvitation).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      invitationId,
    );
  });

  it('disables a workspace user through the domain', async () => {
    agentBearer();
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${memberId}/disable`,
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      principal_id: memberId,
      status: 'disabled',
    });
    expect(
      workspaceUserStateResponseSchema.safeParse(response.json()).success,
    ).toBe(true);
    expect(disableWorkspaceUser).toHaveBeenCalledExactlyOnceWith(
      pool,
      agentActor,
      memberId,
    );
  });

  it('accepts an invitation with an Argon2id password hash', async () => {
    const password = 'fixture-invite-password';
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        token: 'ab_inv_fixture_invitation_token_value',
        password,
        display_name: 'New User',
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toEqual({
      principal: {
        id: memberId,
        workspace_id: workspaceId,
        kind: 'human',
        display_name: 'New User',
      },
      workspace_role: 'member',
    });
    expect(acceptInviteResponseSchema.safeParse(body).success).toBe(true);
    expect(acceptUserInvitation).toHaveBeenCalledExactlyOnceWith(
      pool,
      expect.objectContaining({
        token: 'ab_inv_fixture_invitation_token_value',
      }),
    );
    const [calledPool, calledInput] =
      vi.mocked(acceptUserInvitation).mock.calls[0]!;
    expect(calledPool).toBe(pool);
    expect(calledInput.displayName).toBe('New User');
    expect(calledInput.passwordHash).toMatch(/^\$argon2id\$v=\d+\$/);
    expect(calledInput.passwordHash).not.toBe(password);
    await expect(
      verifyPassword(calledInput.passwordHash, password),
    ).resolves.toBe(true);
  });

  it('rejects an invitation acceptance that carries an Authorization header', async () => {
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      headers: {
        authorization: 'Bearer ab_00000000000000000000000000000000',
        cookie,
        'x-csrf-token': csrfToken,
      },
      payload: {
        token: 'ab_inv_fixture_invitation_token_value',
        password: 'fixture-invite-password',
      },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'forbidden' });
    expect(acceptUserInvitation).not.toHaveBeenCalled();
  });
});
