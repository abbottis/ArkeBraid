import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  preferencePatchSchema,
  projectViewPreferencesPatchSchema,
} from '@arkebraid/contracts';
import {
  getPreferences,
  getProjectViewPreferences,
  updatePreferences,
  updateProjectViewPreferences,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import { authenticatedActor } from '../authorization/requests.js';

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
};
