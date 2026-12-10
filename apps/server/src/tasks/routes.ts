import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  readyTaskQuerySchema,
  taskClaimSchema,
  taskCompleteSchema,
  taskCreateSchema,
  taskDependenciesQuerySchema,
  taskDependencyWriteSchema,
  taskListQuerySchema,
  taskManualBlockerWriteSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskRecoverSchema,
  taskReleaseSchema,
} from '@arkebraid/contracts';
import {
  addTaskDependency,
  cancelTask,
  claimTask,
  clearTaskManualBlocker,
  completeTask,
  createTask,
  listReadyTasks,
  listTaskDependencies,
  listTasks,
  moveTask,
  recoverTask,
  releaseTask,
  removeTaskDependency,
  reopenTask,
  restoreTask,
  setTaskManualBlocker,
  trashTask,
  updateTask,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
} from '../authorization/requests.js';

export const taskRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/tasks',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const parsed = taskListQuerySchema.safeParse(request.query);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task query.',
        );
      return listTasks(pool, authenticatedActor(request), parsed.data);
    },
  );
  app.get(
    '/tasks/ready',
    { config: { accessPolicy: 'task:write' } },
    async (request) => {
      const parsed = readyTaskQuerySchema.safeParse(request.query);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid ready task query.',
        );
      return listReadyTasks(pool, authenticatedActor(request), parsed.data);
    },
  );
  app.post(
    '/tasks',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskCreateSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task creation request.',
        );
      const result = await createTask(
        pool,
        authenticatedActor(request),
        key,
        parsed.data,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/tasks/${result.value.id}`)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/tasks/:task_id',
    { config: { accessPolicy: 'task:read' } },
    async (request, reply) => {
      const task = request.authorizedTask;
      if (!task)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return reply.header('ETag', `"${task.version}"`).send(task);
    },
  );
  app.patch(
    '/tasks/:task_id',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const parsed = taskPatchSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task patch.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const task = await updateTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        parsed.data,
      );
      return reply.header('ETag', `"${task.version}"`).send(task);
    },
  );
  app.delete(
    '/tasks/:task_id',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await trashTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/tasks/:task_id/dependencies',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const parsed = taskDependenciesQuerySchema.safeParse(request.query);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task dependencies query.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return listTaskDependencies(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        parsed.data,
      );
    },
  );
  for (const [method, command] of [
    ['POST', addTaskDependency],
    ['DELETE', removeTaskDependency],
  ] as const) {
    app.route({
      method,
      url: '/tasks/:task_id/dependencies',
      bodyLimit: 4096,
      config: { accessPolicy: 'task:write' },
      async handler(request, reply) {
        const version = expectedVersion(request.headers['if-match']);
        const key = idempotencyKey(request.headers['idempotency-key']);
        const parsed = taskDependencyWriteSchema.safeParse(request.body);
        if (!parsed.success)
          throw new AuthHttpError(
            400,
            'validation_failed',
            'Invalid task dependency request.',
          );
        if (!request.authorizedTask)
          throw new AuthHttpError(
            401,
            'unauthenticated',
            'Authentication required.',
          );
        const result = await command(
          pool,
          authenticatedActor(request),
          request.authorizedTask.id,
          version,
          key,
          parsed.data,
        );
        return reply
          .header('ETag', `"${result.value.version}"`)
          .header('Idempotency-Replayed', String(result.replayed))
          .send(result.value);
      },
    });
  }
  app.put(
    '/tasks/:task_id/blocker',
    { bodyLimit: 16_384, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskManualBlockerWriteSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid manual blocker request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await setTaskManualBlocker(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.delete(
    '/tasks/:task_id/blocker',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await clearTaskManualBlocker(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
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
    '/tasks/:task_id/claim',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskClaimSchema.safeParse(
        request.body === undefined ? {} : request.body,
      );
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task claim request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await claimTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .code(200)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/tasks/:task_id/release',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskReleaseSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task release request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await releaseTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .code(200)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/tasks/:task_id/complete',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskCompleteSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task completion request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await completeTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .code(200)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/tasks/:task_id/recover',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskRecoverSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task recovery request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await recoverTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .code(200)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/tasks/:task_id/move',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = taskMoveSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid task move request.',
        );
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const result = await moveTask(
        pool,
        authenticatedActor(request),
        request.authorizedTask.id,
        version,
        key,
        parsed.data,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  for (const [action, command] of [
    ['restore', restoreTask],
    ['cancel', cancelTask],
    ['reopen', reopenTask],
  ] as const) {
    app.post(
      `/tasks/:task_id/${action}`,
      { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
      async (request, reply) => {
        const version = expectedVersion(request.headers['if-match']);
        const key = idempotencyKey(request.headers['idempotency-key']);
        requireEmptyBody(request.body);
        if (!request.authorizedTask)
          throw new AuthHttpError(
            401,
            'unauthenticated',
            'Authentication required.',
          );
        const result = await command(
          pool,
          authenticatedActor(request),
          request.authorizedTask.id,
          version,
          key,
        );
        return reply
          .header('ETag', `"${result.value.version}"`)
          .header('Idempotency-Replayed', String(result.replayed))
          .send(result.value);
      },
    );
  }
};
