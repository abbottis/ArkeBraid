import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '@arkebraid/db';
import {
  preferencePatchSchema,
  projectViewPreferencesPatchSchema,
  savedViewCreateSchema,
  savedViewPatchSchema,
} from '@arkebraid/contracts';
import {
  createSavedView,
  getPreferences,
  getProjectViewPreferences,
  getSavedView,
  listSavedViews,
  removeSavedView,
  updatePreferences,
  updateProjectViewPreferences,
  updateSavedView,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
} from '../authorization/requests.js';

function ownPreferences(request: FastifyRequest) {
  if (
    typeof request.query !== 'object' ||
    request.query === null ||
    Array.isArray(request.query) ||
    Object.keys(request.query).length > 0
  ) {
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Preference selectors are not supported.',
    );
  }
  return authenticatedActor(request);
}

function projectSelection(request: FastifyRequest) {
  const actor = ownPreferences(request);
  const projectId = request.authorizedProject?.id;
  if (!projectId)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return { actor, projectId };
}

export const preferencesRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/preferences',
    { config: { accessPolicy: 'identity' } },
    async (request, reply) => {
      const result = await getPreferences(pool, ownPreferences(request));
      reply.header('ETag', `"${result.preferences.version}"`);
      return result;
    },
  );
  app.patch(
    '/preferences',
    { bodyLimit: 4096, config: { accessPolicy: 'identity' } },
    async (request, reply) => {
      const actor = ownPreferences(request);
      const version = expectedVersion(request.headers['if-match']);
      const parsed = preferencePatchSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid preference update.',
        );
      const result = await updatePreferences(pool, actor, version, parsed.data);
      reply.header('ETag', `"${result.preferences.version}"`);
      return result;
    },
  );
  app.get(
    '/projects/:project_id/view-preferences',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const result = await getProjectViewPreferences(pool, actor, projectId);
      reply.header('ETag', `"${result.preferences.version}"`);
      return result;
    },
  );
  app.patch(
    '/projects/:project_id/view-preferences',
    { bodyLimit: 32_768, config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const ifMatch = request.headers['if-match'];
      const version = ifMatch === '"0"' ? 0 : expectedVersion(ifMatch);
      const parsed = projectViewPreferencesPatchSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project view preference update.',
        );
      const result = await updateProjectViewPreferences(
        pool,
        actor,
        projectId,
        version,
        parsed.data,
      );
      reply.header('ETag', `"${result.preferences.version}"`);
      return result;
    },
  );

  app.get(
    '/projects/:project_id/saved-views',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const { actor, projectId } = projectSelection(request);
      return listSavedViews(pool, actor, projectId);
    },
  );
  app.post(
    '/projects/:project_id/saved-views',
    { bodyLimit: 4096, config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = savedViewCreateSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid saved view.',
        );
      const result = await createSavedView(
        pool,
        actor,
        projectId,
        key,
        parsed.data,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/projects/${projectId}/saved-views/${result.value.view.id}`,
        )
        .header('ETag', `"${result.value.view.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/projects/:project_id/saved-views/:view_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const params = z
        .object({
          view_id: z.uuid(),
        })
        .safeParse(request.params);
      if (!params.success)
        throw new AuthHttpError(400, 'validation_failed', 'Invalid view id.');
      const result = await getSavedView(
        pool,
        actor,
        projectId,
        params.data.view_id,
      );
      reply.header('ETag', `"${result.view.version}"`);
      return result;
    },
  );
  app.patch(
    '/projects/:project_id/saved-views/:view_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const version = expectedVersion(request.headers['if-match']);
      const params = z.object({ view_id: z.uuid() }).safeParse(request.params);
      if (!params.success)
        throw new AuthHttpError(400, 'validation_failed', 'Invalid view id.');
      const parsed = savedViewPatchSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid saved view update.',
        );
      const result = await updateSavedView(
        pool,
        actor,
        projectId,
        params.data.view_id,
        version,
        parsed.data,
      );
      reply.header('ETag', `"${result.view.version}"`);
      return result;
    },
  );
  app.delete(
    '/projects/:project_id/saved-views/:view_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const { actor, projectId } = projectSelection(request);
      const version = expectedVersion(request.headers['if-match']);
      requireEmptyBody(request.body);
      const params = z.object({ view_id: z.uuid() }).safeParse(request.params);
      if (!params.success)
        throw new AuthHttpError(400, 'validation_failed', 'Invalid view id.');
      await removeSavedView(
        pool,
        actor,
        projectId,
        params.data.view_id,
        version,
      );
      return reply.code(204).send();
    },
  );
};
