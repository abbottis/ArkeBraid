import {
  idempotencyKeySchema,
  webhookDeliveryListQuerySchema,
  webhookDeliveryListResponseSchema,
  webhookDeliveryRetryResponseSchema,
  webhookDeliverySchema,
  webhookEndpointCreateSchema,
  webhookEndpointPatchSchema,
  webhookEndpointSchema,
  webhookListResponseSchema,
  webhookPingResponseSchema,
  webhookSecretResponseSchema,
  type WebhookDelivery,
  type WebhookDeliveryListQuery,
  type WebhookDeliveryListResponse,
  type WebhookDeliveryRetryResponse,
  type WebhookEndpoint,
  type WebhookEndpointPatch,
  type WebhookListResponse,
  type WebhookPingResponse,
  type WebhookSecretResponse,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import {
  MAX_VERSION,
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  positiveVersion,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import {
  audit,
  idempotent,
  parsed,
  purgeExpired,
  type WriteResult,
} from './core.js';
import {
  encryptWebhookSecret,
  generateWebhookSecret,
} from './webhook-crypto.js';
import { enqueueWebhookEvent } from './webhook-writer.js';

/**
 * Owner-only webhook administration.
 *
 * Endpoint rows never expose the encrypted signing secrets. Reads select only
 * `ENDPOINT_COLUMNS`; the ciphertext is read exclusively where rotation needs
 * to move the current secret into the grace window.
 */
export const ENDPOINT_COLUMNS =
  'id, workspace_id, project_id, name, url, secret_prefix, event_types, enabled, version, created_by_id, created_at, updated_at';

export const DELIVERY_COLUMNS =
  'id, workspace_id, project_id, endpoint_id, event_id, event_type, idempotency_key, state, attempts, last_http_status, last_error_code, last_error_message, created_at, last_attempt_at, next_attempt_at, sent_at';

export function requireKey(secretKey: Buffer | null): Buffer {
  if (!secretKey) throw new DomainError('webhook_not_configured');
  return secretKey;
}

interface WebhookEndpointRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  name: string;
  url: string;
  secret_prefix: string;
  event_types: string[];
  enabled: boolean;
  version: number;
  created_by_id: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WebhookDeliveryRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  idempotency_key: string;
  state: string;
  attempts: number;
  last_http_status: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: Date | string;
  last_attempt_at: Date | string | null;
  next_attempt_at: Date | string | null;
  sent_at: Date | string | null;
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function endpoint(row: WebhookEndpointRow): WebhookEndpoint {
  return webhookEndpointSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    name: row.name,
    url: row.url,
    secret_prefix: row.secret_prefix,
    event_types: row.event_types,
    enabled: row.enabled,
    version: row.version,
    created_by_id: row.created_by_id,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  });
}

function delivery(row: WebhookDeliveryRow): WebhookDelivery {
  return webhookDeliverySchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    endpoint_id: row.endpoint_id,
    event_id: row.event_id,
    event_type: row.event_type,
    idempotency_key: row.idempotency_key,
    state: row.state,
    attempts: row.attempts,
    last_http_status: row.last_http_status,
    last_error_code: row.last_error_code,
    last_error_message: row.last_error_message,
    created_at: new Date(row.created_at).toISOString(),
    last_attempt_at: iso(row.last_attempt_at),
    next_attempt_at: iso(row.next_attempt_at),
    sent_at: iso(row.sent_at),
  });
}

async function asWorkspaceOwner<T>(
  pool: Pool,
  actor: Actor,
  run: (client: PoolClient, current: Actor) => Promise<T>,
): Promise<T> {
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    return run(client, current);
  });
}

function versionCheck(
  previous: WebhookEndpoint,
  expectedVersion: number,
): void {
  if (previous.version !== expectedVersion)
    throw new DomainError('conflict_stale_version');
  if (previous.version === MAX_VERSION)
    throw new DomainError('service_unavailable');
}

