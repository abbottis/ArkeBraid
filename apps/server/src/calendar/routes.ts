import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import { calendarListQuerySchema } from '@arkebraid/contracts';
import { listCalendar } from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { authenticatedActor } from '../authorization/requests.js';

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
 * Read-only project calendar (WP13 slice).
 *
 * One additive projection of existing due dates and milestone targets. It is
 * an ordinary project read: no audit event, no idempotency, no ETag and no
 * write. The domain re-checks the current project access on every page, so a
 * continuation cursor never outlives the caller's access.
 */
export const calendarRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/calendar',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const projectId = selected(request.authorizedProject).id;
      const query = parsed(
        calendarListQuerySchema,
        request.query,
        'Invalid calendar query.',
      );
      return listCalendar(pool, authenticatedActor(request), projectId, query);
    },
  );
};
