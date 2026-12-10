import { normalizeAppOrigin } from './email-templates.js';

/**
 * Explicit, protected SMTP configuration.
 *
 * No transport is registered unless the complete configuration is present and
 * valid. Partial configuration fails startup instead of silently idling or
 * falling back to an insecure default. Secrets are never logged.
 */

export const SMTP_CONFIGURED_ENV_VARS = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM_ADDRESS',
  'SMTP_FROM_NAME',
  'SMTP_SECURE',
  'SMTP_REQUIRE_TLS',
  'SMTP_REJECT_UNAUTHORIZED',
  'SMTP_CONNECTION_TIMEOUT_MS',
  'SMTP_GREETING_TIMEOUT_MS',
  'SMTP_SOCKET_TIMEOUT_MS',
  'SMTP_DEBUG',
  'SMTP_LOGGER',
] as const;

const TIMEOUT_MIN_MS = 1_000;
const TIMEOUT_MAX_MS = 300_000;

export const NODE_ENV_VALUES = ['development', 'test', 'production'] as const;

export type NodeEnv = (typeof NODE_ENV_VALUES)[number];

/**
 * Validates the runtime environment name. Unset or empty keeps the historical
 * non-production default; any other unsupported value is a typo and fails
 * startup instead of silently selecting a relaxed policy.
 */
export function parseNodeEnv(env: Record<string, string | undefined>): NodeEnv {
  const raw = env.NODE_ENV;
  if (raw === undefined) return 'development';
  const value = raw.trim();
  if (value === '') return 'development';
  if ((NODE_ENV_VALUES as readonly string[]).includes(value)) {
    return value as NodeEnv;
  }
  throw new EmailConfigError(
    'invalid_node_env',
    `NODE_ENV must be one of: ${NODE_ENV_VALUES.join(', ')}`,
  );
}

// Mirrors the destination shape enforced by the domain binding attestation.
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/u;

export function isVerifiedEmailAddress(value: string): boolean {
  return (
    Buffer.byteLength(value, 'utf8') <= 254 &&
    !/[\s\p{Cc}]/u.test(value) &&
    EMAIL_PATTERN.test(value)
  );
}

export interface SmtpTransportConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly requireTls: boolean;
  readonly rejectUnauthorized: boolean;
  readonly user: string;
  readonly password: string;
  readonly fromName: string;
  readonly fromAddress: string;
  readonly appOrigin: string;
  readonly nodeEnv: NodeEnv;
  readonly connectionTimeoutMs: number;
  readonly greetingTimeoutMs: number;
  readonly socketTimeoutMs: number;
  readonly debug: boolean;
  readonly logger: boolean;
}

export class EmailConfigError extends Error {
  constructor(
    readonly code:
      | 'partial_smtp_configuration'
      | 'invalid_smtp_host'
      | 'invalid_smtp_port'
      | 'missing_smtp_credentials'
      | 'invalid_smtp_from'
      | 'invalid_smtp_boolean'
      | 'invalid_smtp_timeout'
      | 'incompatible_tls_modes'
      | 'invalid_app_origin'
      | 'invalid_node_env',
    message: string,
  ) {
    super(message);
    this.name = 'EmailConfigError';
  }
}

function text(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? '').trim();
}

function booleanValue(name: string, raw: string, fallback: boolean): boolean {
  if (raw === '') return fallback;
  const normalized = raw.toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new EmailConfigError(
    'invalid_smtp_boolean',
    `${name} must be true or false`,
  );
}

function timeoutValue(name: string, raw: string, fallback: number): number {
  if (raw === '') return fallback;
  if (!/^[1-9][0-9]{0,6}$/u.test(raw))
    throw new EmailConfigError(
      'invalid_smtp_timeout',
      `${name} must be a whole number of milliseconds`,
    );
  const value = Number(raw);
  if (value < TIMEOUT_MIN_MS || value > TIMEOUT_MAX_MS)
    throw new EmailConfigError(
      'invalid_smtp_timeout',
      `${name} must be between ${TIMEOUT_MIN_MS} and ${TIMEOUT_MAX_MS}`,
    );
  return value;
}

/**
 * Returns undefined only when no SMTP variable is set at all. Any present but
 * incomplete/invalid configuration throws, so an operator cannot believe a
 * transport is active while the worker remains idle.
 */
