import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  taskExternalLinkCreateSchema,
  taskExternalLinkIdSchema,
} from '@arkebraid/contracts';
import {
  addTaskLink,
  listTaskLinks,
  removeTaskLink,
  syncTaskLinkStatus,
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

export const linkRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  githubToken?: string | undefined;
}> = async (app, { pool, githubToken }) => {
  app.get(
    '/tasks/:task_id/links',
    { config: { accessPolicy: 'task:read' } },
    async (request) =>
      listTaskLinks(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
      ),
  );

  app.post(
    '/tasks/:task_id/links',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskExternalLinkCreateSchema,
        request.body,
        'Invalid task link request.',
      );
      const result = await addTaskLink(
        pool,
        authenticatedActor(request),
        task.id,
        version,
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/tasks/${task.id}/links/${result.value.id}`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.delete(
    '/tasks/:task_id/links/:link_id',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const linkId = parsed(
        taskExternalLinkIdSchema,
        (request.params as Record<string, unknown>).link_id,
        'Invalid task link selector.',
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await removeTaskLink(
        pool,
        authenticatedActor(request),
        task.id,
        linkId,
        version,
        key,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/tasks/:task_id/links/:link_id/sync',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request) => {
      const task = selected(request.authorizedTask);
      const linkId = parsed(
        taskExternalLinkIdSchema,
        (request.params as Record<string, unknown>).link_id,
        'Invalid task link selector.',
      );
      requireEmptyBody(request.body);
      return syncTaskLinkStatus(
        pool,
        authenticatedActor(request),
        task.id,
        linkId,
        githubToken ? { githubToken } : {},
      );
    },
  );
};
