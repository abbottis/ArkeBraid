import { createHmac, hkdfSync } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  parseWebhookSecretKey,
  signWebhookPayload,
} from './webhook-crypto.js';
import {
  createWebhook,
  listWebhookDeliveries,
  listWebhooks,
  pingWebhook,
  retryWebhookDelivery,
  rotateWebhookSecret,
  updateWebhook,
} from './webhooks.js';
import {
  processWebhookOutboxOnce,
  WebhookTransportError,
  type WebhookTransport,
} from './webhook-outbox.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000003';
const endpointId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const deliveryId = '00000000-0000-4000-8000-000000000006';
const eventId = '00000000-0000-4000-8000-000000000007';
const ownerCredentialId = '00000000-0000-4000-8000-000000000008';
const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const primaryKey = Buffer.alloc(32, 7);
const wrongKey = Buffer.alloc(32, 9);
const timestampSec = 1_700_000_000;
const rawBody = '{"hello":"world"}';

const owner: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

const agent: Actor = {
  workspaceId,
  principalId: agentId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

describe('parseWebhookSecretKey', () => {
  it('treats missing and blank configuration as unconfigured', () => {
    expect(parseWebhookSecretKey(undefined)).toBeNull();
    expect(parseWebhookSecretKey('')).toBeNull();
    expect(parseWebhookSecretKey('   ')).toBeNull();
  });

  it('accepts a raw 64-character hex key as 32 bytes', () => {
    const hex = 'ab'.repeat(32);
    const key = parseWebhookSecretKey(hex);
    expect(key).toBeInstanceOf(Buffer);
    expect(key).toHaveLength(32);
    expect(key?.equals(Buffer.from(hex, 'hex'))).toBe(true);
  });

  it('stretches a sufficiently long passphrase to 32 bytes', () => {
    const passphrase = 'p'.repeat(32);
    const key = parseWebhookSecretKey(passphrase);
    expect(key).toBeInstanceOf(Buffer);
    expect(key).toHaveLength(32);
    expect(
      key?.equals(
        Buffer.from(
          hkdfSync(
            'sha256',
            Buffer.from(passphrase, 'utf8'),
            Buffer.alloc(0),
            Buffer.from('arkebraid-secret-key-v1', 'utf8'),
            32,
          ),
        ),
      ),
    ).toBe(true);
    expect(parseWebhookSecretKey(passphrase)).toEqual(key);
  });

  it('rejects keys shorter than 32 bytes', () => {
    expect(() => parseWebhookSecretKey('k'.repeat(31))).toThrow(Error);
    expect(() => parseWebhookSecretKey('k'.repeat(16))).toThrow(Error);
  });
});

describe('webhook secret encryption', () => {
  it('generates a prefixed secret whose prefix matches its first twelve characters', () => {
    const { secret, prefix } = generateWebhookSecret();
    expect(secret.startsWith('abwh_')).toBe(true);
    expect(prefix).toBe(secret.slice(0, 12));
    expect(secret.length).toBeGreaterThan(12);
  });

  it('round-trips a generated secret under the server key', () => {
    const { secret } = generateWebhookSecret();
    const ciphertext = encryptWebhookSecret(secret, primaryKey);
    expect(ciphertext.split(':')).toHaveLength(4);
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(decryptWebhookSecret(ciphertext, primaryKey)).toBe(secret);
  });

  it('fails closed on a tampered authentication tag', () => {
    const ciphertext = encryptWebhookSecret('abwh_secret', primaryKey);
    const parts = ciphertext.split(':');
    const tag = parts[2]!;
    parts[2] = `${tag.startsWith('A') ? 'B' : 'A'}${tag.slice(1)}`;
    expect(() => decryptWebhookSecret(parts.join(':'), primaryKey)).toThrow(
      Error,
    );
  });

  it('fails closed under the wrong server key', () => {
    const ciphertext = encryptWebhookSecret('abwh_secret', primaryKey);
    expect(() => decryptWebhookSecret(ciphertext, wrongKey)).toThrow(Error);
  });
});

describe('signWebhookPayload', () => {
  it('signs without a previous secret using only t and v1', () => {
    const header = signWebhookPayload(rawBody, timestampSec, 'primary-secret');
    const expected = createHmac('sha256', 'primary-secret')
      .update(`${timestampSec}.${rawBody}`)
      .digest('hex');
    expect(header).toBe(`t=${timestampSec},v1=${expected}`);
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
  });

  it('appends v0 when a previous secret is still in the grace window', () => {
    const header = signWebhookPayload(
      rawBody,
      timestampSec,
      'primary-secret',
      'previous-secret',
    );
    const primary = createHmac('sha256', 'primary-secret')
      .update(`${timestampSec}.${rawBody}`)
      .digest('hex');
    const previous = createHmac('sha256', 'previous-secret')
      .update(`${timestampSec}.${rawBody}`)
      .digest('hex');
    expect(header).toBe(`t=${timestampSec},v1=${primary},v0=${previous}`);
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64},v0=[0-9a-f]{64}$/);
  });

  it('omits v0 for a null previous secret', () => {
    const header = signWebhookPayload(
      rawBody,
      timestampSec,
      'primary-secret',
      null,
    );
    expect(header).not.toContain('v0=');
  });
});

