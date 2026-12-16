import { isIP } from 'node:net';
import { parseWebhookSecretKey } from '@arkebraid/domain';
import { ConfigError, parseNodeEnv, type NodeEnv } from '../config.js';
import { parseOidcConfig, type OidcConfig } from './oidc.js';

export interface AuthConfig {
  /** Validated by loadAuthConfig; omitted only by callers that build a fixture by hand. */
  readonly nodeEnv?: NodeEnv;
  readonly sessionSecret: string;
  readonly cookieSecure: boolean;
  readonly origin: string;
  readonly trustedProxies: readonly string[];
  readonly webhookSecretKey?: Buffer | null;
  readonly mfaSecretKey?: Buffer | null;
  readonly oidc?: OidcConfig | null;
  /** Optional GitHub token for read-only external link synchronization. */
  readonly githubReadonlyToken?: string | undefined;
}

export function loadAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig {
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32)
    throw new ConfigError('SESSION_SECRET must contain at least 32 characters');
  const production = nodeEnv === 'production';
  if (production && sessionSecret.startsWith('development-only-'))
    throw new ConfigError(
      'A generated SESSION_SECRET is required in production',
    );
  const secureValue = env.SESSION_COOKIE_SECURE ?? 'true';
  if (secureValue !== 'true' && secureValue !== 'false')
    throw new ConfigError('SESSION_COOKIE_SECURE must be true or false');
  const cookieSecure = secureValue === 'true';
  if (production && !cookieSecure)
    throw new ConfigError('Secure session cookies are required in production');

  let parsed: URL;
  try {
    parsed = new URL(env.APP_ORIGIN ?? '');
  } catch {
    throw new ConfigError('APP_ORIGIN must be an explicit HTTP(S) origin');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new ConfigError('APP_ORIGIN must contain only an HTTP(S) origin');
  }
  if (production && parsed.protocol !== 'https:')
    throw new ConfigError('HTTPS APP_ORIGIN is required in production');
  const trustedProxies = (env.TRUSTED_PROXIES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  for (const proxy of trustedProxies) {
    const [address, prefix, extra] = proxy.split('/');
    const family = isIP(address ?? '');
    if (
      !family ||
      extra !== undefined ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) ||
          Number(prefix) < 1 ||
          Number(prefix) > (family === 4 ? 32 : 128)))
    ) {
      throw new ConfigError(
        'TRUSTED_PROXIES must list explicit IP addresses or restricted CIDRs',
      );
    }
  }
  let webhookSecretKey: Buffer | null;
  try {
    webhookSecretKey = parseWebhookSecretKey(env.WEBHOOK_SECRET_KEY);
  } catch {
    throw new ConfigError(
      'WEBHOOK_SECRET_KEY must be at least 32 bytes or 64 hex characters',
    );
  }
  let mfaSecretKey: Buffer | null;
  try {
    mfaSecretKey = parseWebhookSecretKey(env.MFA_SECRET_KEY);
  } catch {
    throw new ConfigError(
      'MFA_SECRET_KEY must be at least 32 bytes or 64 hex characters',
    );
  }
  const oidc = parseOidcConfig(env, parsed.origin, production);
  const githubReadonlyToken = env.GITHUB_READONLY_TOKEN?.trim() || undefined;
  return {
    nodeEnv,
    sessionSecret,
    cookieSecure,
    origin: parsed.origin,
    trustedProxies,
    webhookSecretKey,
    mfaSecretKey,
    oidc,
    githubReadonlyToken,
  };
}

export const sessionCookieName = (config: AuthConfig): string =>
  config.cookieSecure ? '__Host-arkebraid-session' : 'arkebraid-session';
