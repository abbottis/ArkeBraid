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
import { listNotificationDeliveries, type Actor } from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  listNotificationDeliveries: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const tokenId = '00000000-0000-4000-8000-000000000006';
const origin = 'https://api.example.test';
const identity: AuthIdentity = {
  workspaceId,
  principalId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId,
};
const actor: Actor = {
  workspaceId,
  principalId,
  proof: {
    kind: 'api_token',
    tokenId,
    tokenHash: '0'.repeat(64),
  },
};
// Only the HTTP rate limiter touches this pool; delivery listing is a domain
// boundary.
const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];

describe('delivery ledger HTTP integration', () => {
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
    vi.mocked(authenticateRequest).mockImplementation(async (request) => {
      request.authIdentity = identity;
      request.authMethod = 'bearer';
      request.authActor = actor;
      return identity;
    });
    vi.mocked(listNotificationDeliveries).mockResolvedValue({
      deliveries: [],
      returned: 0,
    });
  });

  it('parses Fastify string query values into the bounded numeric limit', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/notification-deliveries?limit=7&state=dead_letter',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ deliveries: [], returned: 0 });
    expect(listNotificationDeliveries).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      {
        limit: 7,
        state: 'dead_letter',
      },
    );

    const defaults = await app.inject({
      method: 'GET',
      url: '/api/v1/notification-deliveries',
    });
    expect(defaults.statusCode).toBe(200);
    expect(listNotificationDeliveries).toHaveBeenLastCalledWith(pool, actor, {
      limit: 100,
      state: 'all',
    });
  });

  it('rejects non-decimal or out-of-range HTTP limit values without coercion', async () => {
    const invalid = [
      '?limit=0',
      '?limit=101',
      '?limit=01',
      '?limit=-1',
      '?limit=1.5',
      '?limit=%205',
      '?limit=5%20',
      '?limit=',
      '?limit=true',
      '?limit=false',
      '?limit=5&limit=6',
      '?state=unknown',
    ];
    for (const query of invalid) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/notification-deliveries${query}`,
      });
      expect(response.statusCode, query).toBe(400);
      expect(response.json().error.code, query).toBe('validation_failed');
    }
    expect(listNotificationDeliveries).not.toHaveBeenCalled();
  });
});
