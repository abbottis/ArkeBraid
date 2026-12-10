import { describe, expect, it } from 'vitest';
import {
  createTelegramVerificationGateway,
  generateStartChallenge,
  loadTelegramVerificationSettings,
  matchStartChallenge,
  startCommandFor,
  TelegramVerificationConfigError,
  TelegramVerificationError,
  verifyTelegramChatOwnership,
  type TelegramFetchInit,
  type TelegramFetchResponse,
  type TelegramUpdate,
  type TelegramUpdatesParams,
  type TelegramUpdatesResult,
  type TelegramVerificationGateway,
} from './telegram-verification.js';

const TOKEN = '123456789:AA-test-token';
const CHAT_ID = 555;
const CHALLENGE = 'challenge-code-for-tests';

function privateMessage(
  overrides: Record<string, unknown> = {},
): TelegramUpdate {
  return {
    update_id: 9,
    message: {
      message_id: 7,
      from: { id: CHAT_ID, is_bot: false },
      chat: { id: CHAT_ID, type: 'private' },
      text: startCommandFor(CHALLENGE),
    },
    ...overrides,
  } as TelegramUpdate;
}

describe('generateStartChallenge', () => {
  it('produces fresh high-entropy URL-safe codes', () => {
    const first = generateStartChallenge();
    const second = generateStartChallenge();
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(first.length).toBeGreaterThanOrEqual(16);
    expect(second).not.toBe(first);
    expect(startCommandFor(first)).toBe(`/start ${first}`);
  });

  it('rejects an entropy source below the required size', () => {
    try {
      generateStartChallenge(() => Buffer.alloc(8));
      expect.unreachable('weak challenge must fail');
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramVerificationError);
      expect((error as TelegramVerificationError).code).toBe(
        'invalid_configuration',
      );
    }
  });
});

describe('matchStartChallenge', () => {
  it('matches only the exact ordinary private-chat /start message', () => {
    expect(matchStartChallenge(privateMessage(), CHALLENGE)).toEqual({
      chatId: String(CHAT_ID),
      messageId: 7,
    });
  });

  it.each([
    [
      'wrong challenge',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: '/start wrong',
        },
      }),
    ],
    [
      'trailing space',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: `${startCommandFor(CHALLENGE)} `,
        },
      }),
    ],
    [
      'bot sender',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: CHAT_ID, is_bot: true },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      }),
    ],
    [
      'group chat',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: -100, type: 'group' },
          text: startCommandFor(CHALLENGE),
        },
      }),
    ],
    [
      'sender differs from chat',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: 556 },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      }),
    ],
    [
      'forwarded message',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
          forward_from: { id: 1 },
        },
      }),
    ],
    [
      'edited message',
      {
        update_id: 9,
        edited_message: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      },
    ],
    [
      'channel post',
      {
        update_id: 9,
        channel_post: {
          message_id: 7,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      },
    ],
    ['unsafe update id', privateMessage({ update_id: 0 })],
    [
      'string sender id',
      privateMessage({
        message: {
          message_id: 7,
          from: { id: '555' },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      }),
    ],
    [
      'zero message id',
      privateMessage({
        message: {
          message_id: 0,
          from: { id: CHAT_ID },
          chat: { id: CHAT_ID, type: 'private' },
          text: startCommandFor(CHALLENGE),
        },
      }),
    ],
  ])('refuses %s', (_label, update) => {
    expect(matchStartChallenge(update as TelegramUpdate, CHALLENGE)).toBeNull();
  });
});

