import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AUTH_LIMITS,
  mfaCodeRequestSchema,
  oidcCallbackRequestSchema,
} from '@arkebraid/contracts';
import {
  getHumanIdentity,
  writeAuthAudit,
  type AuthIdentity,
  type Database,
} from '@arkebraid/db';
import { requireEmptyBody } from '../authorization/requests.js';
import type { AuthConfig } from './config.js';
import { AuthHttpError } from './errors.js';
import {
  createPkcePair,
  discoverOidcProvider,
  exchangeOidcCode,
} from './oidc.js';
import type { PostgresSessionStore } from './stores.js';
import {
  buildOtpauthUri,
  decryptTotpSecret,
  deriveMfaKey,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from './totp.js';
import './types.js';

type MfaCodeCheck =
  | { verified: true; method: 'totp'; step: number }
  | { verified: true; method: 'recovery'; step?: never }
  | { verified: false };

export const mfaOidcRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
  config: AuthConfig;
  sessionStore: PostgresSessionStore;
}> = async (app, { pool, config, sessionStore }) => {
  const mfaKey = deriveMfaKey(config.sessionSecret, config.mfaSecretKey);

  const requireHumanSession = (request: FastifyRequest): AuthIdentity => {
    const identity = request.authIdentity;
    if (identity?.kind !== 'human' || request.authMethod !== 'session') {
      throw new AuthHttpError(
        403,
        'forbidden',
        'A verified human session is required.',
      );
    }
    return identity;
  };

  const verifyCodeForPrincipal = async (
    client: PoolClient,
    workspaceId: string,
    principalId: string,
    code: string,
  ): Promise<MfaCodeCheck> => {
    const factor = await client.query<{
      secret_ciphertext: string;
      last_used_step: number | null;
    }>(
      `SELECT secret_ciphertext, last_used_step
       FROM mfa_totp_factors
       WHERE workspace_id = $1 AND principal_id = $2 AND verified_at IS NOT NULL
       FOR UPDATE`,
      [workspaceId, principalId],
    );
    const row = factor.rows[0];
    if (row) {
      const secret = decryptTotpSecret(row.secret_ciphertext, mfaKey);
      const step = verifyTotpCode(secret, code);
      if (step !== null) {
        await client.query(
          `UPDATE mfa_totp_factors
           SET last_used_step = $3, updated_at = clock_timestamp()
           WHERE workspace_id = $1 AND principal_id = $2`,
          [workspaceId, principalId, step],
        );
        return { verified: true, method: 'totp', step };
      }
    }

    const recovery = await client.query(
      `UPDATE public.mfa_recovery_codes
       SET used_at = clock_timestamp()
       WHERE workspace_id = $1 AND principal_id = $2 AND code_hash = $3 AND used_at IS NULL
       RETURNING id`,
      [workspaceId, principalId, hashRecoveryCode(code)],
    );
    if (recovery.rowCount === 0) {
      return { verified: false };
    }
    return { verified: true, method: 'recovery' };
  };

  const audit = async (
    client: PoolClient,
    workspaceId: string,
    actorId: string,
    event: string,
  ): Promise<void> => {
    await writeAuthAudit(client, { workspaceId, actorId, event });
  };

  app.get(
    '/auth/mfa',
    { config: { accessPolicy: 'identity' } },
    async (request) => {
      const identity = requireHumanSession(request);
      const client = await pool.connect();
      try {
        const factors = await client.query<{ verified_at: Date | null }>(
          `SELECT verified_at
         FROM mfa_totp_factors
         WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId],
        );
        const verifiedAt = factors.rows[0]?.verified_at ?? null;

        const recovery = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count
         FROM mfa_recovery_codes
         WHERE workspace_id = $1 AND principal_id = $2 AND used_at IS NULL`,
          [identity.workspaceId, identity.principalId],
        );

        const oidc = await client.query(
          `SELECT 1
         FROM oidc_identities
         WHERE workspace_id = $1 AND principal_id = $2
         LIMIT 1`,
          [identity.workspaceId, identity.principalId],
        );

        return {
          enabled: verifiedAt !== null,
          verified_at:
            verifiedAt instanceof Date ? verifiedAt.toISOString() : verifiedAt,
          remaining_recovery_codes: recovery.rows[0]?.count ?? 0,
          oidc_linked: oidc.rowCount !== 0,
          oidc_configured: Boolean(config.oidc),
        };
      } finally {
        client.release();
      }
    },
  );

  app.post(
    '/auth/mfa/enroll',
    { bodyLimit: 1024, config: { accessPolicy: 'identity' } },
    async (request) => {
      const identity = requireHumanSession(request);
      requireEmptyBody(request.body);

      const client = await pool.connect();
      try {
        const existing = await client.query<{ verified_at: Date | null }>(
          `SELECT verified_at
           FROM mfa_totp_factors
           WHERE workspace_id = $1 AND principal_id = $2
           FOR UPDATE`,
          [identity.workspaceId, identity.principalId],
        );
        if (existing.rows[0]?.verified_at != null) {
          throw new AuthHttpError(
            409,
            'invalid_transition',
            'MFA is already enabled.',
          );
        }

        const secret = generateTotpSecret();
        const secretEncrypted = encryptTotpSecret(secret, mfaKey);
        await client.query(
          `INSERT INTO mfa_totp_factors (workspace_id, principal_id, secret_ciphertext, verified_at, last_used_step)
           VALUES ($1, $2, $3, NULL, NULL)
           ON CONFLICT (principal_id)
           DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext,
                         verified_at = NULL,
                         last_used_step = NULL`,
          [identity.workspaceId, identity.principalId, secretEncrypted],
        );

        return {
          secret,
          otpauth_uri: buildOtpauthUri({
            issuer: 'ArkeBraid',
            account: identity.displayName ?? identity.principalId,
            secret,
          }),
        };
      } finally {
        client.release();
      }
    },
  );

  app.post(
    '/auth/mfa/confirm',
    { bodyLimit: 1024, config: { accessPolicy: 'identity' } },
    async (request) => {
      const identity = requireHumanSession(request);
      const { code } = mfaCodeRequestSchema.parse(request.body);

      const result = await sessionStore.withTransaction(async (client) => {
        const factor = await client.query<{
          secret_ciphertext: string;
          verified_at: Date | null;
        }>(
          `SELECT secret_ciphertext, verified_at
           FROM mfa_totp_factors
           WHERE workspace_id = $1 AND principal_id = $2
           FOR UPDATE`,
          [identity.workspaceId, identity.principalId],
        );
        const row = factor.rows[0];
        if (!row || row.verified_at !== null) {
          throw new AuthHttpError(
            409,
            'invalid_transition',
            'MFA enrollment is not pending.',
          );
        }

        const secret = decryptTotpSecret(row.secret_ciphertext, mfaKey);
        const step = verifyTotpCode(secret, code);
        if (step === null) {
          throw new AuthHttpError(
            400,
            'validation_failed',
            'The MFA code is invalid.',
          );
        }

        await client.query(
          `UPDATE mfa_totp_factors
           SET verified_at = clock_timestamp(), last_used_step = $3
           WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId, step],
        );

        await client.query(
          `DELETE FROM mfa_recovery_codes WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId],
        );
        const recoveryCodes = generateRecoveryCodes();
        for (const recoveryCode of recoveryCodes) {
          await client.query(
            `INSERT INTO mfa_recovery_codes (workspace_id, principal_id, code_hash)
             VALUES ($1, $2, $3)`,
            [
              identity.workspaceId,
              identity.principalId,
              hashRecoveryCode(recoveryCode),
            ],
          );
        }

        await audit(
          client,
          identity.workspaceId,
          identity.principalId,
          'mfa_enabled',
        );
        return { recoveryCodes };
      });

      return { enabled: true as const, recovery_codes: result.recoveryCodes };
    },
  );

  app.post(
    '/auth/mfa/disable',
    { bodyLimit: 1024, config: { accessPolicy: 'identity' } },
    async (request) => {
      const identity = requireHumanSession(request);
      const { code } = mfaCodeRequestSchema.parse(request.body);

      await sessionStore.withTransaction(async (client) => {
        const check = await verifyCodeForPrincipal(
          client,
          identity.workspaceId,
          identity.principalId,
          code,
        );
        if (!check.verified) {
          throw new AuthHttpError(
            400,
            'validation_failed',
            'The MFA code is invalid.',
          );
        }

        await client.query(
          `DELETE FROM mfa_totp_factors WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId],
        );
        await client.query(
          `DELETE FROM mfa_recovery_codes WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId],
        );
        await audit(
          client,
          identity.workspaceId,
          identity.principalId,
          'mfa_disabled',
        );
      });

      return { enabled: false as const };
    },
  );

  app.post(
    '/auth/mfa/verify',
    {
      bodyLimit: 1024,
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
      if (request.headers.authorization) {
        throw new AuthHttpError(
          403,
          'forbidden',
          'Authorization headers are not accepted here.',
        );
      }
      const { code } = mfaCodeRequestSchema.parse(request.body);

      const pending = request.session.mfaPending;
      if (!pending || pending.expiresAt <= Date.now()) {
        throw new AuthHttpError(
          401,
          'unauthorized',
          'No pending MFA challenge was found.',
        );
      }

      const verified = await sessionStore.withTransaction(async (client) => {
        const identity = await getHumanIdentity(
          client,
          {
            principalId: pending.principalId,
            workspaceId: pending.workspaceId,
            credentialVersion: pending.credentialVersion,
          },
          { lock: true },
        );
        if (!identity) {
          throw new AuthHttpError(
            401,
            'unauthorized',
            'The pending identity is no longer available.',
          );
        }

        const check = await verifyCodeForPrincipal(
          client,
          pending.workspaceId,
          pending.principalId,
          code,
        );
        if (!check.verified) {
          throw new AuthHttpError(
            401,
            'unauthorized',
            'The MFA code is invalid.',
          );
        }

        await request.session.regenerate();
        request.session.principalId = identity.principalId;
        request.session.workspaceId = identity.workspaceId;
        request.session.credentialVersion = identity.credentialVersion;
        delete request.session.mfaPending;
        const csrfToken = await reply.generateCsrf();
        await request.session.save();

        await audit(
          client,
          identity.workspaceId,
          identity.principalId,
          'mfa_login_succeeded',
        );
        return { identity, csrfToken };
      });

      return {
        principal: {
          id: verified.identity.principalId,
          workspace_id: verified.identity.workspaceId,
          kind: verified.identity.kind,
          display_name: verified.identity.displayName ?? null,
        },
        workspace_role: verified.identity.workspaceRole ?? null,
        csrf_token: verified.csrfToken,
      };
    },
  );

  app.get(
    '/auth/oidc/config',
    { config: { accessPolicy: 'public' } },
    async () => {
      return { enabled: Boolean(config.oidc) };
    },
  );

  app.post(
    '/auth/oidc/start',
    {
      bodyLimit: 1024,
      config: {
        accessPolicy: 'public',
        rateLimit: {
          max: AUTH_LIMITS.loginIpMax,
          timeWindow: AUTH_LIMITS.loginWindowMs,
        },
      },
      onRequest: app.csrfProtection,
    },
    async (request) => {
      if (!config.oidc) {
        throw new AuthHttpError(
          503,
          'service_unavailable',
          'OIDC is not configured.',
        );
      }
      requireEmptyBody(request.body);

      const state = randomBytes(24).toString('base64url');
      const nonce = randomBytes(24).toString('base64url');
      const pkce = await createPkcePair();

      let authorizationUrl: URL;
      try {
        const provider = await discoverOidcProvider(config.oidc.issuer);
        authorizationUrl = new URL(provider.authorization_endpoint);
        authorizationUrl.searchParams.set('client_id', config.oidc.clientId);
        authorizationUrl.searchParams.set(
          'redirect_uri',
          config.oidc.redirectUri,
        );
        authorizationUrl.searchParams.set('response_type', 'code');
        authorizationUrl.searchParams.set('scope', 'openid');
        authorizationUrl.searchParams.set('state', state);
        authorizationUrl.searchParams.set('nonce', nonce);
        authorizationUrl.searchParams.set('code_challenge', pkce.codeChallenge);
        authorizationUrl.searchParams.set('code_challenge_method', 'S256');
      } catch (error) {
        request.log.error({ err: error }, 'oidc provider discovery failed');
        throw new AuthHttpError(
          503,
          'service_unavailable',
          'The OIDC provider is unavailable.',
        );
      }

      request.session.oidcPending = {
        state,
        nonce,
        codeVerifier: pkce.codeVerifier,
        expiresAt: Date.now() + 10 * 60_000,
      };
      await request.session.save();

      return { authorization_url: authorizationUrl.toString() };
    },
  );

  app.post(
    '/auth/oidc/callback',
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
      if (!config.oidc) {
        throw new AuthHttpError(
          503,
          'service_unavailable',
          'OIDC is not configured.',
        );
      }
      if (request.headers.authorization) {
        throw new AuthHttpError(
          403,
          'forbidden',
          'Authorization headers are not accepted here.',
        );
      }
      const parsed = oidcCallbackRequestSchema.parse(request.body);
      const { state } = parsed;

      const pending = request.session.oidcPending;
      const expectedState = Buffer.from(pending?.state ?? '');
      const actualState = Buffer.from(state);
      if (
        !pending ||
        pending.expiresAt <= Date.now() ||
        expectedState.length !== actualState.length ||
        !timingSafeEqual(expectedState, actualState)
      ) {
        delete request.session.oidcPending;
        throw new AuthHttpError(
          401,
          'unauthorized',
          'The OIDC callback state is invalid.',
        );
      }

      let issuer: string;
      let subject: string;
      try {
        const provider = await discoverOidcProvider(config.oidc.issuer);
        const exchanged = await exchangeOidcCode({
          tokenEndpoint: provider.token_endpoint,
          jwksUri: provider.jwks_uri,
          clientId: config.oidc.clientId,
          ...(config.oidc.clientSecret
            ? { clientSecret: config.oidc.clientSecret }
            : {}),
          redirectUri: config.oidc.redirectUri,
          code: parsed.code,
          codeVerifier: pending.codeVerifier,
          expectedIssuer: config.oidc.issuer,
          expectedNonce: pending.nonce,
        });
        issuer = exchanged.issuer;
        subject = exchanged.subject;
      } catch (error) {
        request.log.error({ err: error }, 'oidc code exchange failed');
        throw new AuthHttpError(
          401,
          'unauthorized',
          'The OIDC code could not be exchanged.',
        );
      }

      const client = await pool.connect();
      try {
        const linked = await client.query<{
          workspace_id: string;
          principal_id: string;
          version: number;
        }>(
          `SELECT i.workspace_id, i.principal_id, a.version
           FROM public.oidc_identities i
           JOIN public.principals p
             ON p.workspace_id = i.workspace_id AND p.id = i.principal_id
           JOIN public.auth_accounts a
             ON a.workspace_id = i.workspace_id AND a.principal_id = i.principal_id
                AND a.kind = 'password' AND a.revoked_at IS NULL
           WHERE i.issuer = $1 AND i.subject = $2 AND p.kind = 'human' AND p.status = 'active'
           LIMIT 1`,
          [issuer, subject],
        );
        const link = linked.rows[0];
        if (!link) {
          throw new AuthHttpError(
            401,
            'unauthorized',
            'No linked identity was found.',
          );
        }

        const mfa = await client.query(
          `SELECT 1
           FROM mfa_totp_factors
           WHERE workspace_id = $1 AND principal_id = $2 AND verified_at IS NOT NULL
           LIMIT 1`,
          [link.workspace_id, link.principal_id],
        );
        const mfaActive = mfa.rowCount !== 0;

        if (mfaActive) {
          return await sessionStore.withTransaction(async (transaction) => {
            const identity = await getHumanIdentity(
              transaction,
              {
                principalId: link.principal_id,
                workspaceId: link.workspace_id,
                credentialVersion: Number(link.version),
              },
              { lock: true },
            );
            if (!identity) {
              throw new AuthHttpError(
                401,
                'unauthorized',
                'The linked identity is no longer available.',
              );
            }

            await request.session.regenerate();
            request.session.mfaPending = {
              principalId: link.principal_id,
              workspaceId: link.workspace_id,
              credentialVersion: identity.credentialVersion,
              expiresAt: Date.now() + 10 * 60_000,
            };
            delete request.session.oidcPending;
            const csrfToken = await reply.generateCsrf();
            await request.session.save();
            return { mfa_required: true as const, csrf_token: csrfToken };
          });
        }

        return await sessionStore.withTransaction(async (transaction) => {
          const identity = await getHumanIdentity(
            transaction,
            {
              principalId: link.principal_id,
              workspaceId: link.workspace_id,
              credentialVersion: Number(link.version),
            },
            { lock: true },
          );
          if (!identity) {
            throw new AuthHttpError(
              401,
              'unauthorized',
              'The linked identity is no longer available.',
            );
          }

          await request.session.regenerate();
          request.session.principalId = identity.principalId;
          request.session.workspaceId = identity.workspaceId;
          request.session.credentialVersion = identity.credentialVersion;
          delete request.session.oidcPending;
          const csrfToken = await reply.generateCsrf();
          await request.session.save();

          await audit(
            transaction,
            identity.workspaceId,
            identity.principalId,
            'oidc_login_succeeded',
          );
          return {
            principal: {
              id: identity.principalId,
              workspace_id: identity.workspaceId,
              kind: identity.kind,
              display_name: identity.displayName ?? null,
            },
            workspace_role: identity.workspaceRole ?? null,
            csrf_token: csrfToken,
          };
        });
      } finally {
        client.release();
      }
    },
  );

  app.post(
    '/auth/oidc/unlink',
    { bodyLimit: 1024, config: { accessPolicy: 'identity' } },
    async (request) => {
      const identity = requireHumanSession(request);
      requireEmptyBody(request.body);

      const client = await pool.connect();
      try {
        await client.query(
          `DELETE FROM oidc_identities WHERE workspace_id = $1 AND principal_id = $2`,
          [identity.workspaceId, identity.principalId],
        );
        await audit(
          client,
          identity.workspaceId,
          identity.principalId,
          'oidc_unlinked',
        );
      } finally {
        client.release();
      }

      return { oidc_linked: false as const };
    },
  );
};
