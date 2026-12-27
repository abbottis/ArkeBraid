import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  notificationDeliveryListQuerySchema,
  notificationInboxHttpQuerySchema,
  notificationReadHttpQuerySchema,
  type NotificationChannel,
} from '@arkebraid/contracts';
import {
  confirmNotificationVerification,
  getNotificationPreferences,
  getReminderPreferences,
  listNotificationDeliveries,
  listNotifications,
  markNotificationRead,
  retryNotificationDelivery,
  startNotificationVerification,
  unbindNotificationChannel,
  updateNotificationPreference,
  updateReminderPreferences,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  requireEmptyBody,
} from '../authorization/requests.js';

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

type DeliverVerificationCode = (input: {
  channel: NotificationChannel;
  destination: string;
  code: string;
}) => Promise<void>;

const transportUnavailable = () =>
  new AuthHttpError(
    503,
    'service_unavailable',
    'Notification verification transport is not configured.',
  );

const deliverVerificationCodeDefault: DeliverVerificationCode = async ({
  channel,
  destination,
  code,
}) => {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (channel === 'telegram' && token) {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: destination,
          text: `ArkeBraid verification code: ${code}`,
        }),
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) throw transportUnavailable();
    return;
  }
  throw transportUnavailable();
};

export const notificationRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  deliverVerificationCode?: DeliverVerificationCode;
}> = async (app, { pool, deliverVerificationCode }) => {
  const config = { accessPolicy: 'identity' } as const;
  const deliverCode = deliverVerificationCode ?? deliverVerificationCodeDefault;
  app.get('/notifications', { config }, (request) => {
    const parsed = notificationInboxHttpQuerySchema.safeParse(request.query);
    if (!parsed.success)
      throw new AuthHttpError(
        400,
        'validation_failed',
        'Invalid notification query.',
      );
    return listNotifications(pool, authenticatedActor(request), {
      ...parsed.data,
      // Both projections are explicit: omitted selectors keep the legacy
      // inbox result exactly as it was.
      review: parsed.data.review ?? false,
      reminders: parsed.data.reminders ?? false,
    });
  });

  app.put<{ Params: { notification_id: string } }>(
    '/notifications/:notification_id/read',
    { config, bodyLimit: 1024 },
    (request) => {
      const parsed = notificationReadHttpQuerySchema.safeParse(request.query);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid notification query.',
        );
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
        // A review or reminder row is only reachable and only returned
        // through the same explicit selector the inbox list uses.
        parsed.data.review ?? false,
        parsed.data.reminders ?? false,
      );
    },
  );

  app.get('/reminder-preferences', { config }, (request) => {
    checkNoQuery(request);
    return getReminderPreferences(pool, authenticatedActor(request));
  });

  app.patch(
    '/reminder-preferences',
    { config, bodyLimit: 1024 },
    async (request, reply) => {
      checkNoQuery(request);
      const ifMatch = request.headers['if-match'];
      const version = ifMatch === '"0"' ? 0 : expectedVersion(ifMatch);
      const result = await updateReminderPreferences(
        pool,
        authenticatedActor(request),
        version,
        request.body,
      );
      reply.header('ETag', `"${result.version}"`);
      return result;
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

  app.delete<{ Params: { channel: string } }>(
    '/notification-preferences/:channel/binding',
    { config, bodyLimit: 1024 },
    async (request, reply) => {
      checkNoQuery(request);
      requireEmptyBody(request.body);
      const result = await unbindNotificationChannel(
        pool,
        authenticatedActor(request),
        request.params.channel,
      );
      reply.header('ETag', `"${result.preference.version}"`);
      return result;
    },
  );

  app.post<{ Params: { channel: string } }>(
    '/notification-preferences/:channel/verify',
    { config, bodyLimit: 4096 },
    (request) => {
      checkNoQuery(request);
      return startNotificationVerification(
        pool,
        authenticatedActor(request),
        request.params.channel,
        request.body,
        deliverCode,
      );
    },
  );

  app.post<{ Params: { channel: string } }>(
    '/notification-preferences/:channel/verify/confirm',
    { config, bodyLimit: 1024 },
    async (request, reply) => {
      checkNoQuery(request);
      const result = await confirmNotificationVerification(
        pool,
        authenticatedActor(request),
        request.params.channel,
        request.body,
      );
      reply.header('ETag', `"${result.preference.version}"`);
      return result;
    },
  );
};
