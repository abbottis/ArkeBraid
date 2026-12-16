import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthIdentity, Database } from '@arkebraid/db';
import {
  mfaConfirmResponseSchema,
  mfaDisableResponseSchema,
  mfaEnrollResponseSchema,
  mfaStatusResponseSchema,
  oidcConfigResponseSchema,
} from '@arkebraid/contracts';
import { buildApp } from '../app.js';
import { authenticateRequest } from './identity.js';
import { totpCodeForStep } from './totp.js';

vi.mock('./identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000006';
const origin = 'https://api.example.test';
const sessionSecret = 'fixture-only-session-secret-private-0123456789';

const ownerIdentity: AuthIdentity = {
  workspaceId,
  principalId: ownerId,
  kind: 'human',
  displayName: 'Fixture owner',
  credentialVersion: 1,
  workspaceRole: 'owner',
};
const ownerActor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session' as const,
    credentialVersion: 1,
    sessionHash: 'a'.repeat(64),
    generation: '1',
  },
};

const agentIdentity: AuthIdentity = {
  workspaceId,
  principalId: agentId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId,
};
const agentActor = {
  workspaceId,
  principalId: agentId,
  proof: {
    kind: 'api_token' as const,
    tokenId,
    tokenHash: 'b'.repeat(64),
  },
};

type QueryInput = string | { text: string; values?: unknown[] };
type QueryResult = { rows: unknown[]; rowCount: number };

function queryParts(
  input: QueryInput,
  values?: unknown[],
): { text: string; values: unknown[] } {
  if (typeof input === 'string') return { text: input, values: values ?? [] };
  return { text: input.text, values: input.values ?? [] };
}

interface FactorRow {
  secret_ciphertext: string;
  verified_at: Date | null;
  last_used_step: number | null;
}

/**
 * Session-aware in-memory pool double. It keeps the cookie session rows the
 * auth store reads and writes, retains the TOTP secret captured at enrollment
 * together with the recovery-code digests, and answers transaction control
 * statements so the route's `pool.connect()` calls run unchanged.
 */
class FakePool {
  private readonly sessions = new Map<string, unknown>();
  private readonly factors = new Map<string, FactorRow>();
  private readonly recoveryCodes = new Map<string, Set<string>>();

