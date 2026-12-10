import { describe, expect, it } from 'vitest';
import {
  EmailConfigError,
  isVerifiedEmailAddress,
  loadSmtpConfig,
  parseNodeEnv,
} from './email-config.js';

function environment(values: Record<string, string | undefined>) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

const complete = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'worker@example.com',
  SMTP_PASSWORD: 'not-a-real-secret',
  SMTP_FROM_ADDRESS: 'no-reply@example.com',
  APP_ORIGIN: 'https://app.example.com/',
};

describe('SMTP configuration loading', () => {
  it('returns no transport when SMTP is entirely unconfigured', () => {
    expect(loadSmtpConfig(environment({}))).toBeUndefined();
    expect(
      loadSmtpConfig(environment({ APP_ORIGIN: 'https://app.example.com' })),
    ).toBeUndefined();
  });

  it('rejects unrecognized NODE_ENV values instead of selecting a relaxed policy', () => {
    for (const nodeEnv of ['prod', 'Production', 'staging', 'local']) {
      try {
        loadSmtpConfig(environment({ NODE_ENV: nodeEnv }));
        expect.unreachable(`expected rejection for NODE_ENV=${nodeEnv}`);
      } catch (error) {
        expect(error).toBeInstanceOf(EmailConfigError);
        expect((error as EmailConfigError).code).toBe('invalid_node_env');
        expect((error as Error).message).toMatch(
          /NODE_ENV must be one of: development, test, production/,
        );
      }
    }
    expect(parseNodeEnv({})).toBe('development');
    expect(parseNodeEnv({ NODE_ENV: '' })).toBe('development');
    expect(parseNodeEnv({ NODE_ENV: 'test' })).toBe('test');
  });

  it('rejects partially configured SMTP instead of opening an unsafe default', () => {
    expect(() => loadSmtpConfig(environment({ SMTP_PORT: '587' }))).toThrow(
      EmailConfigError,
    );
    try {
      loadSmtpConfig(environment({ SMTP_PORT: '587' }));
    } catch (error) {
      expect(error).toBeInstanceOf(EmailConfigError);
      expect((error as EmailConfigError).code).toBe(
        'partial_smtp_configuration',
      );
    }
    expect(() =>
      loadSmtpConfig(environment({ ...complete, SMTP_USER: undefined })),
    ).toThrow('SMTP_USER and SMTP_PASSWORD are both required');
    expect(() =>
      loadSmtpConfig(environment({ ...complete, SMTP_PASSWORD: '' })),
    ).toThrow(EmailConfigError);
  });

  it('loads validated settings with implicit TLS, verified certificates and bounded waits', () => {
    const config = loadSmtpConfig(
      environment({
        ...complete,
        SMTP_FROM_NAME: 'ArkeBraid Ops',
        SMTP_REJECT_UNAUTHORIZED: 'true',
        SMTP_CONNECTION_TIMEOUT_MS: '4000',
        SMTP_GREETING_TIMEOUT_MS: '5000',
        SMTP_SOCKET_TIMEOUT_MS: '6000',
        SMTP_DEBUG: 'false',
        SMTP_LOGGER: 'false',
      }),
    );
    expect(config).toMatchObject({
      host: 'smtp.example.com',
      port: 587,
      user: 'worker@example.com',
      password: 'not-a-real-secret',
      fromAddress: 'no-reply@example.com',
      fromName: 'ArkeBraid Ops',
      secure: true,
      requireTls: false,
      rejectUnauthorized: true,
      connectionTimeoutMs: 4_000,
      greetingTimeoutMs: 5_000,
      socketTimeoutMs: 6_000,
      debug: false,
      logger: false,
      appOrigin: 'https://app.example.com',
    });
  });

  it('supports explicit STARTTLS without enabling implicit TLS', () => {
    const config = loadSmtpConfig(
      environment({
        ...complete,
        SMTP_SECURE: 'false',
        SMTP_REQUIRE_TLS: 'true',
        SMTP_PORT: '25',
      }),
    );
    expect(config).toMatchObject({
      port: 25,
      secure: false,
      requireTls: true,
      rejectUnauthorized: true,
    });
  });

  it('refuses mutually exclusive TLS modes', () => {
    expect(() =>
      loadSmtpConfig(
        environment({
          ...complete,
          SMTP_SECURE: 'true',
          SMTP_REQUIRE_TLS: 'true',
        }),
      ),
    ).toThrow(/cannot both be enabled/i);
  });

  it('never enables SMTP protocol or content logging in production', () => {
    const production = loadSmtpConfig(
      environment({
        ...complete,
        NODE_ENV: 'production',
        SMTP_DEBUG: 'true',
        SMTP_LOGGER: 'true',
      }),
    );
    expect(production).toMatchObject({
      nodeEnv: 'production',
      debug: false,
      logger: false,
    });
    // Invalid boolean syntax is still rejected rather than silently ignored.
    expect(() =>
      loadSmtpConfig(
        environment({
          ...complete,
          NODE_ENV: 'production',
          SMTP_DEBUG: 'yes',
        }),
      ),
    ).toThrow(/SMTP_DEBUG must be true or false/i);
  });

  it('allows explicit debug and logger opt-in outside production', () => {
    const development = loadSmtpConfig(
      environment({
        ...complete,
        NODE_ENV: 'development',
        SMTP_DEBUG: 'true',
        SMTP_LOGGER: 'true',
      }),
    );
    expect(development).toMatchObject({
      nodeEnv: 'development',
      debug: true,
      logger: true,
    });
    const unset = loadSmtpConfig(environment({ ...complete }));
    expect(unset).toMatchObject({
      nodeEnv: 'development',
      debug: false,
      logger: false,
    });
  });

  it('validates every numeric and boolean option without echoing values', () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ SMTP_PORT: '0' }, /SMTP_PORT must be an integer between 1 and 65535/i],
      [
        { SMTP_PORT: '65536' },
        /SMTP_PORT must be an integer between 1 and 65535/i,
      ],
      [
        { SMTP_PORT: 'abc' },
        /SMTP_PORT must be an integer between 1 and 65535/i,
      ],
      [{ SMTP_SECURE: 'yes' }, /SMTP_SECURE must be true or false/i],
      [{ SMTP_REQUIRE_TLS: '1' }, /SMTP_REQUIRE_TLS must be true or false/i],
      [
        { SMTP_REJECT_UNAUTHORIZED: 'no' },
        /SMTP_REJECT_UNAUTHORIZED must be true or false/i,
      ],
      [
        { SMTP_CONNECTION_TIMEOUT_MS: '999' },
        /CONNECTION_TIMEOUT_MS must be between 1000 and 300000/i,
      ],
      [
        { SMTP_GREETING_TIMEOUT_MS: '300001' },
        /GREETING_TIMEOUT_MS must be between 1000 and 300000/i,
      ],
      [
        { SMTP_SOCKET_TIMEOUT_MS: '500' },
        /SOCKET_TIMEOUT_MS must be between 1000 and 300000/i,
      ],
    ];
    for (const [override, message] of cases) {
      try {
        loadSmtpConfig(environment({ ...complete, ...override }));
        expect.unreachable(
          `expected rejection for ${JSON.stringify(override)}`,
        );
      } catch (error) {
        expect(error).toBeInstanceOf(EmailConfigError);
        expect((error as Error).message).toMatch(message);
        expect((error as Error).message).not.toContain('secret');
      }
    }
  });

  it('requires a structured, non-role sender address', () => {
    for (const from of ['plainaddress', 'no@example', 'A <a@example.com>']) {
      try {
        loadSmtpConfig(environment({ ...complete, SMTP_FROM_ADDRESS: from }));
        expect.unreachable(`expected rejection for ${from}`);
      } catch (error) {
        expect(error).toBeInstanceOf(EmailConfigError);
        expect((error as EmailConfigError).code).toBe('invalid_smtp_from');
      }
    }
  });

  it('requires an absolute application origin without credentials or query state', () => {
    for (const origin of [
      'app.example.com',
      'ftp://app.example.com',
      'https://user:pass@app.example.com',
      'https://app.example.com/?token=x',
      'javascript:alert(1)',
    ]) {
      try {
        loadSmtpConfig(environment({ ...complete, APP_ORIGIN: origin }));
        expect.unreachable(`expected rejection for ${origin}`);
      } catch (error) {
        expect(error).toBeInstanceOf(EmailConfigError);
        expect((error as EmailConfigError).code).toBe('invalid_app_origin');
      }
    }
  });

  it('accepts only one structurally valid captured recipient mailbox', () => {
    expect(isVerifiedEmailAddress('owner@example.com')).toBe(true);
    expect(isVerifiedEmailAddress('a.b+c@sub.example.com')).toBe(true);
    for (const value of [
      'a'.repeat(250) + '@example.com',
      'bad@example',
      'two@example.com, three@example.com',
      'two@example.com three@example.com',
      '',
      'two@ex\u0007ample.com',
    ]) {
      expect(isVerifiedEmailAddress(value)).toBe(false);
    }
  });
});
