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
  webhookDeliveryListResponseSchema,
  webhookDeliveryRetryResponseSchema,
  webhookDeliverySchema,
  webhookEndpointSchema,
  webhookListResponseSchema,
  webhookPingResponseSchema,
  webhookSecretResponseSchema,
} from '@arkebraid/contracts';
import {
  createWebhook,
  deleteWebhook,
  DomainError,
  listWebhookDeliveries,
  listWebhooks,
  pingWebhook,
  retryWebhookDelivery,
  rotateWebhookSecret,
  updateWebhook,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  createWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  listWebhookDeliveries: vi.fn(),
  listWebhooks: vi.fn(),
  pingWebhook: vi.fn(),
  retryWebhookDelivery: vi.fn(),
  rotateWebhookSecret: vi.fn(),
  updateWebhook: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [
  workspaceId,
  principalId,
  projectId,
  tokenId,
  webhookId,
  deliveryId,
  eventId,
] = [1, 2, 3, 4, 5, 6, 7].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const origin = 'https://api.example.test';
const instant = '2026-11-19T00:00:00.000Z';
const key = '11111111-2222-4333-8444-555555555555';
const secretKey = Buffer.alloc(32, 7);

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

const endpoint = webhookEndpointSchema.parse({
  id: webhookId,
  workspace_id: workspaceId,
  project_id: projectId,
  name: 'Fixture hooks',
  url: 'https://hooks.example.test/arkebraid',
  secret_prefix: 'abwh_fixture',
  event_types: ['task.created', 'webhook.ping'],
  enabled: true,
  version: 1,
  created_by_id: principalId,
  created_at: instant,
  updated_at: instant,
});
const updatedEndpoint = webhookEndpointSchema.parse({
  ...endpoint,
  version: 2,
});
const deletedEndpoint = webhookEndpointSchema.parse({
  ...endpoint,
  version: 3,
});
const rotatedEndpoint = webhookEndpointSchema.parse({
  ...endpoint,
  version: 4,
});
const delivery = webhookDeliverySchema.parse({
  id: deliveryId,
  workspace_id: workspaceId,
  project_id: projectId,
  endpoint_id: webhookId,
  event_id: eventId,
  event_type: 'webhook.ping',
  idempotency_key: key,
  state: 'pending',
  attempts: 0,
  last_http_status: null,
  last_error_code: null,
  last_error_message: null,
  created_at: instant,
  last_attempt_at: null,
  next_attempt_at: instant,
  sent_at: null,
});

const listResponse = webhookListResponseSchema.parse({
  configured: true,
  endpoints: [endpoint],
  returned: 1,
});
const createResponse = webhookSecretResponseSchema.parse({
  endpoint,
  secret: 'abwh_fixture-secret-0123456789abcdef',
});
const rotateResponse = webhookSecretResponseSchema.parse({
  endpoint: rotatedEndpoint,
  secret: 'abwh_rotated-secret-0123456789abcdef',
});
const pingResponse = webhookPingResponseSchema.parse({ delivery });
const retryResponse = webhookDeliveryRetryResponseSchema.parse({ delivery });
const deliveriesResponse = webhookDeliveryListResponseSchema.parse({
  configured: true,
  deliveries: [delivery],
  returned: 1,
});

const createInput = {
  project_id: projectId,
  name: 'Fixture hooks',
  url: 'https://hooks.example.test/arkebraid',
  event_types: ['task.created', 'webhook.ping'],
};
const patch = { enabled: false };

// Only the HTTP rate limiter touches this pool; every route delegates its data
// access to the mocked domain boundary.
const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];

const listUrl = '/api/v1/webhooks';
const webhookUrl = `/api/v1/webhooks/${webhookId}`;
const rotateUrl = `${webhookUrl}/rotate-secret`;
const pingUrl = `${webhookUrl}/ping`;
const deliveriesUrl = '/api/v1/webhook-deliveries';
const retryUrl = `/api/v1/webhook-deliveries/${deliveryId}/retry`;