  readonly query = vi.fn(
    async (input: QueryInput, parameters?: unknown[]): Promise<QueryResult> => {
      const { text, values } = queryParts(input, parameters);

      if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/.test(text)) {
        return { rows: [], rowCount: 0 };
      }
      if (text.startsWith('SELECT data FROM sessions')) {
        const data = this.sessions.get(String(values[0]));
        return data === undefined
          ? { rows: [], rowCount: 0 }
          : { rows: [{ data }], rowCount: 1 };
      }
      if (text.startsWith('INSERT INTO sessions')) {
        this.sessions.set(
          String(values[0]),
          typeof values[4] === 'string' ? JSON.parse(values[4]) : {},
        );
        return { rows: [{ session_hash: values[0] }], rowCount: 1 };
      }
      if (text.startsWith('UPDATE sessions')) {
        this.sessions.set(
          String(values[0]),
          typeof values[4] === 'string' ? JSON.parse(values[4]) : {},
        );
        return { rows: [{ session_hash: values[0] }], rowCount: 1 };
      }
      if (text.startsWith('DELETE FROM sessions')) {
        this.sessions.delete(String(values[0]));
        return { rows: [], rowCount: 0 };
      }
      if (text.startsWith('INSERT INTO auth_rate_limits')) {
        return { rows: [{ current: 1, ttl: 60_000 }], rowCount: 1 };
      }
      if (text.includes('mfa_totp_factors')) {
        const key = `${String(values[0])}:${String(values[1])}`;
        const factor = this.factors.get(key);
        if (text.startsWith('INSERT INTO mfa_totp_factors')) {
          this.factors.set(key, {
            secret_ciphertext: String(values[2]),
            verified_at: null,
            last_used_step: null,
          });
          return { rows: [], rowCount: 1 };
        }
        if (text.startsWith('UPDATE mfa_totp_factors')) {
          if (factor && text.includes('verified_at = clock_timestamp()')) {
            factor.verified_at = new Date();
            factor.last_used_step = Number(values[2]);
          } else if (factor) {
            factor.last_used_step = Number(values[2]);
          }
          return { rows: [], rowCount: 1 };
        }
        if (text.startsWith('DELETE FROM mfa_totp_factors')) {
          this.factors.delete(key);
          return { rows: [], rowCount: 1 };
        }
        if (text.includes('verified_at IS NOT NULL')) {
          return factor && factor.verified_at !== null
            ? {
                rows: [
                  {
                    secret_ciphertext: factor.secret_ciphertext,
                    last_used_step: factor.last_used_step,
                  },
                ],
                rowCount: 1,
              }
            : { rows: [], rowCount: 0 };
        }
        if (text.includes('secret_ciphertext')) {
          return factor
            ? {
                rows: [
                  {
                    secret_ciphertext: factor.secret_ciphertext,
                    verified_at: factor.verified_at,
                  },
                ],
                rowCount: 1,
              }
            : { rows: [], rowCount: 0 };
        }
        return factor
          ? { rows: [{ verified_at: factor.verified_at }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (text.includes('mfa_recovery_codes')) {
        const key = `${String(values[0])}:${String(values[1])}`;
        if (text.startsWith('INSERT INTO mfa_recovery_codes')) {
          const codes = this.recoveryCodes.get(key) ?? new Set<string>();
          codes.add(String(values[2]));
          this.recoveryCodes.set(key, codes);
          return { rows: [], rowCount: 1 };
        }
        if (text.startsWith('UPDATE public.mfa_recovery_codes')) {
          const codes = this.recoveryCodes.get(key);
          const digest = String(values[2]);
          if (codes?.has(digest)) {
            codes.delete(digest);
            return { rows: [{ id: 'fixture-recovery-code' }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        if (text.startsWith('DELETE FROM mfa_recovery_codes')) {
          const codes = this.recoveryCodes.get(key);
          const count = codes?.size ?? 0;
          this.recoveryCodes.delete(key);
          return { rows: [], rowCount: count };
        }
        const codes = this.recoveryCodes.get(key);
        return { rows: [{ count: codes?.size ?? 0 }], rowCount: 1 };
      }
      if (text.includes('oidc_identities')) {
        return { rows: [], rowCount: 0 };
      }
      if (text.startsWith('INSERT INTO public.activity_log')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  );

  readonly connect = vi.fn(async () => ({
    query: this.query,
    release: () => {},
  }));

  reset(): void {
    this.sessions.clear();
    this.factors.clear();
    this.recoveryCodes.clear();
  }
}

const pool = new FakePool();
const dbPool = pool as unknown as Database['pool'];

function ownerSession(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = ownerIdentity;
    request.authMethod = 'session';
    request.authActor = ownerActor;
    return ownerIdentity;
  });
}

function agentBearer(): void {
  vi.mocked(authenticateRequest).mockImplementation(async (request) => {
    request.authIdentity = agentIdentity;
    request.authMethod = 'bearer';
    request.authActor = agentActor;
    return agentIdentity;
  });
}

/** Fetch a short-lived anonymous session and its CSRF token for cookie writes. */
async function csrfSession(
  app: FastifyInstance,
): Promise<{ cookie: string; csrfToken: string }> {
  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/csrf',
  });
  expect(response.statusCode).toBe(200);
  const raw = response.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? raw[0] : String(raw);
  const cookie = setCookie!.split(';')[0]!;
  const csrfToken = (response.json() as { csrf_token: string }).csrf_token;
  return { cookie, csrfToken };
}

describe('MFA and OIDC HTTP boundary', () => {
  let app: FastifyInstance;
  let oidcApp: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({
      logger: { level: 'error' },
      auth: {
        pool: dbPool,
        config: {
          origin,
          sessionSecret,
          cookieSecure: false,
          trustedProxies: [],
        },
      },
    });
    oidcApp = buildApp({
      logger: false,
      auth: {
        pool: dbPool,
        config: {
          origin,
          sessionSecret,
          cookieSecure: false,
          trustedProxies: [],
          oidc: {
            issuer: 'https://idp.example',
            clientId: 'arkebraid-client',
            redirectUri: `${origin}/`,
          },
        },
      },
    });
    await app.ready();
    await oidcApp.ready();
  });

  afterAll(async () => {
    await app.close();
    await oidcApp.close();
  });

  beforeEach(() => {
    pool.reset();
  });

  it('reports OIDC as disabled without a provider configuration', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/config',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ enabled: false });
    expect(oidcConfigResponseSchema.safeParse(response.json()).success).toBe(
      true,
    );
  });

  it('reports OIDC as enabled with a provider configuration', async () => {
    const response = await oidcApp.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/config',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ enabled: true });
    expect(oidcConfigResponseSchema.safeParse(response.json()).success).toBe(
      true,
    );
  });

  it('rejects an OIDC start without a provider with 503 service_unavailable', async () => {
    const { cookie, csrfToken } = await csrfSession(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/oidc/start',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({
      code: 'service_unavailable',
    });
  });

  it('returns the disabled MFA status for a human session', async () => {
    ownerSession();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/mfa',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      enabled: false,
      verified_at: null,
      remaining_recovery_codes: 0,
      oidc_linked: false,
      oidc_configured: false,
    });
    expect(mfaStatusResponseSchema.safeParse(response.json()).success).toBe(
      true,
    );
  });

  it('rejects an agent bearer token with 403 forbidden', async () => {
    agentBearer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/mfa',
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'forbidden' });
  });

  it('enrolls, confirms and disables TOTP with a recovery code', async () => {
    ownerSession();
    const { cookie, csrfToken } = await csrfSession(app);

    const enroll = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/enroll',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(enroll.statusCode).toBe(200);
    const enrollBody = enroll.json() as {
      secret: string;
      otpauth_uri: string;
    };
    expect(enrollBody.otpauth_uri.startsWith('otpauth://totp/ArkeBraid:')).toBe(
      true,
    );
    expect(mfaEnrollResponseSchema.safeParse(enrollBody).success).toBe(true);

    const confirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/confirm',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        code: totpCodeForStep(
          enrollBody.secret,
          Math.floor(Date.now() / 30_000),
        ),
      },
    });
    expect(confirm.statusCode).toBe(200);
    const confirmBody = confirm.json() as {
      enabled: boolean;
      recovery_codes: string[];
    };
    expect(confirmBody.enabled).toBe(true);
    expect(confirmBody.recovery_codes).toHaveLength(8);
    expect(mfaConfirmResponseSchema.safeParse(confirmBody).success).toBe(true);

    const [recoveryCode] = confirmBody.recovery_codes;
    expect(recoveryCode).toBeDefined();
    const disable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/disable',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { code: recoveryCode! },
    });
    expect(disable.statusCode).toBe(200);
    expect(disable.json()).toEqual({ enabled: false });
    expect(mfaDisableResponseSchema.safeParse(disable.json()).success).toBe(
      true,
    );
  });
});
