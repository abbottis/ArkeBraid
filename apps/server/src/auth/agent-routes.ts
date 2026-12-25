import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  agentCreateSchema,
  agentGrantSchema,
  agentTokenIssueSchema,
} from '@arkebraid/contracts';
import {
  createAgentForOwner,
  getAgentForOwner,
  getProjectGrantForOwner,
  issueAgentTokenForOwner,
  listAgentsForOwner,
  revokeAgentTokenForOwner,
  revokeProjectGrantForOwner,
  setProjectGrantForOwner,
} from '@arkebraid/domain';
import type { AuthConfig } from './config.js';
import { AuthHttpError } from './errors.js';
import { generateAgentToken, hashAgentToken } from './credentials.js';
import { authenticatedActor } from '../authorization/requests.js';
import {
  agentDetailResponse,
  agentGrantCapabilitiesResponse,
  agentGrantResponse,
  agentGrantRevokeResponse,
  agentListResponse,
  agentResponse,
  agentTokenIssueResponse,
  agentTokenRevokeResponse,
} from './agent-wire.js';

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

function requireNoBody(request: FastifyRequest): void {
  if (request.body !== undefined)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'This command takes no body.',
    );
}

/**
 * Owner-session agent administration. Every route is registered inside the
 * authenticated API scope, so it inherits the same-origin check, CSRF
 * enforcement for cookie sessions and no-store responses. The domain layer
 * additionally re-checks the live owner session inside the transaction.
 */
export const agentRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  config: AuthConfig;
}> = async (app, { pool, config }) => {
  const routeConfig = { accessPolicy: 'owner' } as const;

  app.get('/agents', { config: routeConfig }, async (request) => {
    checkNoQuery(request);
    const result = await listAgentsForOwner(pool, authenticatedActor(request));
    return agentListResponse(result.agents, config.origin);
  });

  app.post(
    '/agents',
    { config: routeConfig, bodyLimit: 1024 },
    async (request) => {
      checkNoQuery(request);
      const parsed = agentCreateSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid agent name.',
        );
      const result = await createAgentForOwner(
        pool,
        authenticatedActor(request),
        parsed.data.name,
      );
      return agentResponse(result.agent);
    },
  );

  app.get<{ Params: { agent_id: string } }>(
    '/agents/:agent_id',
    { config: routeConfig },
    async (request) => {
      checkNoQuery(request);
      const result = await getAgentForOwner(
        pool,
        authenticatedActor(request),
        request.params.agent_id,
      );
      return agentDetailResponse(result.detail);
    },
  );

  app.post<{ Params: { agent_id: string } }>(
    '/agents/:agent_id/tokens',
    { config: routeConfig, bodyLimit: 1024 },
    async (request) => {
      checkNoQuery(request);
      const parsed = agentTokenIssueSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid token request.',
        );
      // The raw value is generated here and returned once. Only its SHA-256
      // digest reaches the database, the audit log and the response metadata.
      const tokenValue = generateAgentToken();
      const result = await issueAgentTokenForOwner(
        pool,
        authenticatedActor(request),
        {
          agentId: request.params.agent_id,
          tokenHash: hashAgentToken(tokenValue),
          label: parsed.data.label,
          expiresAt: new Date(parsed.data.expires_at),
        },
      );
      return agentTokenIssueResponse(result.token, tokenValue, config.origin);
    },
  );

  app.post<{ Params: { agent_id: string; token_id: string } }>(
    '/agents/:agent_id/tokens/:token_id/revoke',
    { config: routeConfig, bodyLimit: 1024 },
    async (request) => {
      checkNoQuery(request);
      requireNoBody(request);
      const result = await revokeAgentTokenForOwner(
        pool,
        authenticatedActor(request),
        request.params.agent_id,
        request.params.token_id,
      );
      return agentTokenRevokeResponse(result);
    },
  );

  app.put<{ Params: { project_id: string; agent_id: string } }>(
    '/projects/:project_id/grants/:agent_id',
    { config: routeConfig, bodyLimit: 1024 },
    async (request) => {
      checkNoQuery(request);
      const parsed = agentGrantSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project grant.',
        );
      const preset = parsed.data.preset;
      const result = await setProjectGrantForOwner(
        pool,
        authenticatedActor(request),
        {
          projectId: request.params.project_id,
          agentId: request.params.agent_id,
          level: parsed.data.level,
          pullEnabled: parsed.data.pull_enabled,
          // Omitted preserves the stored preset; an explicit null clears it.
          ...(preset === undefined ? {} : { preset }),
        },
      );
      return agentGrantResponse(result);
    },
  );

  app.get<{ Params: { project_id: string; agent_id: string } }>(
    '/projects/:project_id/grants/:agent_id',
    { config: routeConfig },
    async (request) => {
      checkNoQuery(request);
      const result = await getProjectGrantForOwner(
        pool,
        authenticatedActor(request),
        request.params.project_id,
        request.params.agent_id,
      );
      return agentGrantCapabilitiesResponse(result);
    },
  );

  app.delete<{ Params: { project_id: string; agent_id: string } }>(
    '/projects/:project_id/grants/:agent_id',
    { config: routeConfig, bodyLimit: 1024 },
    async (request) => {
      checkNoQuery(request);
      requireNoBody(request);
      const result = await revokeProjectGrantForOwner(
        pool,
        authenticatedActor(request),
        request.params.project_id,
        request.params.agent_id,
      );
      return agentGrantRevokeResponse(result);
    },
  );
};