interface AdminCredential {
  id: string;
  workspaceId: string;
  principalId: string;
  kind: 'password' | 'api_token';
  version: number;
  secretHash: string;
  revokedAt: Date | null;
  expiresAt?: Date | null;
}

interface AdminPrincipal {
  id: string;
  workspaceId: string;
  kind: 'human' | 'agent';
  status: 'active' | 'disabled';
}

interface AdminMembership {
  workspaceId: string;
  principalId: string;
  role: 'owner' | 'member';
}

interface AdminSession {
  sessionHash: string;
  workspaceId: string;
  principalId: string;
  credentialVersion: number;
  generation: string;
  revokedAt: Date | null;
  expiresAt: Date;
}

interface AdminState {
  credentials: AdminCredential[];
  principals: AdminPrincipal[];
  memberships: AdminMembership[];
  sessions: AdminSession[];
  endpoints: Record<string, unknown>[];
  deliveries: Record<string, unknown>[];
}

function adminState(): AdminState {
  return {
    credentials: [
      {
        id: ownerCredentialId,
        workspaceId,
        principalId: ownerId,
        kind: 'password',
        version: 1,
        secretHash: 'c'.repeat(64),
        revokedAt: null,
      },
      {
        id: tokenId,
        workspaceId,
        principalId: agentId,
        kind: 'api_token',
        version: 1,
        secretHash: tokenHash,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ],
    principals: [
      { id: ownerId, workspaceId, kind: 'human', status: 'active' },
      { id: agentId, workspaceId, kind: 'agent', status: 'active' },
    ],
    memberships: [
      { workspaceId, principalId: ownerId, role: 'owner' },
      { workspaceId, principalId: agentId, role: 'member' },
    ],
    sessions: [
      {
        sessionHash,
        workspaceId,
        principalId: ownerId,
        credentialVersion: 1,
        generation: '1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ],
    endpoints: [],
    deliveries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function adminRoute(
  state: AdminState,
  sql: string,
  params: readonly unknown[],
): { rows: Record<string, unknown>[]; rowCount: number } {
  const empty = { rows: [] as Record<string, unknown>[], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('DELETE FROM public.idempotency_records')) return empty;

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE workspace_id = $1 AND principal_id = $2 AND kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === params[2] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (sql.includes('SELECT kind, status FROM public.principals')) {
    const row = state.principals.find(
      (entry) => entry.workspaceId === params[0] && entry.id === params[1],
    );
    return row === undefined
      ? empty
      : {
          rows: [{ kind: row.kind, status: row.status }],
          rowCount: 1,
        };
  }

  if (sql.includes('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) =>
        entry.workspaceId === params[0] && entry.principalId === params[1],
    );
    return row === undefined
      ? empty
      : { rows: [{ role: row.role }], rowCount: 1 };
  }

  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.credentialVersion === params[3] &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined
      ? empty
      : { rows: [{ session_hash: row.sessionHash }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    const row = state.sessions.find(
      (entry) =>
        entry.workspaceId === params[0] &&
        entry.principalId === params[1] &&
        entry.credentialVersion === params[2] &&
        entry.sessionHash === params[3] &&
        entry.generation === params[4] &&
        entry.revokedAt === null,
    );
    return row === undefined ? empty : { rows: [{ id: ownerId }], rowCount: 1 };
  }

  if (
    sql.includes(
      "FROM public.auth_accounts WHERE id = $1 AND workspace_id = $2 AND principal_id = $3 AND kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL AND expires_at > clock_timestamp()",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.workspaceId === params[1] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3] &&
        entry.revokedAt === null &&
        (entry.expiresAt?.getTime() ?? 0) > Date.now(),
    );
    return row === undefined ? empty : { rows: [{ id: row.id }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.webhook_endpoints') &&
    sql.includes('ORDER BY created_at ASC, id ASC')
  ) {
    return { rows: state.endpoints, rowCount: state.endpoints.length };
  }

  if (
    sql.includes('FROM public.webhook_deliveries') &&
    sql.includes('ORDER BY created_at DESC, id DESC')
  ) {
    return { rows: state.deliveries, rowCount: state.deliveries.length };
  }

  throw new Error(`Unrouted admin SQL: ${sql}`);
}

class FakeAdminClient {
  constructor(private readonly state: AdminState) {}

  async query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    return adminRoute(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function adminPool(state: AdminState): Pool {
  return {
    connect: async () => new FakeAdminClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      adminRoute(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const createInput = {
  name: 'Primary hook',
  url: 'https://example.com/hooks/primary',
  event_types: ['task.created'],
};

describe('owner webhook administration', () => {
  it('fails closed with webhook_not_configured before touching the database', async () => {
    const pool = adminPool(adminState());
    const expected = { code: 'webhook_not_configured' };

    await expect(
      createWebhook(pool, owner, null, 'idem-create-1', createInput),
    ).rejects.toMatchObject(expected);
    await expect(
      updateWebhook(pool, owner, null, endpointId, 1, { enabled: true }),
    ).rejects.toMatchObject(expected);
    await expect(
      rotateWebhookSecret(pool, owner, null, endpointId, 1, 'idem-rotate-1'),
    ).rejects.toMatchObject(expected);
    await expect(
      pingWebhook(pool, owner, null, endpointId, 'idem-ping-1'),
    ).rejects.toMatchObject(expected);
    await expect(
      retryWebhookDelivery(pool, owner, null, deliveryId),
    ).rejects.toMatchObject(expected);
  });

  it('reports an unconfigured but readable webhook list for an owner', async () => {
    const result = await listWebhooks(adminPool(adminState()), owner, null);
    expect(result).toEqual({
      configured: false,
      endpoints: [],
      returned: 0,
    });
  });

  it('reports an unconfigured but readable delivery list for an owner', async () => {
    const result = await listWebhookDeliveries(
      adminPool(adminState()),
      owner,
      null,
      {},
    );
    expect(result).toEqual({
      configured: false,
      deliveries: [],
      returned: 0,
    });
  });

  it('refuses an API-token principal with forbidden', async () => {
    await expect(
      createWebhook(
        adminPool(adminState()),
        agent,
        primaryKey,
        'idem-agent-1',
        {
          ...createInput,
        },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('surfaces the fail-closed guard as a DomainError', async () => {
    await expect(
      pingWebhook(adminPool(adminState()), owner, null, endpointId, 'idem-x'),
    ).rejects.toBeInstanceOf(DomainError);
  });
});

interface OutboxDelivery {
  id: string;
  workspaceId: string;
  projectId: string | null;
  endpointId: string;
  eventId: string;
  eventType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  attempts: number;
  createdAt: Date;
  url: string;
  secretCiphertext: string;
  previousSecretCiphertext: string | null;
  previousSecretExpiresAt: Date | null;
  enabled: boolean;
  state: string;
  leaseToken: string | null;
  leaseUntil: number;
  lastHttpStatus: number | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  nextAttemptAt: Date | null;
  sentAt: Date | null;
}

function outboxDelivery(secretCiphertext: string): OutboxDelivery {
  return {
    id: deliveryId,
    workspaceId,
    projectId: null,
    endpointId,
    eventId,
    eventType: 'task.created',
    idempotencyKey: '00000000-0000-4000-8000-000000000009',
    payload: { task_id: 'task-1' },
    attempts: 0,
    createdAt: new Date(Date.now() - 1000),
    url: 'https://example.com/hooks/primary',
    secretCiphertext,
    previousSecretCiphertext: null,
    previousSecretExpiresAt: null,
    enabled: true,
    state: 'pending',
    leaseToken: null,
    leaseUntil: 0,
    lastHttpStatus: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    nextAttemptAt: null,
    sentAt: null,
  };
}

function candidate(state: OutboxDelivery): Record<string, unknown> {
  return {
    id: state.id,
    workspace_id: state.workspaceId,
    project_id: state.projectId,
    endpoint_id: state.endpointId,
    event_id: state.eventId,
    event_type: state.eventType,
    idempotency_key: state.idempotencyKey,
    payload: state.payload,
    attempts: state.attempts,
    created_at: state.createdAt,
    url: state.url,
    secret_ciphertext: state.secretCiphertext,
    previous_secret_ciphertext: state.previousSecretCiphertext,
    previous_secret_expires_at: state.previousSecretExpiresAt,
    enabled: state.enabled,
  };
}

function outboxRoute(
  state: OutboxDelivery,
  sql: string,
  params: readonly unknown[],
): { rows: Record<string, unknown>[]; rowCount: number } {
  const empty = { rows: [] as Record<string, unknown>[], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;

  if (
    sql.includes('FROM public.webhook_deliveries d') &&
    sql.includes('JOIN public.webhook_endpoints e')
  ) {
    return { rows: [candidate(state)], rowCount: 1 };
  }

  if (
    sql.includes('UPDATE public.webhook_deliveries d') &&
    sql.includes('unnest(')
  ) {
    const ids = params[2] as string[];
    const tokens = params[3] as string[];
    state.state = 'processing';
    state.leaseToken = tokens[0] ?? null;
    state.leaseUntil = Date.now() + (params[1] as number);
    return {
      rows: ids.map((id, index) => ({ id, lease_token: tokens[index] })),
      rowCount: ids.length,
    };
  }

  if (sql.includes('UPDATE public.webhook_deliveries SET lease_until')) {
    if (state.state !== 'processing' || state.leaseToken !== params[1])
      return empty;
    state.leaseUntil = Date.now() + (params[2] as number);
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('attempts=attempts+1')) {
    if (
      state.state !== 'processing' ||
      state.leaseToken !== params[1] ||
      state.leaseUntil <= Date.now()
    )
      return empty;
    state.attempts += 1;
    state.leaseUntil = Date.now() + (params[2] as number);
    return { rows: [{ attempts: state.attempts }], rowCount: 1 };
  }

  if (sql.includes("SET state='sent'")) {
    if (state.state !== 'processing' || state.leaseToken !== params[1])
      return empty;
    state.state = 'sent';
    state.sentAt = new Date();
    state.lastHttpStatus = params[2] as number;
    state.leaseToken = null;
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes("SET state='dead_letter'")) {
    if (state.state !== 'processing' || state.leaseToken !== params[1])
      return empty;
    state.state = 'dead_letter';
    state.lastHttpStatus = (params[2] as number | null) ?? null;
    state.lastErrorCode = params[3] as string;
    state.lastErrorMessage = params[4] as string;
    state.nextAttemptAt = null;
    state.leaseToken = null;
    return { rows: [], rowCount: 1 };
  }

  if (
    sql.includes('UPDATE public.webhook_deliveries d') &&
    sql.includes('CASE WHEN d.attempts >= $3')
  ) {
    if (state.state !== 'processing' || state.leaseToken !== params[1])
      return empty;
    const maxAttempts = params[2] as number;
    const failed = state.attempts >= maxAttempts;
    state.state = failed ? 'failed' : 'pending';
    state.nextAttemptAt = failed
      ? null
      : new Date(Date.now() + (params[3] as number));
    state.lastHttpStatus = (params[5] as number | null) ?? null;
    state.lastErrorCode = params[4] as string;
    state.leaseToken = null;
    return { rows: [{ state: state.state }], rowCount: 1 };
  }

  throw new Error(`Unrouted outbox SQL: ${sql}`);
}

class FakeOutboxClient {
  constructor(private readonly state: OutboxDelivery) {}

  async query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    return outboxRoute(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function outboxPool(state: OutboxDelivery): Pool {
  return {
    connect: async () => new FakeOutboxClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      outboxRoute(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

interface SentCall {
  deliveryId: string;
  url: string;
  rawBody: string;
  signatureHeader: string;
}

function recordingTransport(
  handler: (call: SentCall) => Promise<{ httpStatus: number }>,
): { transport: WebhookTransport; calls: SentCall[] } {
  const calls: SentCall[] = [];
  const transport: WebhookTransport = {
    async send(input) {
      const call: SentCall = {
        deliveryId: input.deliveryId,
        url: input.url,
        rawBody: input.rawBody,
        signatureHeader: input.signatureHeader,
      };
      calls.push(call);
      return handler(call);
    },
  };
  return { transport, calls };
}

describe('processWebhookOutboxOnce', () => {
  it('marks a 200 response as sent and records the HTTP status', async () => {
    const secret = 'abwh_outbox_secret';
    const state = outboxDelivery(encryptWebhookSecret(secret, primaryKey));
    const { transport, calls } = recordingTransport(async () => ({
      httpStatus: 200,
    }));

    const outcome = await processWebhookOutboxOnce({
      database: { pool: outboxPool(state) },
      secretKey: primaryKey,
      transport,
      maxAttempts: 3,
      baseBackoffMs: 1,
      leaseMs: 60_000,
      dispatchLeaseMs: 60_000,
    });

    expect(outcome).toMatchObject({
      claimed: 1,
      sent: 1,
      scheduled: 0,
      failed: 0,
      deadLetter: 0,
      stale: 0,
    });
    expect(state.state).toBe('sent');
    expect(state.lastHttpStatus).toBe(200);
    expect(state.attempts).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(state.url);
    expect(calls[0]?.rawBody).toBe(JSON.stringify(state.payload));
    expect(calls[0]?.signatureHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
  });

  it('dead-letters an SSRF block immediately without scheduling a retry', async () => {
    const state = outboxDelivery(
      encryptWebhookSecret('abwh_outbox_secret', primaryKey),
    );
    const { transport } = recordingTransport(async () => {
      throw new WebhookTransportError('ssrf_blocked', null, 'blocked');
    });

    const outcome = await processWebhookOutboxOnce({
      database: { pool: outboxPool(state) },
      secretKey: primaryKey,
      transport,
      maxAttempts: 3,
      baseBackoffMs: 1,
      leaseMs: 60_000,
      dispatchLeaseMs: 60_000,
    });

    expect(outcome).toMatchObject({
      claimed: 1,
      sent: 0,
      scheduled: 0,
      failed: 0,
      deadLetter: 1,
      stale: 0,
    });
    expect(state.state).toBe('dead_letter');
    expect(state.lastErrorCode).toBe('ssrf_blocked');
    expect(state.lastErrorMessage).toBe('blocked');
    expect(state.nextAttemptAt).toBeNull();
  });

  it('schedules a retry while attempts remain below the maximum', async () => {
    const state = outboxDelivery(
      encryptWebhookSecret('abwh_outbox_secret', primaryKey),
    );
    const { transport } = recordingTransport(async () => {
      throw new WebhookTransportError('transport_rejected', 502, 'bad gateway');
    });

    const outcome = await processWebhookOutboxOnce({
      database: { pool: outboxPool(state) },
      secretKey: primaryKey,
      transport,
      maxAttempts: 3,
      baseBackoffMs: 1,
      leaseMs: 60_000,
      dispatchLeaseMs: 60_000,
    });

    expect(outcome).toMatchObject({
      claimed: 1,
      sent: 0,
      scheduled: 1,
      failed: 0,
      deadLetter: 0,
      stale: 0,
    });
    expect(state.state).toBe('pending');
    expect(state.attempts).toBe(1);
    expect(state.lastHttpStatus).toBe(502);
    expect(state.lastErrorCode).toBe('transport_rejected');
    expect(state.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('fails the delivery once attempts reach the maximum', async () => {
    const state = outboxDelivery(
      encryptWebhookSecret('abwh_outbox_secret', primaryKey),
    );
    state.attempts = 3;
    const { transport } = recordingTransport(async () => {
      throw new WebhookTransportError('transport_rejected', 502, 'bad gateway');
    });

    const outcome = await processWebhookOutboxOnce({
      database: { pool: outboxPool(state) },
      secretKey: primaryKey,
      transport,
      maxAttempts: 3,
      baseBackoffMs: 1,
      leaseMs: 60_000,
      dispatchLeaseMs: 60_000,
    });

    expect(outcome).toMatchObject({
      claimed: 1,
      sent: 0,
      scheduled: 0,
      failed: 1,
      deadLetter: 0,
      stale: 0,
    });
    expect(state.state).toBe('failed');
    expect(state.attempts).toBe(4);
    expect(state.lastHttpStatus).toBe(502);
    expect(state.nextAttemptAt).toBeNull();
  });
});
