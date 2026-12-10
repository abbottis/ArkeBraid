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
