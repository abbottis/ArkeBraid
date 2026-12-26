import type { FastifyPluginAsync } from 'fastify';
import {
  searchQuerySchema,
  projectListQuerySchema,
  projectPatchSchema,
  projectCreateSchema,
  projectLifecycleActions,
  projectUnarchiveSchema,
  contextHttpQuerySchema,
} from '@arkebraid/contracts';
import {
  createProject,
  getProjectContext,
  listProjects,
  searchWorkspace,
  transitionProject,
  updateProject,
} from '@arkebraid/domain';
import type { Database } from '@arkebraid/db';
import { AuthHttpError } from '../auth/errors.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
} from './requests.js';

export function expectedVersion(header: string | undefined): number {
  if (!header || !/^"[1-9][0-9]{0,9}"$/.test(header))
    throw new AuthHttpError(
      409,
      'conflict_stale_version',
      'A current strong If-Match version is required.',
    );
  const value = Number(header.slice(1, -1));
  if (value > 2_147_483_647)
    throw new AuthHttpError(
      409,
      'conflict_stale_version',
      'A current strong If-Match version is required.',
    );
  return value;
}
export const projectRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/search',
    { config: { accessPolicy: 'workspace' } },
    async (request) => {
      const parsed = searchQuerySchema.safeParse(request.query);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid search query.',
        );
      return searchWorkspace(pool, authenticatedActor(request), parsed.data);
    },
  );
  for (const action of projectLifecycleActions) {
    app.post(
      `/projects/:project_id/${action}`,
      { bodyLimit: 4096, config: { accessPolicy: 'project:maintain' } },
      async (request, reply) => {
        const actor = authenticatedActor(request);
        const projectId = request.authorizedProject?.id;
        if (projectId === undefined)
          throw new AuthHttpError(
            401,
            'unauthenticated',
            'Authentication required.',
          );
        const version = expectedVersion(request.headers['if-match']);
        let project;
        if (action === 'unarchive') {
          const body = projectUnarchiveSchema.safeParse(request.body);
          if (!body.success)
            throw new AuthHttpError(
              400,
              'validation_failed',
              'Choose an active or paused project status.',
            );
          project = await transitionProject(pool, actor, projectId, version, {
            action,
            status: body.data.status,
          });
        } else {
          requireEmptyBody(request.body);
          project = await transitionProject(pool, actor, projectId, version, {
            action,
          });
        }
        reply.header('ETag', `"${project.version}"`);
        return project;
      },
    );
  }
  app.post(
    '/projects',
    { bodyLimit: 262_144, config: { accessPolicy: 'workspace' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const parsed = projectCreateSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project creation request.',
        );
      const result = await createProject(
        pool,
        authenticatedActor(request),
        key,
        parsed.data,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/projects/${result.value.id}`)
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/projects',
    { config: { accessPolicy: 'workspace' } },
    async (request) => {
      const query = projectListQuerySchema.safeParse(request.query);
      if (!query.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project query.',
        );
      if (!request.authActor)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return listProjects(pool, request.authActor, {
        limit: query.data.limit,
        ...(query.data.cursor === undefined
          ? {}
          : { cursor: query.data.cursor }),
      });
    },
  );
  app.get(
    '/projects/:project_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      if (!request.authorizedProject)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      reply.header('ETag', `"${request.authorizedProject.version}"`);
      return request.authorizedProject;
    },
  );
  app.get(
    '/projects/:project_id/context',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      if (!request.authActor || !request.authorizedProject)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const query = contextHttpQuerySchema.safeParse(request.query);
      if (!query.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid context query.',
        );
      const context = await getProjectContext(
        pool,
        request.authActor,
        request.authorizedProject.id,
        {
          limit: query.data.limit,
          cursor: query.data.cursor,
          handoff_cursor: query.data.handoff_cursor,
          decisions: query.data.decisions ?? false,
          decisions_cursor: query.data.decisions_cursor,
          references: query.data.references ?? false,
          references_cursor: query.data.references_cursor,
          evidence: query.data.evidence ?? false,
          evidence_cursor: query.data.evidence_cursor,
          review: query.data.review ?? false,
          review_cursor: query.data.review_cursor,
        },
      );
      reply.header('ETag', JSON.stringify(context.freshness.as_of));
      return context;
    },
  );
  app.patch(
    '/projects/:project_id',
    { bodyLimit: 1_048_576, config: { accessPolicy: 'project:maintain' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const patch = projectPatchSchema.safeParse(request.body);
      if (!patch.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project patch.',
        );
      if (!request.authActor || !request.authorizedProject)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const project = await updateProject(
        pool,
        request.authActor,
        request.authorizedProject.id,
        version,
        patch.data,
      );
      reply.header('ETag', `"${project.version}"`);
      return project;
    },
  );
};
