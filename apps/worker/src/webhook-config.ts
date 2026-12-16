import { parseWebhookSecretKey } from '@arkebraid/domain';

/**
 * Explicit, protected webhook signing configuration.
 *
 * The webhook subsystem stays idle unless WEBHOOK_SECRET_KEY is set and valid.
 * Partial configuration fails startup instead of silently idling or falling
 * back to an insecure default. The key is never logged.
 */

export const WEBHOOK_CONFIGURED_ENV_VARS = [
  'WEBHOOK_SECRET_KEY',
  'WEBHOOK_TIMEOUT_MS',
  'WEBHOOK_ALLOW_LOOPBACK',
] as const;

const TIMEOUT_MIN_MS = 1_000;
const TIMEOUT_MAX_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface WebhookTransportConfig {
  readonly secretKey: Buffer;
  readonly timeoutMs: number;
  readonly allowLoopback: boolean;
}

export class WebhookConfigError extends Error {
  constructor(
    readonly code:
      | 'webhook_secret_invalid'
      | 'invalid_webhook_timeout'
      | 'invalid_webhook_boolean',
    message: string,
  ) {
    super(message);
    this.name = 'WebhookConfigError';
  }
}

function text(env: NodeJS.ProcessEnv, name: string): string {
  return (env[name] ?? '').trim();
}

function timeoutValue(name: string, raw: string, fallback: number): number {
  if (raw === '') return fallback;
  if (!/^[1-9][0-9]{0,6}$/u.test(raw))
    throw new WebhookConfigError(
      'invalid_webhook_timeout',
      `${name} must be a whole number of milliseconds`,
    );
  const value = Number(raw);
  if (value < TIMEOUT_MIN_MS || value > TIMEOUT_MAX_MS)
    throw new WebhookConfigError(
      'invalid_webhook_timeout',
      `${name} must be between ${TIMEOUT_MIN_MS} and ${TIMEOUT_MAX_MS}`,
    );
  return value;
}

function booleanValue(name: string, raw: string): boolean {
  if (raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new WebhookConfigError(
    'invalid_webhook_boolean',
    `${name} must be true or false`,
  );
}

/**
 * Returns undefined only when WEBHOOK_SECRET_KEY is unset or empty, leaving the
 * webhook subsystem idle. Any present but invalid configuration throws, so an
 * operator cannot believe a webhook transport is active while it is not.
 */
export function loadWebhookConfig(
  env: NodeJS.ProcessEnv = process.env,
): WebhookTransportConfig | undefined {
  const raw = text(env, 'WEBHOOK_SECRET_KEY');
  if (raw === '') return undefined;

  let secretKey: Buffer | null;
  try {
    secretKey = parseWebhookSecretKey(raw);
  } catch {
    throw new WebhookConfigError(
      'webhook_secret_invalid',
      'WEBHOOK_SECRET_KEY is not a valid webhook secret key',
    );
  }
  if (secretKey === null) return undefined;

  return {
    secretKey,
    timeoutMs: timeoutValue(
      'WEBHOOK_TIMEOUT_MS',
      text(env, 'WEBHOOK_TIMEOUT_MS'),
      DEFAULT_TIMEOUT_MS,
    ),
    allowLoopback: booleanValue(
      'WEBHOOK_ALLOW_LOOPBACK',
      text(env, 'WEBHOOK_ALLOW_LOOPBACK').toLowerCase(),
    ),
  };
}
