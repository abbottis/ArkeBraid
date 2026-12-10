import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  loadConfig,
  loadDatabaseMigrationMode,
  loadDatabaseUrl,
} from './config.js';

describe('loadConfig', () => {
  it('returns loopback defaults when no overrides are present', () => {
    expect(loadConfig({})).toEqual({
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
    });
  });

  it('accepts valid loopback and container host overrides', () => {
    expect(
      loadConfig({ HOST: '0.0.0.0', PORT: '4000', LOG_LEVEL: 'debug' }),
    ).toEqual({
      host: '0.0.0.0',
      port: 4000,
      logLevel: 'debug',
    });

    expect(loadConfig({ HOST: 'localhost', LOG_LEVEL: 'WARN' }).logLevel).toBe(
      'warn',
    );
  });

  it('normalizes surrounding whitespace and log-level case', () => {
    expect(
      loadConfig({
        HOST: ' 127.0.0.1 ',
        PORT: ' 4000 ',
        LOG_LEVEL: ' WARN ',
      }),
    ).toEqual({
      host: '127.0.0.1',
      port: 4000,
      logLevel: 'warn',
    });
  });

  it.each(['0', '65536', '-1', '1.5', 'abc', ''])(
    'rejects invalid PORT %j',
    (PORT) => {
      expect(() => loadConfig({ PORT })).toThrow(/PORT/);
    },
  );

  it.each(['', 'verbose', 'WARNx', 'info;'])(
    'rejects invalid LOG_LEVEL %j',
    (LOG_LEVEL) => {
      expect(() => loadConfig({ LOG_LEVEL })).toThrow(/LOG_LEVEL/);
    },
  );

  it.each(['', '192.168.1.10', 'example.com', '127.0.0.1:3000'])(
    'rejects invalid HOST %j',
    (HOST) => {
      expect(() => loadConfig({ HOST })).toThrow(/HOST/);
    },
  );
});

describe('loadDatabaseUrl', () => {
  it.each([undefined, '', '   '])(
    'requires explicit database configuration',
    (DATABASE_URL) => {
      const env: NodeJS.ProcessEnv = {};
      if (DATABASE_URL !== undefined) env.DATABASE_URL = DATABASE_URL;
      expect(() => loadDatabaseUrl(env)).toThrow('DATABASE_URL is required');
    },
  );

  it('passes the configured URL to the database boundary', () => {
    expect(
      loadDatabaseUrl({
        DATABASE_URL: 'postgresql://fixture:local@postgres/arkebraid',
      }),
    ).toBe('postgresql://fixture:local@postgres/arkebraid');
  });
});

describe('loadDatabaseMigrationMode', () => {
  it('defaults to startup so local and legacy behaviour is unchanged', () => {
    expect(loadDatabaseMigrationMode({})).toBe('startup');
  });

  it.each([
    ['startup', 'startup'],
    ['SEPARATE', 'separate'],
    [' separate ', 'separate'],
  ])('accepts mode %j as %j', (raw, expected) => {
    expect(loadDatabaseMigrationMode({ DATABASE_MIGRATION_MODE: raw })).toBe(
      expected,
    );
  });

  it.each(['', 'never', 'migrations', 'verify'])(
    'rejects unsupported DATABASE_MIGRATION_MODE %j',
    (DATABASE_MIGRATION_MODE) => {
      expect(() =>
        loadDatabaseMigrationMode({ DATABASE_MIGRATION_MODE }),
      ).toThrow(ConfigError);
    },
  );
});
