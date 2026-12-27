import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import { contextPolicyCommandSchema } from '@arkebraid/contracts';
import {
  currentContextPolicy,
  getClaimContext,
  setContextPolicy,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

function invalid(message: string): AuthHttpError {
  return new AuthHttpError(400, 'validation_failed', message);
}

/**
 * WP14 transport. The policy pair mirrors the existing review-policy pattern:
 * a read projection and an owner-only append-only toggle. The claim-context
 * read is a normal task-read route whose domain kernel re-checks the exact
 * generation and gates the copied text on the live claimant/owner/maintainer
 * session, so the route policy is only the outer ACL.
 */
export const contextSnapshotRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/context-policy',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const project = request.authorizedProject;
      if (!project)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      return currentContextPolicy(
        pool,
        authenticatedActor(request),
        project.id,
      );
    },
  );

  app.put(
    '/projects/:project_id/context-policy',
    { bodyLimit: 4096, config: { accessPolicy: 'owner' } },
    async (request, reply) => {
      const parsed = contextPolicyCommandSchema.safeParse(request.body);
      if (!parsed.success) throw invalid('Invalid context policy request.');
      const key = idempotencyKey(request.headers['idempotency-key']);
      const raw = request.headers['if-match'];
      const version = raw === undefined ? null : expectedVersion(raw);
      const params = request.params as { project_id: string };
      const result = await setContextPolicy(
        pool,
        authenticatedActor(request),
        params.project_id,
        version,
        key,
        parsed.data,
      );
      return reply
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/tasks/:task_id/claim-context/:generation',
    { config: { accessPolicy: 'task:read' } },
    async (request) => {
      if (!request.authorizedTask)
        throw new AuthHttpError(
          401,
          'unauthenticated',
          'Authentication required.',
        );
      const params = request.params as {
        task_id: string;
        generation: string;
      };
      return getClaimContext(
        pool,
        authenticatedActor(request),
        params.task_id,
        params.generation,
      );
    },
  );
};
