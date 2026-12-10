import { randomBytes as defaultRandomBytes } from 'node:crypto';

/**
 * P5.4 owner-operated Telegram chat verification.
 *
 * The owner starts a private dev/test bot and sends a fresh one-shot
 * `/start <code>` command. A single bounded getUpdates polling session first
 * anchors a fresh offset with one successful scan, then announces the
 * challenge and matches that exact ordinary private-chat message in later
 * acknowledged batches; the caller attests the chat through the repository's
 * trusted owner admin binding path. There is no persistent listener, webhook,
 * queue deletion or unauthenticated endpoint.
 */

export const TELEGRAM_VERIFY_API_BASE_URL = 'https://api.telegram.org';

export const TELEGRAM_VERIFY_DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
export const TELEGRAM_VERIFY_MIN_REQUEST_TIMEOUT_MS = 1_000;
export const TELEGRAM_VERIFY_MAX_REQUEST_TIMEOUT_MS = 60_000;
export const TELEGRAM_VERIFY_DEFAULT_DEADLINE_MS = 60_000;
export const TELEGRAM_VERIFY_MIN_DEADLINE_MS = 5_000;
export const TELEGRAM_VERIFY_MAX_DEADLINE_MS = 300_000;
export const TELEGRAM_VERIFY_DEFAULT_INTERVAL_MS = 2_000;
export const TELEGRAM_VERIFY_MIN_INTERVAL_MS = 250;
export const TELEGRAM_VERIFY_MAX_INTERVAL_MS = 30_000;

export interface TelegramChat {
  readonly id?: number;
  readonly type?: string;
}

export interface TelegramUser {
  readonly id?: number;
  readonly is_bot?: boolean;
}

export interface TelegramMessage {
  readonly message_id?: number;
  readonly from?: TelegramUser;
  readonly chat?: TelegramChat;
  readonly text?: string;
  readonly date?: number;
  readonly forward_from?: unknown;
  readonly forward_from_chat?: unknown;
  readonly forward_origin?: unknown;
  readonly forward_from_message_id?: number;
}

export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly edited_message?: TelegramMessage;
  readonly channel_post?: TelegramMessage;
}

export interface TelegramUpdatesParams {
  readonly offset?: number;
  readonly limit: number;
  readonly timeout: 0;
  readonly allowed_updates: readonly string[];
}

export type TelegramUpdatesResult =
  | { readonly ok: true; readonly updates: readonly TelegramUpdate[] }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly network?: boolean;
    };

/** Production seam so deterministic doubles can replace live Bot API calls. */
export interface TelegramVerificationGateway {
  getUpdates(params: TelegramUpdatesParams): Promise<TelegramUpdatesResult>;
}

export interface TelegramVerificationSettings {
  readonly botToken: string;
  readonly requestTimeoutMs: number;
  readonly deadlineMs: number;
  readonly pollIntervalMs: number;
}

export type TelegramVerificationErrorCode =
  | 'invalid_configuration'
  | 'verification_timeout'
  | 'provider_unavailable'
  | 'provider_rejected'
  | 'invalid_provider_response';

export class TelegramVerificationError extends Error {
  constructor(
    readonly code: TelegramVerificationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TelegramVerificationError';
  }
}

export class TelegramVerificationConfigError extends Error {
  constructor(readonly detail: string) {
    super(`invalid Telegram verification configuration: ${detail}`);
    this.name = 'TelegramVerificationConfigError';
  }
}

function positiveInteger(
  name: string,
  raw: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === '') return fallback;
  if (!/^[1-9][0-9]{0,6}$/u.test(raw))
    throw new TelegramVerificationConfigError(
      `${name} must be a whole number of milliseconds`,
    );
  const value = Number(raw);
  if (value < min || value > max)
    throw new TelegramVerificationConfigError(
      `${name} must be between ${min} and ${max}`,
    );
  return value;
}

