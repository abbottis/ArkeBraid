import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  activityListQuerySchema,
  commentCreateSchema,
  commentListQuerySchema,
} from '@arkebraid/contracts';
import {
  createComment,
  listComments,
  listProjectActivity,
  listTaskActivity,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

function selectedId(record: { id: string } | null): string {
  if (!record)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return record.id;
}

export const collaborationRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/activity',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const query = activityListQuerySchema.safeParse(request.query);
      if (!query.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid activity query.',
        );
      return listProjectActivity(
        pool,
        authenticatedActor(request),
        selectedId(request.authorizedProject),
        query.data,
      );
    },
  );

  app.get(
    '/tasks/:task_id/activity',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      const query = activityListQuerySchema.safeParse(request.query);
      if (!query.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid activity query.',
        );
      return listTaskActivity(
        pool,
        authenticatedActor(request),
        selectedId(request.authorizedTask),
        query.data,
      );
    },
  );

  for (const kind of ['task', 'question'] as const) {
    const path = `/${kind}s/:${kind}_id/comments`;
    const scope = (request: FastifyRequest) => ({
      kind,
      id: selectedId(
        kind === 'task' ? request.authorizedTask : request.authorizedQuestion,
      ),
    });
    app.get(
      path,
      { config: { accessPolicy: `${kind}:read` } },
      async (request) => {
        const query = commentListQuerySchema.safeParse(request.query);
        if (!query.success)
          throw new AuthHttpError(
            400,
            'validation_failed',
            'Invalid comment query.',
          );
        return listComments(
          pool,
          authenticatedActor(request),
          scope(request),
          query.data,
        );
      },
    );
    app.post(
      path,
      { bodyLimit: 262_144, config: { accessPolicy: `${kind}:write` } },
      async (request, reply) => {
        const key = idempotencyKey(request.headers['idempotency-key']);
        const body = commentCreateSchema.safeParse(request.body);
        if (!body.success)
          throw new AuthHttpError(400, 'validation_failed', 'Invalid comment.');
        const result = await createComment(
          pool,
          authenticatedActor(request),
          scope(request),
          key,
          body.data,
        );
        return reply
          .code(201)
          .header('Idempotency-Replayed', String(result.replayed))
          .send(result.value);
      },
    );
  }
};
