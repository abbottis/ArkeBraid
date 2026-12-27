import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  recurrenceCreateInputSchema,
  recurrenceEditInputSchema,
  recurrenceListQuerySchema,
  recurrencePreviewQuerySchema,
  recurrenceSeriesRefSchema,
} from '@arkebraid/contracts';
import {
  createRecurrenceSeries,
  editRecurrenceSeries,
  endRecurrenceSeries,
  getRecurrenceSeries,
  listRecurrenceSeries,
  pauseRecurrenceSeries,
  previewRecurrence,
  reauthorizeRecurrenceSeries,
  resumeRecurrenceSeries,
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

function selected<T extends { id: string }>(record: T | null): T {
  if (!record)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return record;
}

/**
 * Ordinary empty-query validation: a route that declares no query parameters
 * rejects any supplied query field instead of silently ignoring it.
 */
function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

/**
 * The project comes from the authenticated route selector, never the body, so
 * access is decided before any ordering, limit or series lookup.
 */
function seriesSelector(params: Record<string, unknown>): {
  project_id: string;
  series_id: string;
} {
  return parsed(
    recurrenceSeriesRefSchema,
    params,
    'Invalid recurring series selector.',
  );
}

function seriesReply(
  reply: FastifyReply,
  version: number,
  replayed: boolean,
): void {
  reply
    .header('ETag', `"${version}"`)
    .header('Idempotency-Replayed', String(replayed));
}

/**
 * WP12 slice 3: scoped recurring-series REST surface.
 *
 * Reads are the ordinary project read surface and are reachable by a real
 * project read principal, including a named agent token. Every write is the
 * ordinary project write surface but the domain kernel additionally requires a
 * live human session, so a named agent or an owner API token can never enable,
 * edit, pause, resume, end or reauthorise a schedule.
 */
export const recurrenceRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/recurrence-series',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const projectId = selected(request.authorizedProject).id;
      const query = parsed(
        recurrenceListQuerySchema,
        request.query,
        'Invalid recurring series listing query.',
      );
      return listRecurrenceSeries(pool, authenticatedActor(request), {
        project_id: projectId,
        limit: query.limit,
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      });
    },
  );

  app.post(
    '/projects/:project_id/recurrence-series',
    { bodyLimit: 262_144, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        recurrenceCreateInputSchema,
        request.body,
        'Invalid recurring series creation request.',
      );
      const result = await createRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...input, project_id: projectId },
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/projects/${projectId}/recurrence-series/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/projects/:project_id/recurrence-series/:series_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      checkNoQuery(request);
      const detail = await getRecurrenceSeries(
        pool,
        authenticatedActor(request),
        seriesSelector(request.params as Record<string, unknown>),
      );
      // The strong ETag is the exact current series version, so an ordinary
      // conditional edit can send If-Match with the value it just read.
      return reply.header('ETag', `"${detail.series.version}"`).send(detail);
    },
  );

  app.get(
    '/projects/:project_id/recurrence-series/:series_id/preview',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const query = parsed(
        recurrencePreviewQuerySchema,
        request.query,
        'Invalid recurring series preview query.',
      );
      return previewRecurrence(pool, authenticatedActor(request), {
        ...ref,
        limit: query.limit,
      });
    },
  );

  app.patch(
    '/projects/:project_id/recurrence-series/:series_id',
    { bodyLimit: 262_144, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        recurrenceEditInputSchema,
        request.body,
        'Invalid recurring series edit.',
      );
      const result = await editRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...ref, version, ...input },
      );
      seriesReply(reply, result.value.version, result.replayed);
      return reply.send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/recurrence-series/:series_id/pause',
    { config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await pauseRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...ref, version },
      );
      seriesReply(reply, result.value.version, result.replayed);
      return reply.send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/recurrence-series/:series_id/resume',
    { config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await resumeRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...ref, version },
      );
      seriesReply(reply, result.value.version, result.replayed);
      return reply.send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/recurrence-series/:series_id/end',
    { config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await endRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...ref, version },
      );
      seriesReply(reply, result.value.version, result.replayed);
      return reply.send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/recurrence-series/:series_id/reauthorize',
    { config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = seriesSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await reauthorizeRecurrenceSeries(
        pool,
        authenticatedActor(request),
        key,
        { ...ref, version },
      );
      seriesReply(reply, result.value.version, result.replayed);
      return reply.send(result.value);
    },
  );
};