export function loadSmtpConfig(
  env: Record<string, string | undefined>,
): SmtpTransportConfig | undefined {
  const nodeEnv = parseNodeEnv(env);
  const present = SMTP_CONFIGURED_ENV_VARS.some(
    (name) => text(env, name) !== '',
  );
  if (!present) return undefined;

  const host = text(env, 'SMTP_HOST');
  if (host === '')
    throw new EmailConfigError(
      'partial_smtp_configuration',
      'SMTP_HOST is required for a configured SMTP transport',
    );
  if (/[\s/?#@]/u.test(host))
    throw new EmailConfigError(
      'invalid_smtp_host',
      'SMTP_HOST must be a bare hostname or address',
    );

  const portRaw = text(env, 'SMTP_PORT');
  if (!/^[1-9][0-9]{0,4}$/u.test(portRaw)) {
    throw new EmailConfigError(
      'invalid_smtp_port',
      'SMTP_PORT must be an integer between 1 and 65535',
    );
  }
  const port = Number(portRaw);
  if (port > 65_535)
    throw new EmailConfigError(
      'invalid_smtp_port',
      'SMTP_PORT must be an integer between 1 and 65535',
    );

  const user = text(env, 'SMTP_USER');
  const password = env.SMTP_PASSWORD ?? '';
  if (user === '' || password === '')
    throw new EmailConfigError(
      'missing_smtp_credentials',
      'SMTP_USER and SMTP_PASSWORD are both required',
    );

  const fromAddress = text(env, 'SMTP_FROM_ADDRESS');
  if (!isVerifiedEmailAddress(fromAddress))
    throw new EmailConfigError(
      'invalid_smtp_from',
      'SMTP_FROM_ADDRESS must be a single verified email address',
    );
  const fromName = text(env, 'SMTP_FROM_NAME') || 'ArkeBraid';

  const secure = booleanValue('SMTP_SECURE', text(env, 'SMTP_SECURE'), true);
  const requireTls = booleanValue(
    'SMTP_REQUIRE_TLS',
    text(env, 'SMTP_REQUIRE_TLS'),
    false,
  );
  if (secure && requireTls)
    throw new EmailConfigError(
      'incompatible_tls_modes',
      'SMTP_SECURE and SMTP_REQUIRE_TLS cannot both be enabled',
    );
  const rejectUnauthorized = booleanValue(
    'SMTP_REJECT_UNAUTHORIZED',
    text(env, 'SMTP_REJECT_UNAUTHORIZED'),
    true,
  );

  // Debug/logger output is validated for syntax but never enabled in
  // production: nodemailer would otherwise write message bodies and the SMTP
  // dialogue (including AUTH) to the log. Development may opt in explicitly.
  const debugValue = booleanValue('SMTP_DEBUG', text(env, 'SMTP_DEBUG'), false);
  const loggerValue = booleanValue(
    'SMTP_LOGGER',
    text(env, 'SMTP_LOGGER'),
    false,
  );

  let appOrigin: string;
  try {
    appOrigin = normalizeAppOrigin(text(env, 'APP_ORIGIN'));
  } catch {
    throw new EmailConfigError(
      'invalid_app_origin',
      'APP_ORIGIN must be an absolute http(s) URL without credentials or query',
    );
  }

  return {
    host,
    port,
    secure,
    requireTls,
    rejectUnauthorized,
    user,
    password,
    fromName,
    fromAddress,
    appOrigin,
    nodeEnv,
    connectionTimeoutMs: timeoutValue(
      'SMTP_CONNECTION_TIMEOUT_MS',
      text(env, 'SMTP_CONNECTION_TIMEOUT_MS'),
      10_000,
    ),
    greetingTimeoutMs: timeoutValue(
      'SMTP_GREETING_TIMEOUT_MS',
      text(env, 'SMTP_GREETING_TIMEOUT_MS'),
      10_000,
    ),
    socketTimeoutMs: timeoutValue(
      'SMTP_SOCKET_TIMEOUT_MS',
      text(env, 'SMTP_SOCKET_TIMEOUT_MS'),
      30_000,
    ),
    debug: nodeEnv === 'production' ? false : debugValue,
    logger: nodeEnv === 'production' ? false : loggerValue,
  };
}
