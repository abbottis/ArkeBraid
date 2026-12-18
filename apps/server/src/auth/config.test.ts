import { describe, expect, it } from 'vitest';
import { ConfigError } from '../config.js';
import { loadAuthConfig } from './config.js';

const valid = {
  SESSION_SECRET: 'a'.repeat(64),
  APP_ORIGIN: 'https://arkebraid.test',
  NODE_ENV: 'production',
};
describe('auth configuration', () => {
  it('defaults to secure host-only cookies and no trusted proxies', () => {
    expect(loadAuthConfig(valid)).toMatchObject({
      cookieSecure: true,
      trustedProxies: [],
      origin: 'https://arkebraid.test',
    });
  });
  it.each([
    { SESSION_SECRET: '' },
    { SESSION_SECRET: 'short' },
    { SESSION_SECRET: 'development-only-' + 'x'.repeat(50) },
    { SESSION_COOKIE_SECURE: 'false' },
    { APP_ORIGIN: 'http://localhost:3000' },
    { APP_ORIGIN: 'https://name:private@arkebraid.test' },
    { APP_ORIGIN: 'https://arkebraid.test/path' },
    { TRUSTED_PROXIES: 'true' },
    { TRUSTED_PROXIES: '0.0.0.0/0' },
    { TRUSTED_PROXIES: '127.0.0.1/99' },
  ])(
    'rejects unsafe production configuration without echoing values',
    (overrides) => {
      expect(() => loadAuthConfig({ ...valid, ...overrides })).toThrow();
    },
  );
  it('allows explicit local HTTP mode only outside production', () => {
    expect(
      loadAuthConfig({
        ...valid,
        NODE_ENV: 'test',
        SESSION_COOKIE_SECURE: 'false',
        APP_ORIGIN: 'http://127.0.0.1:3000',
        TRUSTED_PROXIES: '127.0.0.1,172.16.0.0/12',
      }),
    ).toMatchObject({
      nodeEnv: 'test',
      cookieSecure: false,
      trustedProxies: ['127.0.0.1', '172.16.0.0/12'],
    });
  });

  it('rejects unrecognized NODE_ENV values instead of falling back to a relaxed policy', () => {
    for (const nodeEnv of ['prod', 'Production', 'staging', 'local', 'dev']) {
      try {
        loadAuthConfig({ ...valid, NODE_ENV: nodeEnv });
        expect.unreachable(`expected rejection for NODE_ENV=${nodeEnv}`);
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as Error).message).toMatch(
          /NODE_ENV must be one of: development, test, production/,
        );
        // The message must not echo the unrecognized value itself.
        expect((error as Error).message).not.toContain(`NODE_ENV=${nodeEnv}`);
      }
    }
  });

  it('preserves the unset and development defaults for local HTTP', () => {
    const local = {
      SESSION_SECRET: 'a'.repeat(64),
      APP_ORIGIN: 'http://127.0.0.1:3000',
      SESSION_COOKIE_SECURE: 'false',
    };
    expect(loadAuthConfig(local)).toMatchObject({
      nodeEnv: 'development',
      cookieSecure: false,
    });
    expect(loadAuthConfig({ ...local, NODE_ENV: '' })).toMatchObject({
      nodeEnv: 'development',
      cookieSecure: false,
    });
    expect(loadAuthConfig({ ...local, NODE_ENV: 'development' })).toMatchObject(
      {
        nodeEnv: 'development',
        cookieSecure: false,
      },
    );
  });

  it('keeps the production policy strict for secure cookies and HTTPS origins', () => {
    expect(() =>
      loadAuthConfig({
        ...valid,
        SESSION_SECRET: 'b'.repeat(64),
        SESSION_COOKIE_SECURE: 'false',
      }),
    ).toThrow(/Secure session cookies are required in production/i);
    expect(() =>
      loadAuthConfig({ ...valid, APP_ORIGIN: 'http://arkebraid.test' }),
    ).toThrow(/HTTPS APP_ORIGIN is required in production/i);
    expect(loadAuthConfig(valid)).toMatchObject({
      nodeEnv: 'production',
      cookieSecure: true,
      origin: 'https://arkebraid.test',
    });
  });

  describe('webhook signing key', () => {
    it('leaves webhook signing disabled when WEBHOOK_SECRET_KEY is unset or blank', () => {
      expect(loadAuthConfig(valid).webhookSecretKey).toBeNull();
      expect(
        loadAuthConfig({ ...valid, WEBHOOK_SECRET_KEY: '   ' })
          .webhookSecretKey,
      ).toBeNull();
    });

    it('accepts a raw 64-character hex key as exactly 32 bytes', () => {
      const hex = 'ab'.repeat(32);
      const parsed = loadAuthConfig({
        ...valid,
        WEBHOOK_SECRET_KEY: hex,
      }).webhookSecretKey;
      expect(parsed).toBeInstanceOf(Buffer);
      expect(parsed).toHaveLength(32);
      expect(parsed?.toString('hex')).toBe(hex);
    });

    it('stretches a sufficiently long passphrase into 32 bytes', () => {
      const parsed = loadAuthConfig({
        ...valid,
        WEBHOOK_SECRET_KEY: 'p'.repeat(32),
      }).webhookSecretKey;
      expect(parsed).toBeInstanceOf(Buffer);
      expect(parsed).toHaveLength(32);
    });

    it('rejects a too-short WEBHOOK_SECRET_KEY with ConfigError', () => {
      expect(() =>
        loadAuthConfig({ ...valid, WEBHOOK_SECRET_KEY: 'short' }),
      ).toThrow(ConfigError);
      expect(() =>
        loadAuthConfig({ ...valid, WEBHOOK_SECRET_KEY: 'short' }),
      ).toThrow(/WEBHOOK_SECRET_KEY/);
    });
  });
});
