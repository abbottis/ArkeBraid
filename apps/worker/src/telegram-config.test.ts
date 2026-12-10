import { describe, expect, it } from 'vitest';
import {
  isVerifiedTelegramChatId,
  loadTelegramConfig,
  TelegramConfigError,
} from './telegram-config.js';

const TOKEN = '123456789:AA-test-token';

function environment(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    TELEGRAM_BOT_TOKEN: TOKEN,
    APP_ORIGIN: 'https://app.example.com',
    ...overrides,
  };
}

async function captureFailure(
  action: () => unknown | Promise<unknown>,
): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('loadTelegramConfig', () => {
  it('returns undefined only when no Telegram variable is set', () => {
    expect(loadTelegramConfig({})).toBeUndefined();
    expect(
      loadTelegramConfig({ APP_ORIGIN: 'https://app.example.com' }),
    ).toBeUndefined();
  });

  it('loads a complete configuration and applies safe defaults', () => {
    const config = loadTelegramConfig(environment());
    expect(config).toEqual({
      botToken: TOKEN,
      appOrigin: 'https://app.example.com',
      timeoutMs: 30_000,
    });
  });

  it('fails startup for partial configuration without echoing the token', () => {
    try {
      loadTelegramConfig({ TELEGRAM_TIMEOUT_MS: '30000' });
      expect.unreachable('partial configuration must fail');
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramConfigError);
      const failure = error as TelegramConfigError;
      expect(failure.code).toBe('partial_telegram_configuration');
      expect(failure.message).not.toContain('TELEGRAM_TIMEOUT_MS=');
    }
  });

  it('rejects malformed bot tokens without printing them', async () => {
    // A blank token line is treated like an unset variable, matching the
    // documented opt-in pattern; other malformed values must fail.
    expect(
      loadTelegramConfig(environment({ TELEGRAM_BOT_TOKEN: '' })),
    ).toBeUndefined();
    for (const token of [
      'no-colon',
      'has space:secret',
      'new\nline:secret',
      `${'a'.repeat(250)}:${'b'.repeat(20)}`,
    ]) {
      const failure = await captureFailure(() =>
        loadTelegramConfig(environment({ TELEGRAM_BOT_TOKEN: token })),
      );
      expect(failure).toBeInstanceOf(TelegramConfigError);
      const error = failure as TelegramConfigError;
      expect([
        'partial_telegram_configuration',
        'invalid_telegram_bot_token',
      ]).toContain(error.code);
      if (token !== '') {
        expect(error.message).not.toContain(token.replace(/\n/gu, ''));
      }
    }
    const blankWithTimeout = await captureFailure(() =>
      loadTelegramConfig(
        environment({
          TELEGRAM_BOT_TOKEN: '',
          TELEGRAM_TIMEOUT_MS: '30000',
        }),
      ),
    );
    expect(blankWithTimeout).toBeInstanceOf(TelegramConfigError);
    expect((blankWithTimeout as TelegramConfigError).code).toBe(
      'partial_telegram_configuration',
    );
  });

  it('validates the bounded timeout with structured errors', () => {
    expect(
      loadTelegramConfig(environment({ TELEGRAM_TIMEOUT_MS: '1000' }))
        ?.timeoutMs,
    ).toBe(1_000);
    expect(
      loadTelegramConfig(environment({ TELEGRAM_TIMEOUT_MS: '300000' }))
        ?.timeoutMs,
    ).toBe(300_000);
    for (const value of ['0', '999', '300001', 'abc', '-5']) {
      expect(() =>
        loadTelegramConfig(environment({ TELEGRAM_TIMEOUT_MS: value })),
      ).toThrowError(TelegramConfigError);
    }
  });

  it('requires a protected http(s) app origin', () => {
    for (const origin of [
      'not-a-url',
      'ftp://app.example.com',
      'https://user:pw@app.example.com',
      'https://app.example.com/?q=1',
    ]) {
      try {
        loadTelegramConfig(environment({ APP_ORIGIN: origin }));
        expect.unreachable(`origin ${origin} must fail`);
      } catch (error) {
        expect(error).toBeInstanceOf(TelegramConfigError);
        expect((error as TelegramConfigError).code).toBe('invalid_app_origin');
      }
    }
  });
});

describe('isVerifiedTelegramChatId', () => {
  it('accepts only the captured private-chat destination shape', () => {
    expect(isVerifiedTelegramChatId('1')).toBe(true);
    expect(isVerifiedTelegramChatId('1234567890123456')).toBe(true);
    expect(isVerifiedTelegramChatId('01')).toBe(false);
    expect(isVerifiedTelegramChatId('12345678901234567')).toBe(false);
    expect(isVerifiedTelegramChatId('12a')).toBe(false);
    expect(isVerifiedTelegramChatId(' 123')).toBe(false);
    expect(isVerifiedTelegramChatId('123 ')).toBe(false);
  });
});