export async function listWebhooks(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedProjectId?: string,
): Promise<WebhookListResponse> {
  const projectId =
    suppliedProjectId === undefined ? null : uuid(suppliedProjectId);
  return asWorkspaceOwner(pool, actor, async (client) => {
    const result = await client.query<WebhookEndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND ($2::uuid IS NULL OR project_id=$2)
      ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );
    const endpoints = result.rows.map(endpoint);
    return webhookListResponseSchema.parse({
      configured: secretKey !== null,
      endpoints,
      returned: endpoints.length,
    });
  });
}

export async function createWebhook(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedKey: string,
  suppliedInput: unknown,
): Promise<WriteResult<WebhookSecretResponse>> {
  const encKey = requireKey(secretKey);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(webhookEndpointCreateSchema, suppliedInput);
  await purgeExpired(pool);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    if (input.project_id !== null)
      await authorizedProject(client, current, true, input.project_id, 'write');
    return idempotent(
      client,
      current,
      input.project_id ?? undefined,
      'webhook.create',
      key,
      input,
      201,
      webhookSecretResponseSchema,
      async () => {
        const { secret, prefix } = generateWebhookSecret();
        const inserted = await client.query<WebhookEndpointRow>(
          `INSERT INTO public.webhook_endpoints
            (workspace_id, project_id, name, url, secret_ciphertext, secret_prefix, event_types, created_by_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7::text[],$8)
          RETURNING ${ENDPOINT_COLUMNS}`,
          [
            current.workspaceId,
            input.project_id,
            input.name,
            input.url,
            encryptWebhookSecret(secret, encKey),
            prefix,
            input.event_types,
            current.principalId,
          ],
        );
        const created = endpoint(inserted.rows[0]!);
        await audit(client, current, 'webhook_created', created.id, {
          project_id: created.project_id,
          version: 1,
        });
        return { endpoint: created, secret };
      },
      (result) => result.endpoint.id,
    );
  });
}

export async function updateWebhook(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedId: string,
  expectedVersion: number,
  suppliedPatch: WebhookEndpointPatch,
): Promise<WebhookEndpoint> {
  const id = uuid(suppliedId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const patch = parsed(webhookEndpointPatchSchema, suppliedPatch);
  if (patch.enabled === true) requireKey(secretKey);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    const selected = await client.query<WebhookEndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [current.workspaceId, id],
    );
    const previous = selected.rows[0];
    if (previous === undefined) throw new DomainError('not_found');
    versionCheck(endpoint(previous), expectedVersion);
    await currentProof(client, current);
    const fields = ['name', 'url', 'event_types', 'enabled'] as const;
    const changed = fields.filter((field) => patch[field] !== undefined);
    const values: unknown[] = [current.workspaceId, id];
    const assignments = changed.map((field) => {
      values.push(patch[field]);
      return `${field}=$${values.length}`;
    });
    values.push(expectedVersion);
    const updated = await client.query<WebhookEndpointRow>(
      `UPDATE public.webhook_endpoints
      SET ${assignments.join(', ')}, version=version+1, updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND id=$2 AND version=$${values.length}
      RETURNING ${ENDPOINT_COLUMNS}`,
      values,
    );
    const saved = updated.rows[0];
    if (saved === undefined) throw new DomainError('conflict_stale_version');
    const result = endpoint(saved);
    await audit(client, current, 'webhook_updated', result.id, {
      changed_fields: changed.sort(),
      previous_version: expectedVersion,
      version: result.version,
    });
    return result;
  });
}

