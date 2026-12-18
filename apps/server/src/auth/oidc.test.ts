import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../config.js';
import {
  createPkcePair,
  discoverOidcProvider,
  exchangeOidcCode,
  parseOidcConfig,
  verifyIdToken,
} from './oidc.js';

const ISSUER = 'https://idp.example';
const CLIENT_ID = 'arkebraid-client';
const NONCE = 'nonce-value';

interface TestKeys {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
  readonly jwk: Record<string, unknown>;
}

let rsa: TestKeys;
let ec: TestKeys;

beforeAll(() => {
  const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = rsaPair.publicKey.export({ format: 'jwk' });
  rsa = {
    publicKey: rsaPair.publicKey,
    privateKey: rsaPair.privateKey,
    jwk: {
      kty: rsaJwk.kty,
      n: rsaJwk.n,
      e: rsaJwk.e,
    },
  };

  const ecPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ecJwk = ecPair.publicKey.export({ format: 'jwk' });
  ec = {
    publicKey: ecPair.publicKey,
    privateKey: ecPair.privateKey,
    jwk: {
      kty: ecJwk.kty,
      crv: ecJwk.crv,
      x: ecJwk.x,
      y: ecJwk.y,
    },
  };
});

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signIdToken(
  keys: TestKeys,
  algorithm: 'RS256' | 'ES256',
  claims: Record<string, unknown>,
  kid?: string,
): string {
  const header: Record<string, unknown> = { alg: algorithm, typ: 'JWT' };
  if (kid !== undefined) header.kid = kid;
  const signingInput = `${encodeSegment(header)}.${encodeSegment(claims)}`;
  const signature =
    algorithm === 'ES256'
      ? createSign('sha256')
          .update(signingInput)
          .sign({ key: keys.privateKey, dsaEncoding: 'ieee-p1363' })
      : createSign('RSA-SHA256').update(signingInput).sign(keys.privateKey);
  return `${signingInput}.${signature.toString('base64url')}`;
}

const nowSec = 1_700_000_000;

function validClaims(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    nonce: NONCE,
    sub: 'subject-1',
    exp: nowSec + 300,
    iat: nowSec,
    ...overrides,
  };
}

