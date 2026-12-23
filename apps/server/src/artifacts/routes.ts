import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  artifactReferenceCreateSchema,
  artifactReferenceIdSchema,
  artifactReferenceListQuerySchema,
  projectArtifactReferenceListQuerySchema,
  projectArtifactReferencePageSchema,
} from '@arkebraid/contracts';
import {
  addTaskArtifactReference,
  listProjectArtifactReferences,
  listTaskArtifactReferences,
  removeTaskArtifactReference,
  summarizeProjectArtifactReferences,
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
 * Structured artifact references share the task/project access gates, version
 * checks, idempotency and audit behaviour of the existing task commands. The
 * legacy `/links` projection is untouched; these routes address the widened
 * table directly and never trigger GitHub synchronization.
 */
export const artifactRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/tasks/:task_id/references',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const task = selected(request.authorizedTask);
      const query = parsed(
        artifactReferenceListQuerySchema,
        request.query,
        'Invalid artifact reference query.',
      );
      return listTaskArtifactReferences(
        pool,
        authenticatedActor(request),
        task.id,
        query,
      );
    },
  );

  app.post(
    '/tasks/:task_id/references',
    { bodyLimit: 8192, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        artifactReferenceCreateSchema,
        request.body,
        'Invalid artifact reference request.',
      );
      const result = await addTaskArtifactReference(
        pool,
        authenticatedActor(request),
        task.id,
        version,
        key,
        input,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/tasks/${task.id}/references/${result.value.id}`,
        )
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.delete(
    '/tasks/:task_id/references/:reference_id',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const referenceId = parsed(
        artifactReferenceIdSchema,
        (request.params as Record<string, unknown>).reference_id,
        'Invalid artifact reference selector.',
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await removeTaskArtifactReference(
        pool,
        authenticatedActor(request),
        task.id,
        referenceId,
        version,
        key,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/projects/:project_id/references',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const project = selected(request.authorizedProject);
      const query = parsed(
        projectArtifactReferenceListQuerySchema,
        request.query,
        'Invalid artifact reference query.',
      );
      const [page, summary] = await Promise.all([
        listProjectArtifactReferences(
          pool,
          authenticatedActor(request),
          project.id,
          query,
        ),
        summarizeProjectArtifactReferences(
          pool,
          authenticatedActor(request),
          project.id,
        ),
      ]);
      return projectArtifactReferencePageSchema.parse({
        ...page,
        summary,
      });
    },
  );
};
