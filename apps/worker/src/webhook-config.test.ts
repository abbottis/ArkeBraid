import { describe, expect, it } from 'vitest';
import { WebhookConfigError, loadWebhookConfig } from './webhook-config.js';

const HEX_KEY = 'a'.repeat(64);

function environment(values: Record<string, string | undefined>) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

describe('webhook configuration loading', () => {
  it('stays idle when no secret key is configured', () => {
    expect(loadWebhookConfig(environment({}))).toBeUndefined();
    expect(
      loadWebhookConfig(environment({ WEBHOOK_SECRET_KEY: '' })),
    ).toBeUndefined();
    expect(
      loadWebhookConfig(environment({ WEBHOOK_SECRET_KEY: '   ' })),
    ).toBeUndefined();
  });

  it('loads a raw hex key and a stretched passphrase', () => {
    const hex = loadWebhookConfig(environment({ WEBHOOK_SECRET_KEY: HEX_KEY }));
    expect(hex?.secretKey).toHaveLength(32);
    expect(hex?.timeoutMs).toBe(10_000);
    expect(hex?.allowLoopback).toBe(false);

    const passphrase = loadWebhookConfig(
      environment({
        WEBHOOK_SECRET_KEY: 'a-very-long-webhook-passphrase-value',
      }),
    );
    expect(passphrase?.secretKey).toHaveLength(32);
  });

  it('rejects an invalid secret key instead of idling silently', () => {
    try {
      loadWebhookConfig(environment({ WEBHOOK_SECRET_KEY: 'too-short' }));
      expect.unreachable('expected rejection for a short secret key');
    } catch (error) {
      expect(error).toBeInstanceOf(WebhookConfigError);
      expect((error as WebhookConfigError).code).toBe('webhook_secret_invalid');
    }
  });

  it('parses the timeout within its bounds and rejects out-of-range values', () => {
    expect(
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_TIMEOUT_MS: '1500',
        }),
      )?.timeoutMs,
    ).toBe(1_500);
    expect(
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_TIMEOUT_MS: '1000',
        }),
      )?.timeoutMs,
    ).toBe(1_000);
    expect(
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_TIMEOUT_MS: '60000',
        }),
      )?.timeoutMs,
    ).toBe(60_000);
    for (const value of ['999', '60001', 'abc', '-5']) {
      try {
        loadWebhookConfig(
          environment({
            WEBHOOK_SECRET_KEY: HEX_KEY,
            WEBHOOK_TIMEOUT_MS: value,
          }),
        );
        expect.unreachable(
          `expected rejection for WEBHOOK_TIMEOUT_MS=${value}`,
        );
      } catch (error) {
        expect(error).toBeInstanceOf(WebhookConfigError);
        expect((error as WebhookConfigError).code).toBe(
          'invalid_webhook_timeout',
        );
      }
    }
  });

  it('parses the loopback flag strictly', () => {
    expect(
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_ALLOW_LOOPBACK: 'true',
        }),
      )?.allowLoopback,
    ).toBe(true);
    expect(
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_ALLOW_LOOPBACK: 'false',
        }),
      )?.allowLoopback,
    ).toBe(false);
    try {
      loadWebhookConfig(
        environment({
          WEBHOOK_SECRET_KEY: HEX_KEY,
          WEBHOOK_ALLOW_LOOPBACK: 'yes',
        }),
      );
      expect.unreachable('expected rejection for an invalid loopback flag');
    } catch (error) {
      expect(error).toBeInstanceOf(WebhookConfigError);
      expect((error as WebhookConfigError).code).toBe(
        'invalid_webhook_boolean',
      );
    }
  });
});
