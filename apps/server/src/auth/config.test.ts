import { describe, expect, it } from 'vitest';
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
      cookieSecure: false,
      trustedProxies: ['127.0.0.1', '172.16.0.0/12'],
    });
  });
});