export async function deleteWebhook(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  expectedVersion: number,
  suppliedKey: string,
): Promise<WriteResult<WebhookEndpoint>> {
  const id = uuid(suppliedId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    const selected = await client.query<WebhookEndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [current.workspaceId, id],
    );
    const previous = selected.rows[0];
    if (previous === undefined) throw new DomainError('not_found');
    const existing = endpoint(previous);
    return idempotent(
      client,
      current,
      previous.project_id ?? undefined,
      'webhook.delete',
      key,
      { webhook_id: id, expected_version: expectedVersion },
      200,
      webhookEndpointSchema,
      async () => {
        versionCheck(existing, expectedVersion);
        await currentProof(client, current);
        await client.query(
          'DELETE FROM public.webhook_deliveries WHERE workspace_id=$1 AND endpoint_id=$2',
          [current.workspaceId, id],
        );
        const removed = await client.query(
          'DELETE FROM public.webhook_endpoints WHERE workspace_id=$1 AND id=$2 AND version=$3',
          [current.workspaceId, id, expectedVersion],
        );
        if (removed.rowCount !== 1) throw new DomainError('not_found');
        await audit(client, current, 'webhook_deleted', id, {
          project_id: existing.project_id,
          version: expectedVersion,
        });
        return existing;
      },
    );
  });
}

export async function rotateWebhookSecret(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedId: string,
  expectedVersion: number,
  suppliedKey: string,
): Promise<WriteResult<WebhookSecretResponse>> {
  const encKey = requireKey(secretKey);
  const id = uuid(suppliedId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    const selected = await client.query<
      WebhookEndpointRow & { secret_ciphertext: string }
    >(
      `SELECT ${ENDPOINT_COLUMNS}, secret_ciphertext FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [current.workspaceId, id],
    );
    const previous = selected.rows[0];
    if (previous === undefined) throw new DomainError('not_found');
    const existing = endpoint(previous);
    return idempotent(
      client,
      current,
      previous.project_id ?? undefined,
      'webhook.rotate_secret',
      key,
      { webhook_id: id, expected_version: expectedVersion },
      200,
      webhookSecretResponseSchema,
      async () => {
        versionCheck(existing, expectedVersion);
        await currentProof(client, current);
        const { secret, prefix } = generateWebhookSecret();
        const updated = await client.query<WebhookEndpointRow>(
          `UPDATE public.webhook_endpoints
          SET secret_ciphertext=$3,
            previous_secret_ciphertext=secret_ciphertext,
            previous_secret_expires_at=clock_timestamp()+interval '24 hours',
            secret_prefix=$4,
            version=version+1,
            updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND id=$2
          RETURNING ${ENDPOINT_COLUMNS}`,
          [
            current.workspaceId,
            id,
            encryptWebhookSecret(secret, encKey),
            prefix,
          ],
        );
        const saved = updated.rows[0];
        if (saved === undefined)
          throw new DomainError('conflict_stale_version');
        const result = endpoint(saved);
        await audit(client, current, 'webhook_secret_rotated', result.id, {
          project_id: result.project_id,
          previous_version: expectedVersion,
          version: result.version,
        });
        return { endpoint: result, secret };
      },
      (result) => result.endpoint.id,
    );
  });
}

export async function pingWebhook(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedId: string,
  suppliedKey: string,
): Promise<WriteResult<WebhookPingResponse>> {
  requireKey(secretKey);
  const id = uuid(suppliedId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    const selected = await client.query<WebhookEndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [current.workspaceId, id],
    );
    const found = selected.rows[0];
    if (found === undefined) throw new DomainError('not_found');
    const existing = endpoint(found);
    return idempotent(
      client,
      current,
      existing.project_id ?? undefined,
      'webhook.ping',
      key,
      { webhook_id: id },
      200,
      webhookPingResponseSchema,
      async () => {
        await currentProof(client, current);
        const deliveryId = await enqueueWebhookEvent(client, {
          workspaceId: current.workspaceId,
          projectId: existing.project_id,
          eventType: 'webhook.ping',
          data: { ping: true, endpoint_id: existing.id },
          endpointId: existing.id,
        });
        if (deliveryId === null) throw new DomainError('not_found');
        const inserted = await client.query<WebhookDeliveryRow>(
          `SELECT ${DELIVERY_COLUMNS} FROM public.webhook_deliveries
          WHERE workspace_id=$1 AND id=$2`,
          [current.workspaceId, deliveryId],
        );
        const created = inserted.rows[0];
        if (created === undefined) throw new DomainError('not_found');
        const result = delivery(created);
        await audit(client, current, 'webhook_pinged', existing.id, {
          delivery_id: result.id,
        });
        return { delivery: result };
      },
      (result) => result.delivery.id,
    );
  });
}

export async function listWebhookDeliveries(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedQuery: unknown,
): Promise<WebhookDeliveryListResponse> {
  const normalized =
    typeof suppliedQuery === 'object' &&
    suppliedQuery !== null &&
    !Array.isArray(suppliedQuery) &&
    'limit' in suppliedQuery &&
    typeof (suppliedQuery as Record<string, unknown>).limit === 'number'
      ? {
          ...(suppliedQuery as Record<string, unknown>),
          limit: String((suppliedQuery as Record<string, unknown>).limit),
        }
      : suppliedQuery;
  const query: WebhookDeliveryListQuery = parsed(
    webhookDeliveryListQuerySchema,
    normalized,
  );
  return asWorkspaceOwner(pool, actor, async (client) => {
    const values: unknown[] = [actor.workspaceId];
    const filters: string[] = [];
    if (query.endpoint_id !== undefined) {
      values.push(query.endpoint_id);
      filters.push(`endpoint_id=$${values.length}`);
    }
    if (query.state !== 'all') {
      values.push(query.state);
      filters.push(`state=$${values.length}`);
    }
    if (query.event_type !== undefined) {
      values.push(query.event_type);
      filters.push(`event_type=$${values.length}`);
    }
    values.push(query.limit);
    const result = await client.query<WebhookDeliveryRow>(
      `SELECT ${DELIVERY_COLUMNS} FROM public.webhook_deliveries
      WHERE workspace_id=$1${filters.length ? ` AND ${filters.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC
      LIMIT $${values.length}`,
      values,
    );
    const deliveries = result.rows.map(delivery);
    return webhookDeliveryListResponseSchema.parse({
      configured: secretKey !== null,
      deliveries,
      returned: deliveries.length,
    });
  });
}

