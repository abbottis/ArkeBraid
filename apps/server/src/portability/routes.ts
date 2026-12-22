import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  projectImportCreateRequestSchema,
  projectImportMergeRequestSchema,
  portabilityExportRequestSchema,
} from '@arkebraid/contracts';
import {
  exportProject,
  importProjectCreate,
  importProjectMerge,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

const IMPORT_BODY_LIMIT = 10 * 1024 * 1024;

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

export const portabilityRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/export',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const projectId = selected(request.authorizedProject).id;
      const input = parsed(
        portabilityExportRequestSchema,
        request.query,
        'Invalid project export request.',
      );
      const bundle = await exportProject(
        pool,
        authenticatedActor(request),
        projectId,
        input.format,
      );
      return reply
        .header(
          'Content-Disposition',
          `attachment; filename="arkebraid-project-${projectId}.json"`,
        )
        .send(bundle);
    },
  );
  app.post(
    '/projects/import',
    { bodyLimit: IMPORT_BODY_LIMIT, config: { accessPolicy: 'workspace' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        projectImportCreateRequestSchema,
        request.body,
        'Invalid project import request.',
      );
      const result = await importProjectCreate(
        pool,
        authenticatedActor(request),
        key,
        input,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/projects/:project_id/import',
    { bodyLimit: IMPORT_BODY_LIMIT, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        projectImportMergeRequestSchema,
        request.body,
        'Invalid project import request.',
      );
      const result = await importProjectMerge(
        pool,
        authenticatedActor(request),
        projectId,
        key,
        input,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
