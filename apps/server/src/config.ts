export const SERVER_HOSTS = [
  '127.0.0.1',
  '::1',
  'localhost',
  '0.0.0.0',
  '::',
] as const;

export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export const NODE_ENV_VALUES = ['development', 'test', 'production'] as const;

export type NodeEnv = (typeof NODE_ENV_VALUES)[number];

/**
 * Validates the runtime environment name.
 *
 * Only the exact supported values select a policy. An unset or empty value
 * keeps the historical non-production default so local runs and existing
 * fixtures keep working; a typo such as `prod` or `Production` is rejected
 * instead of silently relaxing the production session/transport policy.
 */
export function parseNodeEnv(raw: string | undefined): NodeEnv {
  if (raw === undefined) return 'development';
  const value = raw.trim();
  if (value === '') return 'development';
  if ((NODE_ENV_VALUES as readonly string[]).includes(value)) {
    return value as NodeEnv;
  }
  throw new ConfigError(
    `NODE_ENV must be one of: ${NODE_ENV_VALUES.join(', ')}`,
  );
}

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DATABASE_URL?.trim();
  if (!value) throw new ConfigError('DATABASE_URL is required');
  return value;
}

export type DatabaseMigrationMode = 'startup' | 'separate';

const DATABASE_MIGRATION_MODES: readonly DatabaseMigrationMode[] = [
  'startup',
  'separate',
];

// `startup` preserves the local/legacy default: the server migrates on boot.
// `separate` is the explicit production opt-in: migrations are run beforehand
// with a dedicated admin identity and the server only verifies readiness.
export function loadDatabaseMigrationMode(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseMigrationMode {
  const raw = env.DATABASE_MIGRATION_MODE?.trim().toLowerCase() ?? 'startup';
  if (raw !== 'startup' && raw !== 'separate') {
    throw new ConfigError(
      `DATABASE_MIGRATION_MODE must be one of: ${DATABASE_MIGRATION_MODES.join(', ')}`,
    );
  }
  return raw;
}

function parseHost(raw: string | undefined): string {
  if (raw === undefined) {
    return '127.0.0.1';
  }

  const host = raw.trim();
  if (host.length === 0) {
    throw new ConfigError('HOST must not be empty');
  }

  if (!(SERVER_HOSTS as readonly string[]).includes(host)) {
    throw new ConfigError(`HOST must be one of: ${SERVER_HOSTS.join(', ')}`);
  }

  return host;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) {
    return 3000;
  }

  const value = raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new ConfigError('PORT must be an integer between 1 and 65535');
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('PORT must be an integer between 1 and 65535');
  }

  return port;
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined) {
    return 'info';
  }

  const value = raw.trim().toLowerCase();
  if (!(LOG_LEVELS as readonly string[]).includes(value)) {
    throw new ConfigError(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}`);
  }

  return value as LogLevel;
}

/**
 * Reads and validates the server listener configuration.
 *
 * The default host is loopback. `0.0.0.0`/`::` are accepted only so a
 * container can be reached through a compose port mapping; the host-side
 * publish remains loopback-only in the compose skeleton.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    host: parseHost(env.HOST),
    port: parsePort(env.PORT),
    logLevel: parseLogLevel(env.LOG_LEVEL),
  };
}
