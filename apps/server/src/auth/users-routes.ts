import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  acceptInviteRequestSchema,
  AUTH_LIMITS,
  userInvitationCreateSchema,
} from '@arkebraid/contracts';
import {
  acceptUserInvitation,
  createUserInvitation,
  disableWorkspaceUser,
  listWorkspaceUsers,
  revokeUserInvitation,
} from '@arkebraid/domain';
import { hashPassword } from './password.js';
import { AuthHttpError } from './errors.js';
import {
  authenticatedActor,
  requireEmptyBody,
} from '../authorization/requests.js';

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

const forbidden = () =>
  new AuthHttpError(403, 'forbidden', 'Operation not permitted.');

export const userRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  const ownerConfig = { accessPolicy: 'owner' } as const;

  app.get('/users', { config: ownerConfig }, async (request) => {
    checkNoQuery(request);
    return listWorkspaceUsers(pool, authenticatedActor(request));
  });

  app.post(
    '/users/invitations',
    { bodyLimit: 4096, config: ownerConfig },
    async (request, reply) => {
      checkNoQuery(request);
      const parsed = userInvitationCreateSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid user invitation request.',
        );
      const issued = await createUserInvitation(
        pool,
        authenticatedActor(request),
        parsed.data,
      );
      return reply.code(201).send(issued);
    },
  );

  app.post(
    '/users/invitations/:invitation_id/revoke',
    { bodyLimit: 1024, config: ownerConfig },
    async (request) => {
      checkNoQuery(request);
      requireEmptyBody(request.body);
      return revokeUserInvitation(
        pool,
        authenticatedActor(request),
        (request.params as Record<string, string>).invitation_id!,
      );
    },
  );

  app.post(
    '/users/:principal_id/disable',
    { bodyLimit: 1024, config: ownerConfig },
    async (request) => {
      checkNoQuery(request);
      requireEmptyBody(request.body);
      return disableWorkspaceUser(
        pool,
        authenticatedActor(request),
        (request.params as Record<string, string>).principal_id!,
      );
    },
  );

  app.post(
    '/auth/accept-invite',
    {
      bodyLimit: 4096,
      config: {
        accessPolicy: 'public',
        rateLimit: {
          max: AUTH_LIMITS.loginIpMax,
          timeWindow: AUTH_LIMITS.loginWindowMs,
        },
      },
      onRequest: app.csrfProtection,
    },
    async (request, reply) => {
      if (request.headers.authorization !== undefined) throw forbidden();
      const parsed = acceptInviteRequestSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid invitation acceptance request.',
        );
      const passwordHash = await hashPassword(parsed.data.password);
      const accepted = await acceptUserInvitation(pool, {
        token: parsed.data.token,
        passwordHash,
        ...(parsed.data.display_name
          ? { displayName: parsed.data.display_name }
          : {}),
      });
      return reply.code(201).send(accepted);
    },
  );
};
