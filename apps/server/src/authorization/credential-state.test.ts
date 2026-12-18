import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Database } from '@arkebraid/db';
import { buildApp } from '../app.js';
import { AuthHttpError } from '../auth/errors.js';
import { authenticateRequest } from '../auth/identity.js';
import { JSON_API_ROUTE_POLICIES } from './policies.js';

// The released route inventory is the authority for this breadth check: every
// protected operation must be denied when authentication fails, and only the
// documented public entry points may stay reachable. The domain layer is not
// under test here; a revoked credential must never reach it. Inventory paths
// carry `:param` placeholders; the router matches any single segment, so the
// literal placeholder reaches the route and the authentication boundary.
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const origin = 'https://api.example.test';
const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];

interface InventoryEntry {
  readonly method: string;
  readonly path: string;
  readonly policy: string;
}

function inventory(): InventoryEntry[] {
  return Object.entries(JSON_API_ROUTE_POLICIES).map(([operation, policy]) => {
    const space = operation.indexOf(' ');
    return {
      method: operation.slice(0, space),
      path: operation.slice(space + 1),
      policy,
    };
  });
}

function injectOptions(entry: InventoryEntry): {
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  payload?: Record<string, never>;
} {
  const method = entry.method as
    'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  if (method === 'GET' || method === 'HEAD') return { method, url: entry.path };
  return { method, url: entry.path, payload: {} };
}

const entries = inventory();
const publicEntries = entries.filter((entry) => entry.policy === 'public');
const protectedEntries = entries.filter((entry) => entry.policy !== 'public');

const revoked = () =>
  new AuthHttpError(401, 'unauthenticated', 'Authentication required.');

describe('credential state across the released route inventory', () => {
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: {
          origin,
          sessionSecret: 'fixture-only-session-secret-private-0123456789',
          cookieSecure: true,
          trustedProxies: [],
        },
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('exposes exactly the seven documented public entry points', () => {
    expect(
      publicEntries.map((entry) => `${entry.method} ${entry.path}`).sort(),
    ).toEqual([
      'GET /api/v1/auth/csrf',
      'GET /api/v1/auth/oidc/config',
      'POST /api/v1/auth/accept-invite',
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/mfa/verify',
      'POST /api/v1/auth/oidc/callback',
      'POST /api/v1/auth/oidc/start',
    ]);
    expect(protectedEntries).toHaveLength(
      Object.keys(JSON_API_ROUTE_POLICIES).length - publicEntries.length,
    );
  });

  it.each(protectedEntries)(
    '$method $path denies a revoked credential before any domain work',
    async (entry) => {
      vi.mocked(authenticateRequest).mockRejectedValueOnce(revoked());
      const options = injectOptions(entry);
      const response = await app!.inject(options);
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toMatchObject({ code: 'unauthenticated' });
      expect(authenticateRequest).toHaveBeenCalled();
    },
  );

  it.each(protectedEntries)(
    '$method $path does not deny a valid credential at the authentication boundary',
    async (entry) => {
      vi.mocked(authenticateRequest).mockImplementationOnce(async (request) => {
        request.authIdentity = {
          workspaceId: '22222222-2222-4222-8222-222222222222',
          principalId: '22222222-2222-4222-8222-222222222223',
          kind: 'agent',
          displayName: 'Fixture agent',
          credentialVersion: 1,
          workspaceRole: 'owner',
          tokenId: '22222222-2222-4222-8222-222222222224',
        };
        request.authMethod = 'bearer';
        request.authActor = {
          workspaceId: '22222222-2222-4222-8222-222222222222',
          principalId: '22222222-2222-4222-8222-222222222223',
          proof: {
            kind: 'api_token',
            tokenId: '22222222-2222-4222-8222-222222222224',
            tokenHash: '0'.repeat(64),
          },
        };
        return request.authIdentity;
      });
      const response = await app!.inject(injectOptions(entry));
      // Authorization, validation or a fixture-pool failure may follow, but the
      // request must not be rejected as unauthenticated.
      expect(response.statusCode).not.toBe(401);
      expect(authenticateRequest).toHaveBeenCalled();
    },
  );

  it.each(publicEntries)(
    '$method $path stays reachable without credentials',
    async (entry) => {
      vi.mocked(authenticateRequest).mockRejectedValueOnce(revoked());
      const response = await app!.inject(injectOptions(entry));
      expect(response.statusCode).not.toBe(401);
      expect(authenticateRequest).not.toHaveBeenCalled();
    },
  );
});
