import {
  createHash,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
  type webcrypto,
} from 'node:crypto';
import { ConfigError } from '../config.js';

export interface OidcConfig {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
  readonly redirectUri: string;
}

export interface OidcProviderMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
}

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

export interface VerifyIdTokenInput {
  readonly idToken: string;
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly expectedNonce: string;
  readonly jwks: { keys: Record<string, unknown>[] };
  readonly nowSec?: number | undefined;
}

export interface VerifiedIdToken {
  readonly sub: string;
  readonly iss: string;
}

export interface ExchangeOidcCodeInput {
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
  readonly redirectUri: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly expectedIssuer: string;
  readonly expectedNonce: string;
  readonly fetchImpl?: typeof fetch;
  readonly nowSec?: number | undefined;
}

const DISCOVERY_TIMEOUT_MS = 5_000;
const TOKEN_TIMEOUT_MS = 8_000;
const ALLOWED_SIGNATURE_DRIFT_SEC = 60;

function parseHttpUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`${label} must be a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError(`${label} must be an HTTP(S) URL`);
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new ConfigError(`${label} must not contain credentials`);
  }
  return parsed;
}

/**
 * Read the optional OIDC sign-in configuration. OIDC is opt-in: when neither
 * the issuer nor the client id is configured the feature stays disabled, while
 * a partially configured pair is rejected instead of silently degrading.
 */
export function parseOidcConfig(
  env: NodeJS.ProcessEnv,
  origin: string,
  production: boolean,
): OidcConfig | null {
  const issuerRaw = env.OIDC_ISSUER_URL?.trim() || undefined;
  const clientId = env.OIDC_CLIENT_ID?.trim() || undefined;
  if (issuerRaw === undefined && clientId === undefined) {
    return null;
  }
  if (issuerRaw === undefined || clientId === undefined) {
    throw new ConfigError(
      'OIDC_ISSUER_URL and OIDC_CLIENT_ID must be configured together',
    );
  }

  const issuerUrl = parseHttpUrl(issuerRaw, 'OIDC_ISSUER_URL');
  if (production && issuerUrl.protocol !== 'https:') {
    throw new ConfigError('HTTPS OIDC_ISSUER_URL is required in production');
  }
  if (issuerUrl.search || issuerUrl.hash) {
    throw new ConfigError(
      'OIDC_ISSUER_URL must not contain a query or fragment',
    );
  }

  const redirectRaw = env.OIDC_REDIRECT_URI?.trim();
  let redirectUri = `${origin}/`;
  if (redirectRaw !== undefined) {
    const redirectUrl = parseHttpUrl(redirectRaw, 'OIDC_REDIRECT_URI');
    if (production && redirectUrl.protocol !== 'https:') {
      throw new ConfigError(
        'HTTPS OIDC_REDIRECT_URI is required in production',
      );
    }
    redirectUri = redirectRaw;
  }

  return {
    issuer: issuerRaw,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET?.trim() || undefined,
    redirectUri,
  };
}

/** RFC 7636 PKCE pair using the S256 challenge method. */
export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

/** Fetch and validate the OpenID Connect discovery document. */
export async function discoverOidcProvider(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OidcProviderMetadata> {
  const url = `${issuer.replace(/\/+$/u, '')}/.well-known/openid-configuration`;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error('OIDC discovery failed');
  }
  const document = (await response.json()) as Record<string, unknown>;
  const metadata: OidcProviderMetadata = {
    issuer:
      typeof document.issuer === 'string' && document.issuer.trim().length > 0
        ? document.issuer
        : issuer,
    authorization_endpoint:
      (document.authorization_endpoint as string | undefined) ?? '',
    token_endpoint: (document.token_endpoint as string | undefined) ?? '',
    jwks_uri: (document.jwks_uri as string | undefined) ?? '',
  };
  for (const value of Object.values(metadata)) {
    if (value.trim().length === 0) {
      throw new Error('OIDC discovery document is incomplete');
    }
  }
  return metadata;
}

function decodeBase64Url(segment: string): Buffer {
  return Buffer.from(segment, 'base64url');
}

function decodeJwtPart(segment: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(
      decodeBase64Url(segment).toString('utf8'),
    );
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('invalid JWT segment');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('invalid ID token');
  }
}

function selectJwk(
  keys: Record<string, unknown>[],
  kid: string | undefined,
  algorithm: string,
): Record<string, unknown> {
  let jwk: Record<string, unknown> | undefined;
  if (kid !== undefined) {
    jwk = keys.find((key) => key.kid === kid);
    if (jwk === undefined) {
      throw new Error('no matching JWK for ID token');
    }
  } else if (keys.length === 1) {
    jwk = keys[0];
  } else {
    throw new Error('ID token key id is required');
  }
  if (!jwk) throw new Error('ID token signing key is missing');
  const expectedKty = algorithm === 'ES256' ? 'EC' : 'RSA';
  if (jwk.kty !== expectedKty) {
    throw new Error('ID token key type does not match the algorithm');
  }
  return jwk;
}

/**
 * Verify a signed JWT ID token against the provider JWKS and the expected
 * issuer, audience and nonce. Only RS256 and ES256 are accepted.
 */
export function verifyIdToken(input: VerifyIdTokenInput): VerifiedIdToken {
  const parts = input.idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('invalid ID token');
  }
  const headerSegment = parts[0]!;
  const payloadSegment = parts[1]!;
  const signatureSegment = parts[2]!;
  const header = decodeJwtPart(headerSegment);
  const payload = decodeJwtPart(payloadSegment);

  const algorithm = header.alg;
  if (algorithm !== 'RS256' && algorithm !== 'ES256') {
    throw new Error('unsupported ID token algorithm');
  }
  const kid = header.kid;
  if (kid !== undefined && typeof kid !== 'string') {
    throw new Error('invalid ID token key id');
  }

  const keys = Array.isArray(input.jwks?.keys) ? input.jwks.keys : [];
  const jwk = selectJwk(keys, kid, algorithm);

  let publicKey: ReturnType<typeof createPublicKey>;
  try {
    publicKey = createPublicKey({
      key: jwk as webcrypto.JsonWebKey,
      format: 'jwk',
    });
  } catch {
    throw new Error('invalid ID token signing key');
  }

  const signedContent = Buffer.from(
    `${headerSegment}.${payloadSegment}`,
    'utf8',
  );
  const signature = decodeBase64Url(signatureSegment);
  const valid =
    algorithm === 'ES256'
      ? cryptoVerify(
          'sha256',
          signedContent,
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          signature,
        )
      : cryptoVerify('RSA-SHA256', signedContent, publicKey, signature);
  if (!valid) {
    throw new Error('invalid ID token signature');
  }

  const iss = payload.iss;
  if (typeof iss !== 'string' || iss !== input.expectedIssuer) {
    throw new Error('invalid ID token issuer');
  }
  const audience = payload.aud;
  const audiences =
    typeof audience === 'string'
      ? [audience]
      : Array.isArray(audience)
        ? audience.filter((value): value is string => typeof value === 'string')
        : [];
  if (!audiences.includes(input.expectedAudience)) {
    throw new Error('invalid ID token audience');
  }
  if (payload.nonce !== input.expectedNonce) {
    throw new Error('invalid ID token nonce');
  }
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt = payload.exp;
  if (
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= nowSec - ALLOWED_SIGNATURE_DRIFT_SEC
  ) {
    throw new Error('ID token is expired');
  }
  const sub = payload.sub;
  if (typeof sub !== 'string' || sub.trim().length === 0) {
    throw new Error('ID token subject is missing');
  }
  return { sub, iss };
}

/** Exchange an authorization code and verify the returned ID token. */
export async function exchangeOidcCode(
  input: ExchangeOidcCodeInput,
): Promise<{ issuer: string; subject: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
  });
  if (input.clientSecret !== undefined) {
    body.set('client_secret', input.clientSecret);
  }

  const tokenResponse = await fetchImpl(input.tokenEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!tokenResponse.ok) {
    throw new Error('OIDC token exchange failed');
  }
  const token = (await tokenResponse.json()) as Record<string, unknown>;
  const idToken = token.id_token;
  if (typeof idToken !== 'string') {
    throw new Error('OIDC token response is missing id_token');
  }

  const jwksResponse = await fetchImpl(input.jwksUri, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  if (!jwksResponse.ok) {
    throw new Error('OIDC JWKS fetch failed');
  }
  const jwks = (await jwksResponse.json()) as {
    keys: Record<string, unknown>[];
  };

  const verified = verifyIdToken({
    idToken,
    expectedIssuer: input.expectedIssuer,
    expectedAudience: input.clientId,
    expectedNonce: input.expectedNonce,
    jwks,
    nowSec: input.nowSec,
  });
  return { issuer: verified.iss, subject: verified.sub };
}
