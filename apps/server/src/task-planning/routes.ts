import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import { taskPlanningPatchSchema } from '@arkebraid/contracts';
import { getTaskPlanning, updateTaskPlanning } from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

/**
 * WP15 task estimate planning routes.
 *
 * A strict, minimal, HTTP-only planning projection for the optional authored
 * effort estimate of one task. It is deliberately separate from the default
 * task routes: the existing task table projection, the ready/context/legacy
 * MCP projections and the generic task PATCH stay byte-identical. Reads use
 * the ordinary task read policy; writes reuse the ordinary task update
 * authority with the strong task If-Match, a scoped Idempotency-Key and the
 * canonical task lock. Nothing here schedules, measures elapsed time or
 * changes readiness, claim, review or lifecycle.
 */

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

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

function recordReply(reply: FastifyReply, version: number): void {
  reply.header('ETag', `"${version}"`);
}

const TASK_PLANNING_WRITE_BODY_LIMIT = 4_096;

export const taskPlanningRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/tasks/:task_id/planning',
    { config: { accessPolicy: 'task:read' } },
    async (request, reply) => {
      checkNoQuery(request);
      const planning = await getTaskPlanning(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
      );
      recordReply(reply, planning.task_version);
      return reply.send(planning);
    },
  );

  app.patch(
    '/tasks/:task_id/planning',
    {
      bodyLimit: TASK_PLANNING_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'task:write' },
    },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskPlanningPatchSchema,
        request.body,
        'Invalid task planning request.',
      );
      const result = await updateTaskPlanning(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.task_version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