describe('createTelegramVerificationGateway', () => {
  function jsonResponse(body: unknown, status = 200): TelegramFetchResponse {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  }

  it('adapts the official Bot API JSON request and response', async () => {
    const calls: Array<{ url: string; init: TelegramFetchInit }> = [];
    const gateway = createTelegramVerificationGateway(
      loadTelegramVerificationSettings({ TELEGRAM_BOT_TOKEN: TOKEN }),
      async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ ok: true, result: [{ update_id: 1 }] });
      },
    );

    const result = await gateway.getUpdates({
      offset: 2,
      limit: 100,
      timeout: 0,
      allowed_updates: ['message'],
    });

    expect(result).toEqual({ ok: true, updates: [{ update_id: 1 }] });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('missing call');
    expect(call.url).toBe(`https://api.telegram.org/bot${TOKEN}/getUpdates`);
    expect(call.init.method).toBe('POST');
    expect(JSON.parse(call.init.body)).toEqual({
      offset: 2,
      limit: 100,
      timeout: 0,
      allowed_updates: ['message'],
    });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('maps malformed, rejected and failed responses without leaking details', async () => {
    const scenarios: Array<
      [() => Promise<TelegramFetchResponse>, TelegramUpdatesResult]
    > = [
      [
        async () =>
          jsonResponse({ ok: false, description: `bad token ${TOKEN}` }, 401),
        { ok: false, status: 401 },
      ],
      [
        async () => jsonResponse({ ok: true, result: { nope: true } }),
        { ok: false, status: 200 },
      ],
      [
        async () => jsonResponse({ ok: true, result: [{ no_update_id: 1 }] }),
        { ok: false, status: 200 },
      ],
      [
        async () => {
          throw new TypeError('network down');
        },
        { ok: false, network: true },
      ],
    ];
    for (const [implementation, expected] of scenarios) {
      const gateway = createTelegramVerificationGateway(
        loadTelegramVerificationSettings({ TELEGRAM_BOT_TOKEN: TOKEN }),
        implementation as never,
      );
      expect(
        await gateway.getUpdates({
          limit: 100,
          timeout: 0,
          allowed_updates: [],
        }),
      ).toEqual(expected);
    }
  });
});

describe('verifyTelegramChatOwnership', () => {
  class FakeGateway implements TelegramVerificationGateway {
    readonly calls: TelegramUpdatesParams[] = [];
    constructor(
      private readonly results: TelegramUpdatesResult[],
      private readonly events?: string[],
    ) {}
    async getUpdates(
      params: TelegramUpdatesParams,
    ): Promise<TelegramUpdatesResult> {
      this.calls.push(params);
      this.events?.push('getUpdates');
      const next = this.results.shift();
      if (next === undefined) return { ok: true, updates: [] };
      return next;
    }
  }

  function clock(stepMs: number) {
    let value = 0;
    return {
      now: () => value,
      sleep: async (milliseconds: number) => {
        value += milliseconds;
      },
      stepMs,
    };
  }

  it('discards pre-existing updates via a fresh offset before matching', async () => {
    const stale = privateMessage({
      update_id: 5,
      message: {
        message_id: 1,
        from: { id: CHAT_ID },
        chat: { id: CHAT_ID, type: 'private' },
        text: startCommandFor(CHALLENGE),
      },
    });
    const fresh = privateMessage({ update_id: 9 });
    const gateway = new FakeGateway([
      { ok: true, updates: [stale] },
      { ok: true, updates: [fresh] },
    ]);
    const time = clock(2_000);

    const matched = await verifyTelegramChatOwnership({
      challenge: CHALLENGE,
      gateway,
      now: time.now,
      sleep: time.sleep,
      deadlineMs: 60_000,
      pollIntervalMs: 2_000,
    });

    expect(matched).toEqual({ chatId: String(CHAT_ID), messageId: 7 });
    expect(gateway.calls).toHaveLength(2);
    expect(gateway.calls[0]?.offset).toBeUndefined();
    expect(gateway.calls[1]?.offset).toBe(6);
  });

  it('announces the challenge after anchoring the offset and accepts the next batch reply', async () => {
    const stale = privateMessage({
      update_id: 5,
      message: {
        message_id: 1,
        from: { id: CHAT_ID },
        chat: { id: CHAT_ID, type: 'private' },
        text: startCommandFor(CHALLENGE),
      },
    });
    const fresh = privateMessage({ update_id: 9 });
    const events: string[] = [];
    const gateway = new FakeGateway(
      [
        { ok: true, updates: [stale] },
        { ok: true, updates: [fresh] },
      ],
      events,
    );
    const time = clock(2_000);

    const matched = await verifyTelegramChatOwnership({
      challenge: CHALLENGE,
      gateway,
      now: time.now,
      sleep: time.sleep,
      deadlineMs: 60_000,
      pollIntervalMs: 2_000,
      onChallengeReady: () => events.push('challenge-announced'),
    });

    expect(matched).toEqual({ chatId: String(CHAT_ID), messageId: 7 });
    expect(events).toEqual(['getUpdates', 'challenge-announced', 'getUpdates']);
    expect(gateway.calls).toHaveLength(2);
    expect(gateway.calls[0]?.offset).toBeUndefined();
    expect(gateway.calls[1]?.offset).toBe(6);
  });

  it('matches later batches and stops immediately after the one-shot reply', async () => {
    const reply = privateMessage({ update_id: 21 });
    const later = privateMessage({ update_id: 22 });
    const gateway = new FakeGateway([
      { ok: true, updates: [] },
      { ok: true, updates: [reply, later] },
    ]);
    const time = clock(2_000);

    const matched = await verifyTelegramChatOwnership({
      challenge: CHALLENGE,
      gateway,
      now: time.now,
      sleep: time.sleep,
      deadlineMs: 60_000,
      pollIntervalMs: 2_000,
    });

    expect(matched.messageId).toBe(7);
    expect(gateway.calls).toHaveLength(2);
  });

  it('times out once with a bounded number of attempts', async () => {
    const gateway = new FakeGateway([]);
    const time = clock(2_000);
    try {
      await verifyTelegramChatOwnership({
        challenge: CHALLENGE,
        gateway,
        now: time.now,
        sleep: time.sleep,
        deadlineMs: 10_000,
        pollIntervalMs: 2_000,
      });
      expect.unreachable('verification must time out');
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramVerificationError);
      expect((error as TelegramVerificationError).code).toBe(
        'verification_timeout',
      );
    }
    expect(gateway.calls.length).toBeLessThanOrEqual(7);
  });

  it('maps provider failures to structured, non-secret errors', async () => {
    const cases: Array<[TelegramUpdatesResult, string]> = [
      [{ ok: false, network: true }, 'provider_unavailable'],
      [{ ok: false, status: 409 }, 'provider_rejected'],
      [{ ok: false, status: 401 }, 'provider_rejected'],
      [{ ok: false, status: 403 }, 'provider_rejected'],
      [{ ok: false, status: 400 }, 'provider_rejected'],
      [{ ok: false, status: 429 }, 'provider_rejected'],
      [{ ok: false, status: 500 }, 'provider_unavailable'],
    ];
    for (const [result, code] of cases) {
      const gateway = new FakeGateway([result]);
      const time = clock(2_000);
      try {
        await verifyTelegramChatOwnership({
          challenge: CHALLENGE,
          gateway,
          now: time.now,
          sleep: time.sleep,
          deadlineMs: 10_000,
          pollIntervalMs: 2_000,
        });
        expect.unreachable('provider failure must reject verification');
      } catch (error) {
        expect(error).toBeInstanceOf(TelegramVerificationError);
        expect((error as TelegramVerificationError).code).toBe(code);
      }
    }
  });
});

