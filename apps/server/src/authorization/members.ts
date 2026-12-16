import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import { projectMemberGrantSchema } from '@arkebraid/contracts';
import {
  listProjectMembers,
  removeProjectMember,
  setProjectMemberRole,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { authenticatedActor, requireEmptyBody } from './requests.js';

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

function selectedProjectId(request: FastifyRequest): string {
  const project = request.authorizedProject;
  if (!project)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return project.id;
}

export const memberRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/members',
    { config: { accessPolicy: 'project:maintain' } },
    async (request) => {
      checkNoQuery(request);
      return listProjectMembers(
        pool,
        authenticatedActor(request),
        selectedProjectId(request),
      );
    },
  );

  app.put(
    '/projects/:project_id/members/:principal_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
    async (request) => {
      checkNoQuery(request);
      const projectId = selectedProjectId(request);
      const parsed = projectMemberGrantSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project member request.',
        );
      return setProjectMemberRole(
        pool,
        authenticatedActor(request),
        projectId,
        (request.params as Record<string, string>).principal_id!,
        parsed.data,
      );
    },
  );

  app.delete(
    '/projects/:project_id/members/:principal_id',
    { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
    async (request) => {
      checkNoQuery(request);
      requireEmptyBody(request.body);
      return removeProjectMember(
        pool,
        authenticatedActor(request),
        selectedProjectId(request),
        (request.params as Record<string, string>).principal_id!,
      );
    },
  );
};
