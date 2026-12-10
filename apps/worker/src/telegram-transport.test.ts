import { describe, expect, it } from 'vitest';
import type { NotificationDeliveryPayload } from '@arkebraid/contracts';
import type { OutboxMessage } from '@arkebraid/domain';
import { OutboxTransportError } from '@arkebraid/domain';
import type { Locale } from '@arkebraid/i18n';
import { loadTelegramConfig } from './telegram-config.js';
import {
  createTelegramTransport,
  type TelegramFetchInit,
} from './telegram-transport.js';

const TOKEN = '123456789:AA-test-token';
const CHAT_ID = '1234567890123456';
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const TASK_ID = '00000000-0000-4000-8000-000000000002';

interface FetchCall {
  url: string;
  init: TelegramFetchInit;
}

function message(
  channel: 'email' | 'telegram',
  payload: Partial<NotificationDeliveryPayload> = {},
  locale: Locale = 'en',
): OutboxMessage {
  return {
    deliveryId: 'delivery-1',
    notificationId: 'notification-1',
    workspaceId: '22222222-2222-4222-8222-222222222222',
    projectId: PROJECT_ID,
    recipientPrincipalId: '44444444-4444-4444-8444-444444444444',
    channel,
    destination: channel === 'telegram' ? CHAT_ID : 'owner@example.com',
    locale,
    templateVersion: 1,
    event: 'task_assigned',
    createdAt: new Date('2026-05-01T00:00:00.000Z'),
    payload: {
      actorName: 'Owner & <admin>',
      projectName: 'Project "quoted"',
      taskNumber: 7,
      title: '<script>alert("task")</script>',
      taskTitle: '<script>alert("task")</script>',
      summary: 'Read this & that',
      questionText: '<b>Question?</b>',
      taskId: TASK_ID,
      questionId: null,
      ...payload,
    } as NotificationDeliveryPayload,
  };
}

function config(): NonNullable<ReturnType<typeof loadTelegramConfig>> {
  const loaded = loadTelegramConfig({
    TELEGRAM_BOT_TOKEN: TOKEN,
    APP_ORIGIN: 'https://app.example.com',
  });
  if (!loaded) throw new Error('test configuration failed to load');
  return loaded;
}