describe('webhook administration HTTP integration', () => {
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
          webhookSecretKey: secretKey,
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
    vi.mocked(listWebhooks).mockResolvedValue(listResponse);
    vi.mocked(createWebhook).mockResolvedValue({
      value: createResponse,
      replayed: false,
    });
    vi.mocked(updateWebhook).mockResolvedValue(updatedEndpoint);
    vi.mocked(deleteWebhook).mockResolvedValue({
      value: deletedEndpoint,
      replayed: false,
    });
    vi.mocked(rotateWebhookSecret).mockResolvedValue({
      value: rotateResponse,
      replayed: false,
    });
    vi.mocked(pingWebhook).mockResolvedValue({
      value: pingResponse,
      replayed: false,
    });
    vi.mocked(listWebhookDeliveries).mockResolvedValue(deliveriesResponse);
    vi.mocked(retryWebhookDelivery).mockResolvedValue(retryResponse);
  });

  it('lists webhook endpoints for an owner with no-store', async () => {
    const response = await request({
      method: 'GET',
      url: `${listUrl}?project_id=${projectId}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual(listResponse);
    expect(listWebhooks).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      projectId,
    );
  });

  it('creates a webhook and returns the one-time secret location and version', async () => {
    const response = await request({
      method: 'POST',
      url: listUrl,
      headers: { 'idempotency-key': key },
      payload: createInput,
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers.location).toBe(webhookUrl);
    expect(response.headers.etag).toBe('"1"');
    expect(response.headers['idempotency-replayed']).toBe('false');
    expect(response.json()).toEqual(createResponse);
    expect(createWebhook).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      key,
      createInput,
    );
  });

  it('updates a webhook and returns the next strong version', async () => {
    const response = await request({
      method: 'PATCH',
      url: webhookUrl,
      headers: { 'if-match': '"1"' },
      payload: patch,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"2"');
    expect(response.json()).toEqual(updatedEndpoint);
    expect(updateWebhook).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      webhookId,
      1,
      patch,
    );
  });

  it('deletes a webhook with an idempotent version check', async () => {
    const response = await request({
      method: 'DELETE',
      url: webhookUrl,
      headers: { 'if-match': '"3"', 'idempotency-key': key },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"3"');
    expect(response.headers['idempotency-replayed']).toBe('false');
    expect(response.json()).toEqual(deletedEndpoint);
    expect(deleteWebhook).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      webhookId,
      3,
      key,
    );
  });

  it('rotates a webhook secret and returns the new one-time value', async () => {
    const response = await request({
      method: 'POST',
      url: rotateUrl,
      headers: { 'if-match': '"2"', 'idempotency-key': key },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"4"');
    expect(response.headers['idempotency-replayed']).toBe('false');
    expect(response.json()).toEqual(rotateResponse);
    expect(rotateWebhookSecret).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      webhookId,
      2,
      key,
    );
  });

  it('pings a webhook and enqueues a delivery', async () => {
    const response = await request({
      method: 'POST',
      url: pingUrl,
      headers: { 'idempotency-key': key },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['idempotency-replayed']).toBe('false');
    expect(response.json()).toEqual(pingResponse);
    expect(pingWebhook).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      webhookId,
      key,
    );
  });

  it('lists webhook deliveries with parsed bounded filters', async () => {
    const response = await request({
      method: 'GET',
      url: `${deliveriesUrl}?endpoint_id=${webhookId}&state=pending&limit=7`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(deliveriesResponse);
    expect(listWebhookDeliveries).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      { endpoint_id: webhookId, state: 'pending', limit: 7 },
    );
  });

  it('retries a failed delivery', async () => {
    const response = await request({ method: 'POST', url: retryUrl });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(retryResponse);
    expect(retryWebhookDelivery).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      secretKey,
      deliveryId,
    );
  });

  it('maps an unconfigured signing key to 503 webhook_not_configured', async () => {
    vi.mocked(pingWebhook).mockRejectedValueOnce(
      new DomainError('webhook_not_configured'),
    );
    const response = await request({
      method: 'POST',
      url: pingUrl,
      headers: { 'idempotency-key': key },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('webhook_not_configured');
  });

  it('maps a forbidden agent-token operation to 403', async () => {
    vi.mocked(createWebhook).mockRejectedValueOnce(
      new DomainError('forbidden'),
    );
    const response = await request({
      method: 'POST',
      url: listUrl,
      headers: { 'idempotency-key': key },
      payload: createInput,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('forbidden');
  });

  it('rejects a non-HTTPS webhook target with validation_failed', async () => {
    const response = await request({
      method: 'POST',
      url: listUrl,
      headers: { 'idempotency-key': key },
      payload: { ...createInput, url: 'http://hooks.example.test/arkebraid' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_failed');
    expect(createWebhook).not.toHaveBeenCalled();
  });

  it('requires a strong If-Match version for updates', async () => {
    const response = await request({
      method: 'PATCH',
      url: webhookUrl,
      payload: patch,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('conflict_stale_version');
    expect(updateWebhook).not.toHaveBeenCalled();
  });
});