describe('loadTelegramVerificationSettings', () => {
  it('applies safe default bounds and accepts complete overrides', () => {
    expect(
      loadTelegramVerificationSettings({ TELEGRAM_BOT_TOKEN: TOKEN }),
    ).toEqual({
      botToken: TOKEN,
      requestTimeoutMs: 10_000,
      deadlineMs: 60_000,
      pollIntervalMs: 2_000,
    });
    expect(
      loadTelegramVerificationSettings({
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_VERIFY_REQUEST_TIMEOUT_MS: '1000',
        TELEGRAM_VERIFY_TIMEOUT_MS: '5000',
        TELEGRAM_VERIFY_INTERVAL_MS: '250',
      }),
    ).toEqual({
      botToken: TOKEN,
      requestTimeoutMs: 1_000,
      deadlineMs: 5_000,
      pollIntervalMs: 250,
    });
  });

  it('rejects malformed secrets and bounds without echoing the token', () => {
    for (const token of [
      '',
      'no-colon',
      'has space:secret',
      'new\nline:secret',
    ]) {
      try {
        loadTelegramVerificationSettings({ TELEGRAM_BOT_TOKEN: token });
        expect.unreachable(`token ${JSON.stringify(token)} must fail`);
      } catch (error) {
        expect(error).toBeInstanceOf(TelegramVerificationConfigError);
        if (token !== '') {
          expect((error as Error).message).not.toContain(
            token.replace(/\n/gu, ''),
          );
        }
      }
    }
    for (const key of [
      'TELEGRAM_VERIFY_REQUEST_TIMEOUT_MS',
      'TELEGRAM_VERIFY_TIMEOUT_MS',
      'TELEGRAM_VERIFY_INTERVAL_MS',
    ]) {
      expect(() =>
        loadTelegramVerificationSettings({
          TELEGRAM_BOT_TOKEN: TOKEN,
          [key]: '0',
        }),
      ).toThrowError(TelegramVerificationConfigError);
    }
  });
});