export async function retryWebhookDelivery(
  pool: Pool,
  actor: Actor,
  secretKey: Buffer | null,
  suppliedDeliveryId: string,
): Promise<WebhookDeliveryRetryResponse> {
  requireKey(secretKey);
  const deliveryId = uuid(suppliedDeliveryId);
  return asWorkspaceOwner(pool, actor, async (client, current) => {
    const selected = await client.query<WebhookDeliveryRow>(
      `SELECT ${DELIVERY_COLUMNS} FROM public.webhook_deliveries
      WHERE workspace_id=$1 AND id=$2 AND state IN ('failed','dead_letter')
      FOR UPDATE`,
      [current.workspaceId, deliveryId],
    );
    const previous = selected.rows[0];
    if (previous === undefined) throw new DomainError('not_found');
    const endpointRow = await client.query<{ enabled: boolean }>(
      `SELECT enabled FROM public.webhook_endpoints
      WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
      [current.workspaceId, previous.endpoint_id],
    );
    const target = endpointRow.rows[0];
    if (target === undefined) throw new DomainError('not_found');
    if (!target.enabled) throw new DomainError('invalid_transition');
    const updated = await client.query<WebhookDeliveryRow>(
      `UPDATE public.webhook_deliveries
      SET state='pending', attempts=0, next_attempt_at=NULL,
        last_error_code=NULL, last_error_message=NULL, last_http_status=NULL,
        lease_token=NULL, lease_owner=NULL, lease_until=NULL
      WHERE workspace_id=$1 AND id=$2
      RETURNING ${DELIVERY_COLUMNS}`,
      [current.workspaceId, deliveryId],
    );
    const saved = updated.rows[0];
    if (saved === undefined) throw new DomainError('not_found');
    const result = delivery(saved);
    await audit(client, current, 'webhook_delivery_retried', deliveryId, {
      endpoint_id: result.endpoint_id,
    });
    return webhookDeliveryRetryResponseSchema.parse({ delivery: result });
  });
}