function response(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function providerAccepted(chatId: number | string = Number(CHAT_ID)) {
  return response({
    ok: true,
    result: { message_id: 42, chat: { id: chatId, type: 'private' } },
  });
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

describe('createTelegramTransport', () => {
  it('sends one bounded HTML request only to the captured private chat', async () => {
    const calls: FetchCall[] = [];
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return providerAccepted();
      },
    });

    await transport.send(message('telegram'));

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('missing fetch call');
    expect(call.url).toContain('/bot');
    expect(call.url).toContain(TOKEN);
    expect(typeof call.init.signal).toBe('object');
    const body = JSON.parse(call.init.body) as Record<string, unknown>;
    expect(body.chat_id).toBe(CHAT_ID);
    expect(body.parse_mode).toBe('HTML');
    expect(body.link_preview_options).toEqual({ is_disabled: true });
    expect(String(body.text)).toContain('&lt;script&gt;');
    expect(String(body.text)).toContain(`#projects/${PROJECT_ID}`);
  });

  it('accepts a safe large numeric chat id returned as a JSON number or string', async () => {
    for (const chatId of [CHAT_ID, Number(CHAT_ID)]) {
      const { transport } = createTelegramTransport({
        config: config(),
        fetch: async () => providerAccepted(chatId),
      });
      const failure = await captureFailure(() =>
        transport.send(message('telegram')),
      );
      expect(failure).toBeUndefined();
    }
  });

  it('rejects a provider acceptance for a different private chat', async () => {
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async () => providerAccepted(Number(CHAT_ID) - 1),
    });
    const failure = await captureFailure(() =>
      transport.send(message('telegram')),
    );
    expect(failure).toBeInstanceOf(OutboxTransportError);
    expect((failure as OutboxTransportError).code).toBe('transport_rejected');
    expect((failure as OutboxTransportError).message).toBe(
      'accepted_chat_differs_from_captured_binding',
    );
  });

  it('rejects a non-private accepted chat even when the id matches', async () => {
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async () =>
        response({
          ok: true,
          result: {
            message_id: 1,
            chat: { id: Number(CHAT_ID), type: 'group' },
          },
        }),
    });
    const failure = await captureFailure(() =>
      transport.send(message('telegram')),
    );
    expect(failure).toBeInstanceOf(OutboxTransportError);
    expect((failure as OutboxTransportError).message).toBe(
      'accepted_chat_is_not_private',
    );
  });

  it('validates the minimal provider response structure without leaking details', async () => {
    const secret = `bad token ${TOKEN}`;
    for (const body of [
      { ok: false, description: 'Bad Request: chat not found' },
      { ok: true, result: null },
      { ok: true, result: {} },
      {
        ok: true,
        result: {
          message_id: 0,
          chat: { id: Number(CHAT_ID), type: 'private' },
        },
      },
      {
        ok: true,
        result: { message_id: 1, chat: { id: '01', type: 'private' } },
      },
      { ok: true, result: { message_id: 1, chat: { id: Number(CHAT_ID) } } },
    ]) {
      const { transport } = createTelegramTransport({
        config: config(),
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => body,
        }),
      });
      const failure = await captureFailure(() =>
        transport.send(message('telegram')),
      );
      expect(failure).toBeInstanceOf(OutboxTransportError);
      expect((failure as OutboxTransportError).code).toBe('transport_rejected');
      expect((failure as OutboxTransportError).message).not.toContain(secret);
    }
  });

  it('classifies HTTP failures and never retries inside the transport', async () => {
    const cases: Array<[number, 'transport_rejected' | 'transport_failed']> = [
      [400, 'transport_rejected'],
      [401, 'transport_rejected'],
      [403, 'transport_rejected'],
      [409, 'transport_rejected'],
      [500, 'transport_failed'],
      [502, 'transport_failed'],
    ];
    for (const [status, expectedKind] of cases) {
      let attempts = 0;
      const { transport } = createTelegramTransport({
        config: config(),
        fetch: async () => {
          attempts += 1;
          return response({ ok: false, description: `HTTP ${status}` }, status);
        },
      });
      const failure = await captureFailure(() =>
        transport.send(message('telegram')),
      );
      expect(failure).toBeInstanceOf(OutboxTransportError);
      const error = failure as OutboxTransportError;
      expect(error.code).toBe(expectedKind);
      expect(error.message).toBe(`telegram_http_${status}`);
      expect(attempts).toBe(1);
    }
  });

  it('maps network, timeout and malformed-response failures to safe codes', async () => {
    const scenarios: Array<
      [
        () => Promise<unknown>,
        'transport_timeout' | 'transport_failed' | 'transport_rejected',
        string,
      ]
    > = [
      [
        async () => {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        },
        'transport_timeout',
        'telegram_request_timed_out',
      ],
      [
        async () => {
          throw new TypeError('fetch failed');
        },
        'transport_failed',
        'telegram_network_error',
      ],
      [
        async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('bad json');
          },
        }),
        'transport_rejected',
        'invalid_provider_response',
      ],
    ];

    for (const [implementation, kind, messageDetail] of scenarios) {
      const { transport } = createTelegramTransport({
        config: config(),
        fetch: implementation as never,
      });
      const failure = await captureFailure(() =>
        transport.send(message('telegram')),
      );
      expect(failure).toBeInstanceOf(OutboxTransportError);
      const error = failure as OutboxTransportError;
      expect(error.code).toBe(kind);
      expect(error.message).toBe(messageDetail);
    }
  });

  it('refuses other channels without calling the provider', async () => {
    let called = false;
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async () => {
        called = true;
        return providerAccepted();
      },
    });
    const failure = await captureFailure(() =>
      transport.send(message('email')),
    );
    expect(failure).toBeInstanceOf(OutboxTransportError);
    expect((failure as OutboxTransportError).code).toBe('transport_rejected');
    expect((failure as OutboxTransportError).message).toBe('channel_mismatch');
    expect(called).toBe(false);
  });

  it('fails locally for invalid captured destinations without calling the provider', async () => {
    let called = false;
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async () => {
        called = true;
        return providerAccepted();
      },
    });
    const failure = await captureFailure(() =>
      transport.send({ ...message('telegram'), destination: '0123' }),
    );
    expect(failure).toBeInstanceOf(OutboxTransportError);
    expect((failure as OutboxTransportError).code).toBe('transport_failed');
    expect((failure as OutboxTransportError).message).toBe(
      'invalid_captured_destination',
    );
    expect(called).toBe(false);
  });

  it('reports template failures and oversized text without contacting Telegram', async () => {
    let called = false;
    const { transport } = createTelegramTransport({
      config: config(),
      fetch: async () => {
        called = true;
        return providerAccepted();
      },
    });

    const templateFailure = await captureFailure(() =>
      transport.send({
        ...message('telegram'),
        templateVersion: 999,
      } as OutboxMessage),
    );
    expect(templateFailure).toBeInstanceOf(OutboxTransportError);
    expect((templateFailure as OutboxTransportError).code).toBe(
      'transport_failed',
    );
    expect((templateFailure as OutboxTransportError).message).toBe(
      'template_render_failed:unsupported_telegram_template_version',
    );

    const oversizedFailure = await captureFailure(() =>
      transport.send(
        message('telegram', {
          taskTitle: 'z'.repeat(6000),
        }),
      ),
    );
    expect(oversizedFailure).toBeInstanceOf(OutboxTransportError);
    expect((oversizedFailure as OutboxTransportError).message).toBe(
      'message_text_too_long',
    );

    expect(called).toBe(false);
  });

  it('close is an idempotent no-op', async () => {
    const { close } = createTelegramTransport({
      config: config(),
      fetch: async () => providerAccepted(),
    });
    await expect(close()).resolves.toBeUndefined();
    await expect(close()).resolves.toBeUndefined();
  });
});