export function loadTelegramVerificationSettings(
  env: Record<string, string | undefined>,
): TelegramVerificationSettings {
  const botToken = (env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (
    botToken === '' ||
    botToken.length > 256 ||
    /[\s\p{Cc}]/u.test(botToken) ||
    !/^[0-9A-Za-z_-]+:[0-9A-Za-z_-]+$/u.test(botToken)
  )
    throw new TelegramVerificationConfigError('invalid TELEGRAM_BOT_TOKEN');

  return {
    botToken,
    requestTimeoutMs: positiveInteger(
      'TELEGRAM_VERIFY_REQUEST_TIMEOUT_MS',
      (env.TELEGRAM_VERIFY_REQUEST_TIMEOUT_MS ?? '').trim(),
      TELEGRAM_VERIFY_DEFAULT_REQUEST_TIMEOUT_MS,
      TELEGRAM_VERIFY_MIN_REQUEST_TIMEOUT_MS,
      TELEGRAM_VERIFY_MAX_REQUEST_TIMEOUT_MS,
    ),
    deadlineMs: positiveInteger(
      'TELEGRAM_VERIFY_TIMEOUT_MS',
      (env.TELEGRAM_VERIFY_TIMEOUT_MS ?? '').trim(),
      TELEGRAM_VERIFY_DEFAULT_DEADLINE_MS,
      TELEGRAM_VERIFY_MIN_DEADLINE_MS,
      TELEGRAM_VERIFY_MAX_DEADLINE_MS,
    ),
    pollIntervalMs: positiveInteger(
      'TELEGRAM_VERIFY_INTERVAL_MS',
      (env.TELEGRAM_VERIFY_INTERVAL_MS ?? '').trim(),
      TELEGRAM_VERIFY_DEFAULT_INTERVAL_MS,
      TELEGRAM_VERIFY_MIN_INTERVAL_MS,
      TELEGRAM_VERIFY_MAX_INTERVAL_MS,
    ),
  };
}

/**
 * Returns a fresh high-entropy one-use code. The caller prints it once to the
 * local operator terminal; it is never persisted or logged by the worker.
 */
export function generateStartChallenge(
  random: (bytes: number) => Buffer = (bytes) => defaultRandomBytes(bytes),
): string {
  const bytes = random(16);
  if (bytes.byteLength < 16)
    throw new TelegramVerificationError(
      'invalid_configuration',
      'challenge generator returned insufficient entropy',
    );
  return bytes.toString('base64url');
}

export function startCommandFor(challenge: string): string {
  return `/start ${challenge}`;
}

export interface TelegramChallengeMatch {
  readonly chatId: string;
  readonly messageId: number;
}

/**
 * Exact-match rule: ordinary (non-bot) sender in a private chat whose sender
 * id equals the chat id, no forwarding metadata, and the exact one-shot text.
 */
export function matchStartChallenge(
  update: TelegramUpdate,
  challenge: string,
): TelegramChallengeMatch | null {
  if (
    challenge === '' ||
    /\s/u.test(challenge) ||
    !Number.isSafeInteger(update.update_id) ||
    update.update_id <= 0
  )
    return null;
  const message = update.message;
  if (message === undefined) return null;
  const chat = message.chat;
  const sender = message.from;
  if (chat === undefined || sender === undefined) return null;
  if (chat.type !== 'private') return null;
  if (sender.is_bot === true) return null;
  if (
    typeof sender.id !== 'number' ||
    !Number.isSafeInteger(sender.id) ||
    sender.id <= 0
  )
    return null;
  if (
    typeof chat.id !== 'number' ||
    !Number.isSafeInteger(chat.id) ||
    chat.id <= 0 ||
    chat.id !== sender.id
  )
    return null;
  if (
    message.forward_from != null ||
    message.forward_from_chat != null ||
    message.forward_origin != null ||
    message.forward_from_message_id != null
  )
    return null;
  if (message.text !== startCommandFor(challenge)) return null;
  if (
    typeof message.message_id !== 'number' ||
    !Number.isSafeInteger(message.message_id) ||
    message.message_id <= 0
  )
    return null;
  return { chatId: String(chat.id), messageId: message.message_id };
}

export interface TelegramFetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal?: AbortSignal;
}

export interface TelegramFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type TelegramFetch = (
  url: string,
  init: TelegramFetchInit,
) => Promise<TelegramFetchResponse>;

const defaultFetch: TelegramFetch = (url, init) => fetch(url, init);

function parseUpdates(value: unknown): readonly TelegramUpdate[] | null {
  if (!Array.isArray(value)) return null;
  const updates: TelegramUpdate[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null;
    const updateId = (item as { update_id?: unknown }).update_id;
    if (
      typeof updateId !== 'number' ||
      !Number.isSafeInteger(updateId) ||
      updateId <= 0
    )
      return null;
    updates.push(item as TelegramUpdate);
  }
  return updates;
}

