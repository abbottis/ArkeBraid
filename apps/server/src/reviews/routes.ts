import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  projectReviewPolicyCommandSchema,
  reviewHistoryQuerySchema,
  reviewQueueQuerySchema,
  taskReviewAcceptanceSchema,
  taskReviewChangeRequestSchema,
  taskReviewSubmitSchema,
} from '@arkebraid/contracts';
import {
  acceptTaskReview,
  currentReviewPolicy,
  getTask,
  getTaskReview,
  getTaskReviewHistory,
  getTaskReviewStatus,
  listReviewQueue,
  readTransaction,
  requestReviewChanges,
  setProjectReviewPolicy,
  submitTaskForReview,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

function invalid(message: string): AuthHttpError {
  return new AuthHttpError(400, 'validation_failed', message);
}

/**
 * Bounded review transport. Every route is a normal explicit-policy command;
 * the domain kernel re-checks current human authority, request containment and
 * the frozen submission identity inside its own transaction, so the route
 * policy is only the outer ACL. Human decisions and policy activation never
 * become agent-reachable (see the route capability overrides).
 */
export const reviewRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/review-policy',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const project = request.authorizedProject;
      if (!project)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return readTransaction(pool, (client) =>
        currentReviewPolicy(client, authenticatedActor(request), project.id),
      );
    },
  );

  app.put(
    '/projects/:project_id/review-policy',
    { bodyLimit: 4096, config: { accessPolicy: 'owner' } },
    async (request, reply) => {
      const parsed = projectReviewPolicyCommandSchema.safeParse(request.body);
      if (!parsed.success) throw invalid('Invalid review policy request.');
      const key = idempotencyKey(request.headers['idempotency-key']);
      const raw = request.headers['if-match'];
      const version = raw === undefined ? null : expectedVersion(raw);
      const params = request.params as { project_id: string };
      const result = await setProjectReviewPolicy(
        pool,
        authenticatedActor(request),
        params.project_id,
        version,
        key,
        parsed.data,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/tasks/:task_id/review',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const review = await getTaskReview(
        pool,
        authenticatedActor(request),
        task.id,
      );
      if (review === null)
        throw new AuthHttpError(404, 'not_found', 'No review for this task.');
      return review;
    },
  );

  app.get(
    '/tasks/:task_id/review/status',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return getTaskReviewStatus(pool, authenticatedActor(request), task.id);
    },
  );

  app.get(
    '/tasks/:task_id/review/history',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const parsed = reviewHistoryQuerySchema.safeParse(request.query);
      if (!parsed.success) throw invalid('Invalid review history query.');
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return getTaskReviewHistory(
        pool,
        authenticatedActor(request),
        task.id,
        parsed.data,
      );
    },
  );

  app.get(
    '/review-queue',
    { config: { accessPolicy: 'workspace' } },
    async (request) => {
      const parsed = reviewQueueQuerySchema.safeParse(request.query);
      if (!parsed.success) throw invalid('Invalid review queue query.');
      return listReviewQueue(pool, authenticatedActor(request), parsed.data);
    },
  );

  app.post(
    '/tasks/:task_id/review/submit',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskReviewSubmitSchema.safeParse(request.body);
      if (!parsed.success) throw invalid('Invalid review submission request.');
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await submitTaskForReview(
        pool,
        authenticatedActor(request),
        task.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .header('ETag', `"${result.value.request.expected_task_version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/tasks/:task_id/review/accept',
    { bodyLimit: 8192, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskReviewAcceptanceSchema.safeParse(request.body);
      if (!parsed.success) throw invalid('Invalid review acceptance request.');
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await acceptTaskReview(
        pool,
        authenticatedActor(request),
        task.id,
        version,
        key,
        parsed.data,
      );
      const current = await getTask(
        pool,
        authenticatedActor(request),
        task.id,
        'read',
      );
      return reply
        .header('ETag', `"${current.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/tasks/:task_id/review/changes',
    { bodyLimit: 8192, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskReviewChangeRequestSchema.safeParse(request.body);
      if (!parsed.success) throw invalid('Invalid review change request.');
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await requestReviewChanges(
        pool,
        authenticatedActor(request),
        task.id,
        version,
        key,
        parsed.data,
      );
      const current = await getTask(
        pool,
        authenticatedActor(request),
        task.id,
        'read',
      );
      return reply
        .header('ETag', `"${current.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
