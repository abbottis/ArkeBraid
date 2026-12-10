import {
  OutboxTransportError,
  type OutboxMessage,
  type OutboxTransport,
  type OutboxTransportErrorCode,
} from '@arkebraid/domain';
import {
  isVerifiedTelegramChatId,
  type TelegramTransportConfig,
} from './telegram-config.js';
import {
  renderTelegramNotification,
  TELEGRAM_TEXT_MAX_BYTES,
  type RenderedTelegramMessage,
} from './telegram-templates.js';

/**
 * P5.4 Telegram Bot API adapter.
 *
 * The adapter calls the official HTTPS Bot API through an injected fetch
 * boundary. It sends exactly one message to the destination captured with the
 * verified binding, uses short escaped HTML with link previews disabled, and
 * treats provider acceptance in that same private chat as the only success
 * condition. It never retries; the outbox owns retry and backoff.
 */

export const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';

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

/** Minimal structural subset of fetch used at the production boundary. */
export type TelegramFetch = (
  url: string,
  init: TelegramFetchInit,
) => Promise<TelegramFetchResponse>;

const defaultFetch: TelegramFetch = (url, init) => fetch(url, init);

export interface TelegramTransportOptions {
  readonly config: TelegramTransportConfig;
  readonly fetch?: TelegramFetch;
}

export interface TelegramTransportHandle {
  readonly transport: OutboxTransport;
  close(): Promise<void>;
}

function providerCodeFor(error: unknown): {
  code: OutboxTransportErrorCode;
  detail: string;
} {
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || name === 'TimeoutError')
    return { code: 'transport_timeout', detail: 'telegram_request_timed_out' };
  return { code: 'transport_failed', detail: 'telegram_network_error' };
}

function invalidResponse(): OutboxTransportError {
  return new OutboxTransportError(
    'transport_rejected',
    'invalid_provider_response',
  );
}

function httpFailure(status: number): OutboxTransportError {
  const detail = `telegram_http_${status}`;
  // 4xx is a deterministic rejection by the provider; 5xx is an availability
  // failure. Both are structured codes that never carry the URL or body.
  return status >= 500
    ? new OutboxTransportError('transport_failed', detail)
    : new OutboxTransportError('transport_rejected', detail);
}

export function createTelegramTransport(
  options: TelegramTransportOptions,
): TelegramTransportHandle {
  const config = options.config;
  const doFetch = options.fetch ?? defaultFetch;

  const transport: OutboxTransport = {
    async send(message: OutboxMessage): Promise<void> {
      if (message.channel !== 'telegram') {
        throw new OutboxTransportError(
          'transport_rejected',
          'channel_mismatch',
        );
      }
      if (!isVerifiedTelegramChatId(message.destination)) {
        throw new OutboxTransportError(
          'transport_failed',
          'invalid_captured_destination',
        );
      }

      let rendered: RenderedTelegramMessage;
      try {
        rendered = await renderTelegramNotification({
          locale: message.locale,
          templateVersion: message.templateVersion,
          event: message.event,
          projectId: message.projectId,
          payload: message.payload,
          appOrigin: config.appOrigin,
        });
      } catch (error) {
        throw new OutboxTransportError(
          'transport_failed',
          `template_render_failed:${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
      }

      const text = rendered.text;
      if (Buffer.byteLength(text, 'utf8') > TELEGRAM_TEXT_MAX_BYTES) {
        throw new OutboxTransportError(
          'transport_failed',
          'message_text_too_long',
        );
      }

      // The token travels only in this URL, which is never logged or echoed.
      const url = `${TELEGRAM_API_BASE_URL}/bot${config.botToken}/sendMessage`;
      let response: TelegramFetchResponse;
      try {
        response = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: message.destination,
            text,
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
      } catch (error) {
        const mapped = providerCodeFor(error);
        throw new OutboxTransportError(mapped.code, mapped.detail);
      }

      if (!response.ok) throw httpFailure(response.status);

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw invalidResponse();
      }
      const providerBody =
        typeof body === 'object' && body !== null
          ? (body as { ok?: unknown; result?: unknown })
          : null;
      if (providerBody === null || providerBody.ok !== true)
        throw invalidResponse();

      const result = providerBody.result;
      if (typeof result !== 'object' || result === null)
        throw invalidResponse();

      const messageId = (result as { message_id?: unknown }).message_id;
      const chat = (result as { chat?: unknown }).chat;
      if (
        typeof messageId !== 'number' ||
        !Number.isSafeInteger(messageId) ||
        messageId <= 0
      )
        throw invalidResponse();
      if (typeof chat !== 'object' || chat === null) throw invalidResponse();

      const providerChat = chat as {
        id?: unknown;
        type?: unknown;
      };
      const normalizedChatId =
        typeof providerChat.id === 'number' &&
        Number.isSafeInteger(providerChat.id)
          ? String(providerChat.id)
          : typeof providerChat.id === 'string' &&
              isVerifiedTelegramChatId(providerChat.id)
            ? providerChat.id
            : null;
      if (normalizedChatId === null) throw invalidResponse();
      if (providerChat.type !== 'private')
        throw new OutboxTransportError(
          'transport_rejected',
          'accepted_chat_is_not_private',
        );
      if (normalizedChatId !== message.destination)
        throw new OutboxTransportError(
          'transport_rejected',
          'accepted_chat_differs_from_captured_binding',
        );
    },
  };

  return {
    transport,
    async close(): Promise<void> {
      // Each send owns its bounded request; there are no persistent resources.
    },
  };
}
