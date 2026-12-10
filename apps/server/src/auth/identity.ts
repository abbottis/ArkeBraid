import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import {
  getOwnerIdentity,
  getAgentIdentity,
  type AuthIdentity,
  type Database,
} from '@arkebraid/db';
import { AUTH_LIMITS } from '@arkebraid/contracts';
import { consumeRateLimit } from './stores.js';
import { AuthHttpError } from './errors.js';
import './types.js';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const unauthenticated = () =>
  new AuthHttpError(401, 'unauthenticated', 'Authentication required.');

/** Called once per request; domain transactions revalidate the server-derived proof. */
export async function authenticateRequest(
  request: FastifyRequest,
  pool: Database['pool'],
): Promise<AuthIdentity> {
  if (request.authIdentity) return request.authIdentity;
  const authorization = request.headers.authorization;
  if (authorization !== undefined) {
    const match = /^Bearer (ab_[A-Za-z0-9_-]{43})$/.exec(authorization);
    if (!match) throw unauthenticated();
    const tokenHash = sha256(match[1]!);
    const found = await getAgentIdentity(pool, tokenHash);
    if (!found?.tokenId) throw unauthenticated();
    const bucket = await consumeRateLimit(
      pool,
      `agent-token:${found.tokenId}`,
      AUTH_LIMITS.agentWindowMs,
    );
    if (bucket.current > AUTH_LIMITS.agentTokenMax)
      throw new AuthHttpError(
        429,
        'rate_limited',
        'Request limit exceeded.',
        Math.max(1, Math.ceil(bucket.ttl / 1000)),
      );
    request.authMethod = 'bearer';
    request.authActor = Object.freeze({
      principalId: found.principalId,
      workspaceId: found.workspaceId,
      proof: Object.freeze({
        kind: 'api_token' as const,
        tokenId: found.tokenId,
        tokenHash,
      }),
    });
    request.authIdentity = found;
    return found;
  }
  const current = request.session;
  if (
    !current?.principalId ||
    !current.workspaceId ||
    !current.credentialVersion
  )
    throw unauthenticated();
  const found = await getOwnerIdentity(pool, {
    principalId: current.principalId,
    workspaceId: current.workspaceId,
    credentialVersion: current.credentialVersion,
  });
  if (!found) throw unauthenticated();
  request.authMethod = 'session';
  request.authActor = Object.freeze({
    principalId: found.principalId,
    workspaceId: found.workspaceId,
    proof: Object.freeze({
      kind: 'session' as const,
      credentialVersion: found.credentialVersion,
      sessionHash: sha256(current.sessionStoreId),
      generation: current.sessionId,
    }),
  });
  request.authIdentity = found;
  return found;
}