/** Adapts the official Bot API JSON into the bounded verification port. */
export function createTelegramVerificationGateway(
  settings: TelegramVerificationSettings,
  fetchImpl: TelegramFetch = defaultFetch,
): TelegramVerificationGateway {
  return {
    async getUpdates(
      params: TelegramUpdatesParams,
    ): Promise<TelegramUpdatesResult> {
      try {
        const response = await fetchImpl(
          `${TELEGRAM_VERIFY_API_BASE_URL}/bot${settings.botToken}/getUpdates`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(params),
            signal: AbortSignal.timeout(settings.requestTimeoutMs),
          },
        );
        if (!response.ok) return { ok: false, status: response.status };
        const body = await response.json();
        const providerBody =
          typeof body === 'object' && body !== null
            ? (body as { ok?: unknown; result?: unknown })
            : null;
        if (providerBody === null || providerBody.ok !== true)
          return { ok: false, status: response.status };
        const updates = parseUpdates(providerBody.result);
        if (updates === null) return { ok: false, status: response.status };
        return { ok: true, updates };
      } catch {
        return { ok: false, network: true };
      }
    },
  };
}

export interface VerifyTelegramOwnershipOptions {
  readonly challenge: string;
  readonly gateway: TelegramVerificationGateway;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly deadlineMs: number;
  readonly pollIntervalMs: number;
  /**
   * Invoked exactly once after the first successful getUpdates response has
   * anchored the fresh offset and before any later batch is requested. The
   * interactive CLI announces the challenge here, so a reply can only arrive
   * after the offset has acknowledged earlier inbox updates.
   */
  readonly onChallengeReady?: () => void;
}

function providerFailure(
  result: Extract<TelegramUpdatesResult, { ok: false }>,
): TelegramVerificationError {
  if (result.network === true)
    return new TelegramVerificationError(
      'provider_unavailable',
      'Telegram Bot API request failed',
    );
  if (result.status === 409)
    return new TelegramVerificationError(
      'provider_rejected',
      'another Telegram consumer or webhook is already active',
    );
  if (
    result.status === 401 ||
    result.status === 403 ||
    result.status === 400 ||
    result.status === 429
  )
    return new TelegramVerificationError(
      'provider_rejected',
      'Telegram rejected the verification request',
    );
  return new TelegramVerificationError(
    'provider_unavailable',
    'Telegram Bot API is unavailable',
  );
}

/**
 * One bounded polling session. The first successful response anchors a fresh
 * offset and invokes `onChallengeReady` before any later batch is requested, so
 * pre-existing/stale updates can never satisfy an announced challenge and a
 * fresh reply cannot be discarded with the anchoring batch. Later batches are
 * scanned for the exact message, and a matched reply advances the acknowledged
 * offset in order. The returned chat id must still be attested by the trusted
 * admin binding path.
 */
export async function verifyTelegramChatOwnership(
  options: VerifyTelegramOwnershipOptions,
): Promise<TelegramChallengeMatch> {
  if (options.challenge === '' || /\s/u.test(options.challenge))
    throw new TelegramVerificationError(
      'invalid_configuration',
      'invalid one-shot challenge',
    );

  const startedAt = options.now();
  const maxAttempts = Math.max(
    1,
    Math.ceil(options.deadlineMs / options.pollIntervalMs) + 2,
  );
  let offset: number | undefined;
  let initialized = false;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const remaining = options.deadlineMs - (options.now() - startedAt);
    if (remaining <= 0)
      throw new TelegramVerificationError(
        'verification_timeout',
        'Telegram chat verification timed out',
      );

    const result = await options.gateway.getUpdates({
      ...(offset === undefined ? {} : { offset }),
      limit: 100,
      timeout: 0,
      allowed_updates: ['message'],
    });
    if (!result.ok) throw providerFailure(result);

    if (!initialized) {
      initialized = true;
      offset =
        result.updates.length > 0
          ? Math.max(...result.updates.map((update) => update.update_id)) + 1
          : undefined;
      options.onChallengeReady?.();
      continue;
    }

    for (const update of result.updates) {
      const matched = matchStartChallenge(update, options.challenge);
      if (matched !== null) return matched;
    }
    if (result.updates.length > 0)
      offset =
        Math.max(...result.updates.map((update) => update.update_id)) + 1;

    const waitRemaining = options.deadlineMs - (options.now() - startedAt);
    if (waitRemaining <= 0)
      throw new TelegramVerificationError(
        'verification_timeout',
        'Telegram chat verification timed out',
      );
    await options.sleep(Math.min(options.pollIntervalMs, waitRemaining));
  }

  throw new TelegramVerificationError(
    'verification_timeout',
    'Telegram chat verification timed out',
  );
}
