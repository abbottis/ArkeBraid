import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AuthIdentity, Database } from '@arkebraid/db';
import type { NotificationChannel } from '@arkebraid/contracts';
import {
  confirmNotificationVerification,
  listNotificationDeliveries,
  startNotificationVerification,
  unbindNotificationChannel,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { AuthHttpError } from '../auth/errors.js';
import { authenticateRequest } from '../auth/identity.js';
import { notificationRoutes } from './routes.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  confirmNotificationVerification: vi.fn(),
  listNotificationDeliveries: vi.fn(),
  startNotificationVerification: vi.fn(),
  unbindNotificationChannel: vi.fn(),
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

type DeliverVerificationCode = (input: {
  channel: NotificationChannel;
  destination: string;
  code: string;
}) => Promise<void>;

async function buildNotificationApp(
  deliverVerificationCode?: DeliverVerificationCode,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.decorateRequest('authActor', null);
  app.decorateRequest('authMethod', null);
  app.decorateRequest('authIdentity', null);
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AuthHttpError) {
      reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          request_id: request.id,
        },
      });
      return;
    }
    request.log.error(error);
    reply.code(500).send({
      error: {
        code: 'internal_error',
        message: 'Operation failed.',
        request_id: request.id,
      },
    });
  });
  app.addHook('onRequest', async (request) => {
    request.authActor = actor;
    request.authMethod = 'bearer';
    request.authIdentity = identity;
  });
  await app.register(notificationRoutes, {
    prefix: '/api/v1',
    pool,
    ...(deliverVerificationCode === undefined
      ? {}
      : { deliverVerificationCode }),
  });
  await app.ready();
  return app;
}

describe('notification preference self-service HTTP boundary', () => {
  let withTransport: FastifyInstance;
  let withoutTransport: FastifyInstance;
  const deliverCode = vi.fn(async () => {});

  beforeAll(async () => {
    withTransport = await buildNotificationApp(deliverCode);
    withoutTransport = await buildNotificationApp();
  });

  afterAll(async () => {
    await withTransport.close();
    await withoutTransport.close();
  });

  beforeEach(() => {
    deliverCode.mockClear();
    vi.mocked(unbindNotificationChannel).mockResolvedValue({
      channel: 'email',
      preference: { enabled: false, verified: false, version: 7 },
    });
    vi.mocked(startNotificationVerification).mockImplementation(
      async (_pool, _actor, channel, input, deliver) => {
        const destination = (input as { destination: string }).destination;
        await deliver({
          channel: channel as NotificationChannel,
          destination,
          code: '424242',
        });
        return {
          channel: channel as NotificationChannel,
          expires_at: '2026-01-02T00:15:00.000Z',
        };
      },
    );
    vi.mocked(confirmNotificationVerification).mockResolvedValue({
      channel: 'telegram',
      preference: { enabled: true, verified: true, version: 8 },
    });
  });

  it('unbinds a channel and returns the bumped preference version as ETag', async () => {
    const response = await withTransport.inject({
      method: 'DELETE',
      url: '/api/v1/notification-preferences/email/binding',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"7"');
    expect(response.json()).toEqual({
      channel: 'email',
      preference: { enabled: false, verified: false, version: 7 },
    });
    expect(unbindNotificationChannel).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      'email',
    );
  });

  it('starts verification through the injected transport', async () => {
    const response = await withTransport.inject({
      method: 'POST',
      url: '/api/v1/notification-preferences/telegram/verify',
      payload: { destination: '123456789' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      channel: 'telegram',
      expires_at: '2026-01-02T00:15:00.000Z',
    });
    expect(startNotificationVerification).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      'telegram',
      { destination: '123456789' },
      deliverCode,
    );
    expect(deliverCode).toHaveBeenCalledExactlyOnceWith({
      channel: 'telegram',
      destination: '123456789',
      code: '424242',
    });
  });

  it('returns 503 service_unavailable when no transport is configured', async () => {
    const response = await withoutTransport.inject({
      method: 'POST',
      url: '/api/v1/notification-preferences/email/verify',
      payload: { destination: 'new@example.test' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({
      code: 'service_unavailable',
    });
    expect(deliverCode).not.toHaveBeenCalled();
  });

  it('confirms a verification code and returns the bumped version as ETag', async () => {
    const response = await withTransport.inject({
      method: 'POST',
      url: '/api/v1/notification-preferences/telegram/verify/confirm',
      payload: { code: '424242' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"8"');
    expect(response.json()).toEqual({
      channel: 'telegram',
      preference: { enabled: true, verified: true, version: 8 },
    });
    expect(confirmNotificationVerification).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      'telegram',
      { code: '424242' },
    );
  });
});