describe('parseOidcConfig', () => {
  it('stays disabled when neither issuer nor client id is configured', () => {
    expect(parseOidcConfig({}, 'https://app.example', true)).toBeNull();
    expect(
      parseOidcConfig(
        { OIDC_ISSUER_URL: '   ', OIDC_CLIENT_ID: '  ' },
        'https://app.example',
        true,
      ),
    ).toBeNull();
  });

  it('rejects a partially configured pair', () => {
    expect(() =>
      parseOidcConfig({ OIDC_ISSUER_URL: ISSUER }, 'https://app.example', true),
    ).toThrow(ConfigError);
    expect(() =>
      parseOidcConfig(
        { OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).toThrow(/configured together/);
  });

  it('accepts a complete configuration and defaults the redirect URI', () => {
    expect(
      parseOidcConfig(
        { OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).toEqual({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecret: undefined,
      redirectUri: 'https://app.example/',
    });
    expect(
      parseOidcConfig(
        {
          OIDC_ISSUER_URL: ISSUER,
          OIDC_CLIENT_ID: CLIENT_ID,
          OIDC_CLIENT_SECRET: 'secret',
          OIDC_REDIRECT_URI: 'https://app.example/oidc/callback',
        },
        'https://app.example',
        true,
      ),
    ).toEqual({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecret: 'secret',
      redirectUri: 'https://app.example/oidc/callback',
    });
  });

  it('rejects insecure or malformed issuers and redirect URIs', () => {
    expect(() =>
      parseOidcConfig(
        { OIDC_ISSUER_URL: 'http://idp.example', OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).toThrow(/HTTPS OIDC_ISSUER_URL/);
    expect(() =>
      parseOidcConfig(
        { OIDC_ISSUER_URL: `${ISSUER}?a=1`, OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).toThrow(/query or fragment/);
    expect(() =>
      parseOidcConfig(
        { OIDC_ISSUER_URL: `${ISSUER}#fragment`, OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).toThrow(/query or fragment/);
    expect(() =>
      parseOidcConfig(
        { OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: CLIENT_ID },
        'https://app.example',
        true,
      ),
    ).not.toThrow();
    expect(() =>
      parseOidcConfig(
        {
          OIDC_ISSUER_URL: ISSUER,
          OIDC_CLIENT_ID: CLIENT_ID,
          OIDC_REDIRECT_URI: 'http://app.example/cb',
        },
        'https://app.example',
        true,
      ),
    ).toThrow(/HTTPS OIDC_REDIRECT_URI/);
  });

  it('allows plain HTTP only outside production', () => {
    expect(
      parseOidcConfig(
        { OIDC_ISSUER_URL: 'http://localhost:9000', OIDC_CLIENT_ID: CLIENT_ID },
        'http://127.0.0.1:3000',
        false,
      ),
    ).toMatchObject({ issuer: 'http://localhost:9000' });
  });
});

describe('PKCE', () => {
  it('creates an S256 challenge that matches the verifier', () => {
    const pair = createPkcePair();
    expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pair.codeChallenge).toBe(
      createHash('sha256').update(pair.codeVerifier).digest('base64url'),
    );
    expect(pair.codeVerifier).not.toBe(pair.codeChallenge);
  });
});

describe('verifyIdToken', () => {
  it('verifies a valid RS256 token and returns the subject and issuer', () => {
    const idToken = signIdToken(rsa, 'RS256', validClaims(), 'key-1');
    expect(
      verifyIdToken({
        idToken,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [{ ...rsa.jwk, kid: 'key-1' }] },
        nowSec,
      }),
    ).toEqual({ sub: 'subject-1', iss: ISSUER });
  });

  it('verifies a valid ES256 token with the ieee-p1363 signature encoding', () => {
    const idToken = signIdToken(ec, 'ES256', validClaims());
    expect(
      verifyIdToken({
        idToken,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [ec.jwk] },
        nowSec,
      }),
    ).toEqual({ sub: 'subject-1', iss: ISSUER });
  });

  it('rejects a wrong nonce, audience, expiry and signature', () => {
    const wrongNonce = signIdToken(
      rsa,
      'RS256',
      validClaims({ nonce: 'other' }),
    );
    expect(() =>
      verifyIdToken({
        idToken: wrongNonce,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toThrow(/nonce/);

    const wrongAudience = signIdToken(
      rsa,
      'RS256',
      validClaims({ aud: 'other-client' }),
    );
    expect(() =>
      verifyIdToken({
        idToken: wrongAudience,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toThrow(/audience/);

    const expired = signIdToken(
      rsa,
      'RS256',
      validClaims({ exp: nowSec - 120 }),
    );
    expect(() =>
      verifyIdToken({
        idToken: expired,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toThrow(/expired/);

    const valid = signIdToken(rsa, 'RS256', validClaims());
    const tampered = `${valid.slice(0, -2)}${valid.endsWith('A') ? 'B' : 'A'}`;
    expect(() =>
      verifyIdToken({
        idToken: tampered,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toThrow(/signature/);
  });

  it('rejects unsupported algorithms, unknown keys and array audiences', () => {
    const hmac = signIdToken(rsa, 'RS256', validClaims(), 'key-1');
    const [, payload, signature] = hmac.split('.');
    const forged = `${encodeSegment({ alg: 'HS256', kid: 'key-1' })}.${payload}.${signature}`;
    expect(() =>
      verifyIdToken({
        idToken: forged,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toThrow(/algorithm/);

    expect(() =>
      verifyIdToken({
        idToken: hmac,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [{ ...rsa.jwk, kid: 'other' }] },
        nowSec,
      }),
    ).toThrow(/no matching JWK/);

    const arrayAudience = signIdToken(
      rsa,
      'RS256',
      validClaims({ aud: ['other', CLIENT_ID] }),
    );
    expect(
      verifyIdToken({
        idToken: arrayAudience,
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        expectedNonce: NONCE,
        jwks: { keys: [rsa.jwk] },
        nowSec,
      }),
    ).toEqual({ sub: 'subject-1', iss: ISSUER });
  });
});

describe('OIDC provider discovery and code exchange', () => {
  it('fetches the discovery document and returns its endpoints', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      }),
    }) as unknown as typeof fetch;

    await expect(discoverOidcProvider(ISSUER, fetchImpl)).resolves.toEqual({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      `${ISSUER}/.well-known/openid-configuration`,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('exchanges a code, verifies the ID token and returns the subject', async () => {
    const idToken = signIdToken(rsa, 'RS256', validClaims());
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      if (url === `${ISSUER}/token`) {
        return {
          ok: true,
          json: async () => ({ id_token: idToken, token_type: 'Bearer' }),
        };
      }
      if (url === `${ISSUER}/jwks`) {
        return { ok: true, json: async () => ({ keys: [rsa.jwk] }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    await expect(
      exchangeOidcCode({
        tokenEndpoint: `${ISSUER}/token`,
        jwksUri: `${ISSUER}/jwks`,
        clientId: CLIENT_ID,
        redirectUri: 'https://app.example/',
        code: 'auth-code',
        codeVerifier: 'verifier',
        expectedIssuer: ISSUER,
        expectedNonce: NONCE,
        fetchImpl,
        nowSec,
      }),
    ).resolves.toEqual({ issuer: ISSUER, subject: 'subject-1' });
  });
});
