import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  labelIdSchema,
  projectLabelCreateSchema,
  projectLabelPatchSchema,
  taskLabelsWriteSchema,
} from '@arkebraid/contracts';
import {
  createProjectLabel,
  deleteProjectLabel,
  listProjectLabels,
  setTaskLabels,
  updateProjectLabel,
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

function labelSelector(params: Record<string, unknown>): string {
  return parsed(labelIdSchema, params.label_id, 'Invalid label selector.');
}

export const labelRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/labels',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listProjectLabels(
        pool,
        authenticatedActor(request),
        selected(request.authorizedProject).id,
      ),
  );
  app.post(
    '/projects/:project_id/labels',
    { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
    async (request, reply) => {
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        projectLabelCreateSchema,
        request.body,
        'Invalid label creation request.',
      );
      const result = await createProjectLabel(
        pool,
        authenticatedActor(request),
        projectId,
        key,
        input,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/projects/${projectId}/labels/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.patch(
    '/projects/:project_id/labels/:label_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
    async (request, reply) => {
      const labelId = labelSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const input = parsed(
        projectLabelPatchSchema,
        request.body,
        'Invalid label patch.',
      );
      const label = await updateProjectLabel(
        pool,
        authenticatedActor(request),
        selected(request.authorizedProject).id,
        labelId,
        version,
        input,
      );
      return reply.header('ETag', `"${label.version}"`).send(label);
    },
  );
  app.delete(
    '/projects/:project_id/labels/:label_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
    async (request, reply) => {
      const labelId = labelSelector(request.params as Record<string, unknown>);
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const result = await deleteProjectLabel(
        pool,
        authenticatedActor(request),
        selected(request.authorizedProject).id,
        labelId,
        version,
        key,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.put(
    '/tasks/:task_id/labels',
    { bodyLimit: 4096, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskLabelsWriteSchema,
        request.body,
        'Invalid task labels request.',
      );
      const result = await setTaskLabels(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
