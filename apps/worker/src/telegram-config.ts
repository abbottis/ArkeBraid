import { normalizeAppOrigin } from './email-templates.js';

/**
 * Explicit, protected Telegram Bot API configuration.
 *
 * No transport is registered unless the complete configuration is present and
 * valid. Partial configuration fails startup instead of silently idling or
 * falling back to an insecure default. The bot token is never logged or
 * included in error text.
 */

export const TELEGRAM_CONFIGURED_ENV_VARS = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_TIMEOUT_MS',
] as const;

const TIMEOUT_MIN_MS = 1_000;
const TIMEOUT_MAX_MS = 300_000;

// Mirrors the destination shape enforced by the domain binding attestation.
export function isVerifiedTelegramChatId(value: string): boolean {
  return /^[1-9][0-9]{0,15}$/u.test(value);
}

// Bot tokens are `<bot-id>:<secret>`; the exact segment lengths are provider
// metadata, so this only rejects whitespace, control characters and values
// that cannot be placed in the Bot API URL path.
const BOT_TOKEN_PATTERN = /^[0-9A-Za-z_-]+:[0-9A-Za-z_-]+$/u;

export interface TelegramTransportConfig {
  readonly botToken: string;
  readonly appOrigin: string;
  readonly timeoutMs: number;
}

export class TelegramConfigError extends Error {
  constructor(
    readonly code:
      | 'partial_telegram_configuration'
      | 'invalid_telegram_bot_token'
      | 'invalid_telegram_timeout'
      | 'invalid_app_origin',
    message: string,
  ) {
    super(message);
    this.name = 'TelegramConfigError';
  }
}

function text(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? '').trim();
}

function timeoutValue(name: string, raw: string, fallback: number): number {
  if (raw === '') return fallback;
  if (!/^[1-9][0-9]{0,6}$/u.test(raw))
    throw new TelegramConfigError(
      'invalid_telegram_timeout',
      `${name} must be a whole number of milliseconds`,
    );
  const value = Number(raw);
  if (value < TIMEOUT_MIN_MS || value > TIMEOUT_MAX_MS)
    throw new TelegramConfigError(
      'invalid_telegram_timeout',
      `${name} must be between ${TIMEOUT_MIN_MS} and ${TIMEOUT_MAX_MS}`,
    );
  return value;
}

/**
 * Returns undefined only when no Telegram variable is set at all. Any present
 * but incomplete/invalid configuration throws, so an operator cannot believe a
 * transport is active while the worker remains idle.
 */
export function loadTelegramConfig(
  env: Record<string, string | undefined>,
): TelegramTransportConfig | undefined {
  const present = TELEGRAM_CONFIGURED_ENV_VARS.some(
    (name) => text(env, name) !== '',
  );
  if (!present) return undefined;

  const botToken = text(env, 'TELEGRAM_BOT_TOKEN');
  if (botToken === '')
    throw new TelegramConfigError(
      'partial_telegram_configuration',
      'TELEGRAM_BOT_TOKEN is required for a configured Telegram transport',
    );
  if (
    Buffer.byteLength(botToken, 'utf8') > 256 ||
    !BOT_TOKEN_PATTERN.test(botToken)
  )
    throw new TelegramConfigError(
      'invalid_telegram_bot_token',
      'TELEGRAM_BOT_TOKEN must be a bot token without whitespace or control characters',
    );

  let appOrigin: string;
  try {
    appOrigin = normalizeAppOrigin(text(env, 'APP_ORIGIN'));
  } catch {
    throw new TelegramConfigError(
      'invalid_app_origin',
      'APP_ORIGIN must be an absolute http(s) URL without credentials or query',
    );
  }

  return {
    botToken,
    appOrigin,
    timeoutMs: timeoutValue(
      'TELEGRAM_TIMEOUT_MS',
      text(env, 'TELEGRAM_TIMEOUT_MS'),
      30_000,
    ),
  };
}
