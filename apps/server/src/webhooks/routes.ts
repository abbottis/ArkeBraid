import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  projectIdSchema,
  webhookDeliveryListQuerySchema,
  webhookEndpointCreateSchema,
  webhookEndpointPatchSchema,
  webhookIdSchema,
} from '@arkebraid/contracts';
import {
  createWebhook,
  deleteWebhook,
  listWebhookDeliveries,
  listWebhooks,
  pingWebhook,
  retryWebhookDelivery,
  rotateWebhookSecret,
  updateWebhook,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
} from '../authorization/requests.js';

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthHttpError(400, 'validation_failed', message);
  return result.data;
}

function webhookSelector(params: Record<string, unknown>): string {
  return parsed(
    webhookIdSchema,
    params.webhook_id,
    'Invalid webhook selector.',
  );
}

/**
 * Owner-only webhook administration. Registered inside the authenticated API
 * scope, so it inherits the same-origin check, CSRF enforcement for cookie
 * sessions and no-store responses. The domain layer additionally re-checks the
 * live owner session inside the transaction.
 */
export const webhookRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  webhookSecretKey: Buffer | null;
}> = async (app, { pool, webhookSecretKey }) => {
  const routeConfig = { accessPolicy: 'owner' } as const;

  app.get<{ Querystring: { project_id?: string } }>(
    '/webhooks',
    { config: routeConfig },
    async (request) => {
      const supplied = request.query.project_id;
      const projectId =
        supplied === undefined
          ? undefined
          : parsed(projectIdSchema, supplied, 'Invalid project selector.');
      return listWebhooks(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        projectId,
      );
    },
  );

  app.post(
    '/webhooks',
    { config: routeConfig, bodyLimit: 16_384 },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        webhookEndpointCreateSchema,
        request.body,
        'Invalid webhook creation request.',
      );
      const result = await createWebhook(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/webhooks/${result.value.endpoint.id}`)
        .header('ETag', `"${result.value.endpoint.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.patch<{ Params: { webhook_id: string } }>(
    '/webhooks/:webhook_id',
    { config: routeConfig, bodyLimit: 16_384 },
    async (request, reply) => {
      const webhookId = webhookSelector(
        request.params as Record<string, unknown>,
      );
      const version = expectedVersion(request.headers['if-match']);
      const patch = parsed(
        webhookEndpointPatchSchema,
        request.body,
        'Invalid webhook patch.',
      );
      const endpoint = await updateWebhook(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        webhookId,
        version,
        patch,
      );
      return reply.header('ETag', `"${endpoint.version}"`).send(endpoint);
    },
  );

  app.delete<{ Params: { webhook_id: string } }>(
    '/webhooks/:webhook_id',
    { config: routeConfig, bodyLimit: 4096 },
    async (request, reply) => {
      const webhookId = webhookSelector(
        request.params as Record<string, unknown>,
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await deleteWebhook(
        pool,
        authenticatedActor(request),
        webhookId,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post<{ Params: { webhook_id: string } }>(
    '/webhooks/:webhook_id/rotate-secret',
    { config: routeConfig, bodyLimit: 4096 },
    async (request, reply) => {
      const webhookId = webhookSelector(
        request.params as Record<string, unknown>,
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await rotateWebhookSecret(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        webhookId,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.endpoint.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post<{ Params: { webhook_id: string } }>(
    '/webhooks/:webhook_id/ping',
    { config: routeConfig, bodyLimit: 4096 },
    async (request, reply) => {
      const webhookId = webhookSelector(
        request.params as Record<string, unknown>,
      );
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await pingWebhook(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        webhookId,
        key,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get('/webhook-deliveries', { config: routeConfig }, async (request) => {
    const query = parsed(
      webhookDeliveryListQuerySchema,
      request.query,
      'Invalid webhook delivery query.',
    );
    return listWebhookDeliveries(
      pool,
      authenticatedActor(request),
      webhookSecretKey,
      query,
    );
  });

  app.post<{ Params: { delivery_id: string } }>(
    '/webhook-deliveries/:delivery_id/retry',
    { config: routeConfig, bodyLimit: 4096 },
    async (request) => {
      const deliveryId = parsed(
        webhookIdSchema,
        request.params.delivery_id,
        'Invalid webhook delivery selector.',
      );
      requireEmptyBody(request.body);
      return retryWebhookDelivery(
        pool,
        authenticatedActor(request),
        webhookSecretKey,
        deliveryId,
      );
    },
  );
};
