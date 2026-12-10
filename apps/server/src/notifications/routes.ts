import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import { notificationDeliveryListQuerySchema } from '@arkebraid/contracts';
import {
  getNotificationPreferences,
  listNotificationDeliveries,
  listNotifications,
  markNotificationRead,
  retryNotificationDelivery,
  updateNotificationPreference,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import { authenticatedActor } from '../authorization/requests.js';

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

export const notificationRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  const config = { accessPolicy: 'identity' } as const;
  app.get('/notifications', { config }, (request) =>
    listNotifications(pool, authenticatedActor(request), request.query),
  );

  app.put<{ Params: { notification_id: string } }>(
    '/notifications/:notification_id/read',
    { config, bodyLimit: 1024 },
    (request) => {
      checkNoQuery(request);
      if (request.body !== undefined)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'This command takes no body.',
        );
      return markNotificationRead(
        pool,
        authenticatedActor(request),
        request.params.notification_id,
      );
    },
  );

  app.get('/notification-preferences', { config }, (request) => {
    checkNoQuery(request);
    return getNotificationPreferences(pool, authenticatedActor(request));
  });

  app.get('/notification-deliveries', { config }, (request) => {
    const parsed = notificationDeliveryListQuerySchema.safeParse(request.query);
    if (!parsed.success)
      throw new AuthHttpError(
        400,
        'validation_failed',
        'Invalid delivery ledger query.',
      );
    return listNotificationDeliveries(
      pool,
      authenticatedActor(request),
      parsed.data,
    );
  });

  app.post<{ Params: { delivery_id: string } }>(
    '/notification-deliveries/:delivery_id/retry',
    { config, bodyLimit: 1024 },
    (request) => {
      checkNoQuery(request);
      if (request.body !== undefined)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'This command takes no body.',
        );
      return retryNotificationDelivery(
        pool,
        authenticatedActor(request),
        request.params.delivery_id,
      );
    },
  );

  app.patch<{ Params: { channel: string } }>(
    '/notification-preferences/:channel',
    { config, bodyLimit: 1024 },
    async (request, reply) => {
      checkNoQuery(request);
      const ifMatch = request.headers['if-match'];
      const version = ifMatch === '"0"' ? 0 : expectedVersion(ifMatch);
      const result = await updateNotificationPreference(
        pool,
        authenticatedActor(request),
        request.params.channel,
        version,
        request.body,
      );
      reply.header('ETag', `"${result.preference.version}"`);
      return result;
    },
  );
};
