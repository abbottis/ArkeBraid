import { describe, expect, it } from 'vitest';
import {
  webhookDeliveryListQuerySchema,
  webhookDeliverySchema,
  webhookEndpointCreateSchema,
  webhookEndpointPatchSchema,
  webhookEndpointSchema,
  webhookEventTypeSchema,
  webhookListResponseSchema,
  webhookSecretResponseSchema,
  webhookUrlSchema,
} from './index.js';

const endpointId = 'eeeeeeee-0000-4000-8000-000000000001';
const workspaceId = 'eeeeeeee-0000-4000-8000-000000000002';
const projectId = 'eeeeeeee-0000-4000-8000-000000000003';
const createdById = 'eeeeeeee-0000-4000-8000-000000000004';
const deliveryId = 'eeeeeeee-0000-4000-8000-000000000005';
const eventId = 'eeeeeeee-0000-4000-8000-000000000006';
const idempotencyKey = 'eeeeeeee-0000-4000-8000-000000000007';

const endpoint = {
  id: endpointId,
  workspace_id: workspaceId,
  project_id: projectId,
  name: 'CI hooks',
  url: 'https://hooks.example.test/arkebraid',
  secret_prefix: 'whsec_0123',
  event_types: ['task.created', 'task.completed'],
  enabled: true,
  version: 1,
  created_by_id: createdById,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

const delivery = {
  id: deliveryId,
  workspace_id: workspaceId,
  project_id: projectId,
  endpoint_id: endpointId,
  event_id: eventId,
  event_type: 'task.completed',
  idempotency_key: idempotencyKey,
  state: 'pending',
  attempts: 0,
  last_http_status: null,
  last_error_code: null,
  last_error_message: null,
  created_at: '2026-12-01T10:00:00.000Z',
  last_attempt_at: null,
  next_attempt_at: '2026-12-01T10:05:00.000Z',
  sent_at: null,
};

describe('webhook URL contract', () => {
  it('accepts absolute HTTPS targets with an optional path', () => {
    for (const url of [
      'https://hooks.example.test',
      'https://hooks.example.test/',
      'https://hooks.example.test/arkebraid?token=1',
      'https://hooks.example.test:8443/arkebraid',
    ]) {
      expect(webhookUrlSchema.parse(url)).toBe(url);
    }
  });

  it('rejects non-HTTPS, userinfo, fragment and whitespace targets', () => {
    for (const url of [
      'http://hooks.example.test/arkebraid',
      'ftp://hooks.example.test/arkebraid',
      'https://user:pass@hooks.example.test/arkebraid',
      'https://hooks.example.test/arkebraid#fragment',
      'https://hooks.example.test/arke braid',
      'https://hooks.example.test/arke\\braid',
      'https://hooks.example.test/arke\u0000braid',
      'hooks.example.test/arkebraid',
    ]) {
      expect(webhookUrlSchema.safeParse(url).success).toBe(false);
    }
  });
});

describe('webhook endpoint contracts', () => {
  it('parses a complete endpoint without ever exposing the secret ciphertext', () => {
    const parsed = webhookEndpointSchema.parse(endpoint);
    expect(parsed.secret_prefix).toBe('whsec_0123');
    expect(Object.keys(parsed).sort()).toEqual([
      'created_at',
      'created_by_id',
      'enabled',
      'event_types',
      'id',
      'name',
      'project_id',
      'secret_prefix',
      'updated_at',
      'url',
      'version',
      'workspace_id',
    ]);
    expect(
      webhookEndpointSchema.safeParse({
        ...endpoint,
        secret_ciphertext: 'encrypted-material',
      }).success,
    ).toBe(false);
  });

  it('rejects unknown fields on strict endpoint envelopes', () => {
    expect(
      webhookEndpointSchema.safeParse({ ...endpoint, extra: true }).success,
    ).toBe(false);
    expect(
      webhookSecretResponseSchema.safeParse({
        endpoint,
        secret: 'whsec_abcdefghijklmnop',
        ciphertext: 'must-not-escape',
      }).success,
    ).toBe(false);
  });

  it('returns a one-time secret alongside the endpoint', () => {
    const parsed = webhookSecretResponseSchema.parse({
      endpoint,
      secret: 'whsec_abcdefghijklmnop',
    });
    expect(parsed.secret).toBe('whsec_abcdefghijklmnop');
    expect(parsed.endpoint.id).toBe(endpointId);
    expect(
      webhookSecretResponseSchema.safeParse({
        endpoint,
        secret: 'short',
      }).success,
    ).toBe(false);
  });

  it('defaults a create without a project to a workspace-wide endpoint', () => {
    expect(
      webhookEndpointCreateSchema.parse({
        name: 'Workspace hooks',
        url: 'https://hooks.example.test/arkebraid',
        event_types: ['webhook.ping'],
      }).project_id,
    ).toBeNull();
    expect(
      webhookEndpointCreateSchema.parse({
        project_id: projectId,
        name: 'Project hooks',
        url: 'https://hooks.example.test/arkebraid',
        event_types: ['task.created'],
      }).project_id,
    ).toBe(projectId);
  });

  it('rejects duplicate event types on create and patch', () => {
    const base = {
      name: 'CI hooks',
      url: 'https://hooks.example.test/arkebraid',
    };
    expect(
      webhookEndpointCreateSchema.safeParse({
        ...base,
        event_types: ['task.created', 'task.created'],
      }).success,
    ).toBe(false);
    expect(
      webhookEndpointPatchSchema.safeParse({
        event_types: ['task.created', 'task.created'],
      }).success,
    ).toBe(false);
  });

  it('requires at least one patch field', () => {
    expect(webhookEndpointPatchSchema.safeParse({}).success).toBe(false);
    expect(webhookEndpointPatchSchema.parse({ enabled: false })).toEqual({
      enabled: false,
    });
  });

  it('enumerates every supported event type', () => {
    for (const event of [
      'task.created',
      'task.ready',
      'task.claimed',
      'task.released',
      'task.handed_off',
      'task.completed',
      'question.created',
      'question.answered',
      'question.reopened',
      'idea.converted',
      'webhook.ping',
    ]) {
      expect(webhookEventTypeSchema.parse(event)).toBe(event);
    }
    expect(webhookEventTypeSchema.safeParse('task.unknown').success).toBe(
      false,
    );
  });

  it('lists endpoints with the configuration flag and count', () => {
    const parsed = webhookListResponseSchema.parse({
      configured: true,
      endpoints: [endpoint],
      returned: 1,
    });
    expect(parsed.returned).toBe(1);
    expect(
      webhookListResponseSchema.safeParse({
        configured: true,
        endpoints: [],
        returned: 0,
        secret_ciphertext: 'must-not-escape',
      }).success,
    ).toBe(false);
  });
});

describe('webhook delivery contracts', () => {
  it('defaults the ledger query to all states and a bounded page size', () => {
    expect(webhookDeliveryListQuerySchema.parse({})).toEqual({
      limit: 50,
      state: 'all',
    });
  });

  it('converts strict HTTP decimal-text limits to numbers', () => {
    expect(webhookDeliveryListQuerySchema.parse({ limit: '1' })).toEqual({
      limit: 1,
      state: 'all',
    });
    expect(webhookDeliveryListQuerySchema.parse({ limit: '100' })).toEqual({
      limit: 100,
      state: 'all',
    });
  });

  it('rejects ledger query limits without coercion', () => {
    for (const limit of ['0', '101', '01', '-1', '1.5', ' 5', '', 'true']) {
      expect(webhookDeliveryListQuerySchema.safeParse({ limit }).success).toBe(
        false,
      );
    }
    for (const limit of [['5'], true, null]) {
      expect(webhookDeliveryListQuerySchema.safeParse({ limit }).success).toBe(
        false,
      );
    }
  });

  it('rejects an unknown ledger state or event type', () => {
    expect(
      webhookDeliveryListQuerySchema.safeParse({ state: 'unknown' }).success,
    ).toBe(false);
    expect(
      webhookDeliveryListQuerySchema.safeParse({ event_type: 'task.unknown' })
        .success,
    ).toBe(false);
  });

  it('exposes delivery state without a signing secret', () => {
    const parsed = webhookDeliverySchema.parse(delivery);
    expect(parsed.state).toBe('pending');
    expect(Object.keys(parsed).sort()).toEqual([
      'attempts',
      'created_at',
      'endpoint_id',
      'event_id',
      'event_type',
      'id',
      'idempotency_key',
      'last_attempt_at',
      'last_error_code',
      'last_error_message',
      'last_http_status',
      'next_attempt_at',
      'project_id',
      'sent_at',
      'state',
      'workspace_id',
    ]);
    expect(
      webhookDeliverySchema.safeParse({ ...delivery, secret: 'whsec' }).success,
    ).toBe(false);
  });
});
