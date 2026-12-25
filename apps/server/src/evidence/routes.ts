import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceObservationCreateSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
} from '@arkebraid/contracts';
import {
  listTaskEvidence,
  listTaskSubmissions,
  observeEvidence,
  recordEvidence,
  recordSubmission,
  verifyEvidence,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import {
  authenticatedActor,
  idempotencyKey,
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
 * WP08 evidence transport. Every route delegates to a scoped domain command
 * that revalidates the actor, source identity, version and scope under the
 * canonical project lock. These commands never change the task version, so no
 * route sets an ETag and none of them touch completion, claims or lifecycle.
 */
export const evidenceRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  githubToken?: string | undefined;
}> = async (app, { pool, githubToken }) => {
  app.get(
    '/tasks/:task_id/submissions',
    { config: { accessPolicy: 'task:read' } },
    async (request) =>
      listTaskSubmissions(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
      ),
  );

  app.post(
    '/tasks/:task_id/submissions',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskSubmissionCreateSchema,
        request.body,
        'Invalid task submission request.',
      );
      const result = await recordSubmission(
        pool,
        authenticatedActor(request),
        task.id,
        key,
        input,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/tasks/${task.id}/submissions/${result.value.id}`,
        )
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/tasks/:task_id/evidence',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const task = selected(request.authorizedTask);
      const query = parsed(
        taskEvidenceListQuerySchema,
        request.query,
        'Invalid evidence query.',
      );
      return listTaskEvidence(
        pool,
        authenticatedActor(request),
        task.id,
        query,
      );
    },
  );

  app.post(
    '/tasks/:task_id/evidence',
    { bodyLimit: 8192, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskEvidenceCreateSchema,
        request.body,
        'Invalid evidence report request.',
      );
      const result = await recordEvidence(
        pool,
        authenticatedActor(request),
        task.id,
        key,
        input,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/tasks/${task.id}/evidence/${result.value.id}`,
        )
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/tasks/:task_id/evidence/observations',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskEvidenceObservationCreateSchema,
        request.body,
        'Invalid evidence observation request.',
      );
      const result = await observeEvidence(
        pool,
        authenticatedActor(request),
        task.id,
        key,
        input,
        githubToken ? { githubToken } : {},
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/tasks/${task.id}/evidence/${result.value.id}`,
        )
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/tasks/:task_id/evidence/verifications',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const task = selected(request.authorizedTask);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskEvidenceVerificationCreateSchema,
        request.body,
        'Invalid evidence verification request.',
      );
      const result = await verifyEvidence(
        pool,
        authenticatedActor(request),
        task.id,
        key,
        input,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
