import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  ideaConvertSchema,
  ideaCreateSchema,
  ideaListQuerySchema,
  ideaPatchSchema,
  type Idea,
} from '@arkebraid/contracts';
import {
  convertIdea,
  createIdea,
  listIdeas,
  restoreIdea,
  trashIdea,
  updateIdea,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
} from '../authorization/requests.js';

declare module 'fastify' {
  interface FastifyRequest {
    authorizedIdea: Idea | null;
  }
}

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

export const ideaRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/ideas',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listIdeas(
        pool,
        authenticatedActor(request),
        selected(request.authorizedProject).id,
        parsed(ideaListQuerySchema, request.query, 'Invalid idea query.'),
      ),
  );
  app.post(
    '/projects/:project_id/ideas',
    { bodyLimit: 262_144, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        ideaCreateSchema,
        request.body,
        'Invalid idea creation request.',
      );
      const result = await createIdea(
        pool,
        authenticatedActor(request),
        selected(request.authorizedProject).id,
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/ideas/${result.value.id}`)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/ideas/:idea_id',
    { config: { accessPolicy: 'idea:read' } },
    async (request, reply) => {
      const idea = selected(request.authorizedIdea);
      return reply.header('ETag', `"${idea.version}"`).send(idea);
    },
  );
  app.patch(
    '/ideas/:idea_id',
    { bodyLimit: 262_144, config: { accessPolicy: 'idea:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const input = parsed(
        ideaPatchSchema,
        request.body,
        'Invalid idea patch.',
      );
      const idea = await updateIdea(
        pool,
        authenticatedActor(request),
        selected(request.authorizedIdea).id,
        version,
        input,
      );
      return reply.header('ETag', `"${idea.version}"`).send(idea);
    },
  );
  app.delete(
    '/ideas/:idea_id',
    { bodyLimit: 4096, config: { accessPolicy: 'idea:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await trashIdea(
        pool,
        authenticatedActor(request),
        selected(request.authorizedIdea).id,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/ideas/:idea_id/restore',
    { bodyLimit: 4096, config: { accessPolicy: 'idea:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await restoreIdea(
        pool,
        authenticatedActor(request),
        selected(request.authorizedIdea).id,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/ideas/:idea_id/convert',
    { bodyLimit: 4096, config: { accessPolicy: 'idea:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        ideaConvertSchema,
        request.body === undefined ? {} : request.body,
        'Invalid idea conversion request.',
      );
      const result = await convertIdea(
        pool,
        authenticatedActor(request),
        selected(request.authorizedIdea).id,
        version,
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/tasks/${result.value.id}`)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
