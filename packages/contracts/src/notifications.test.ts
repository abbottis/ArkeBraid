import { describe, expect, it } from 'vitest';
import {
  notificationDeliveryItemSchema,
  notificationDeliveryListQuerySchema,
  notificationDeliveryListResponseSchema,
  notificationDeliveryPayloadSchema,
  notificationDeliveryRetryResponseSchema,
  notificationInboxHttpQuerySchema,
  notificationInboxQuerySchema,
  notificationItemSchema,
  notificationReminderEventSchema,
  notificationReminderItemSchema,
  notificationReminderListResponseSchema,
  notificationReminderReadResponseSchema,
  notificationListResponseSchema,
  notificationReadResponseSchema,
  notificationVerificationConfirmSchema,
  notificationVerificationStartResponseSchema,
  notificationVerificationStartSchema,
} from './index.js';

const deliveryId = 'dddddddd-0000-4000-8000-000000000001';
const notificationId = '77777777-1111-4111-8111-000000000001';
const item = {
  id: deliveryId,
  notification_id: notificationId,
  channel: 'email',
  state: 'failed',
  locale: 'de',
  template_version: 1,
  attempts: 3,
  created_at: '2026-11-25T19:00:00.000Z',
  last_attempt_at: '2026-11-25T19:01:00.000Z',
  next_attempt_at: '2026-11-25T19:02:00.000Z',
  sent_at: null,
  last_error_code: 'transport_timeout',
};

describe('notification delivery contracts', () => {
  it('accepts the explicit manual retry response without a body field', () => {
    const parsed = notificationDeliveryRetryResponseSchema.parse({
      delivery: item,
    });
    expect(parsed.delivery.state).toBe('failed');
    expect(
      notificationDeliveryRetryResponseSchema.safeParse({
        delivery: item,
        body: {},
      }).success,
    ).toBe(false);
  });

  it('defaults the ledger query to all states and bounded page size', () => {
    expect(notificationDeliveryListQuerySchema.parse({})).toEqual({
      limit: 100,
      state: 'all',
    });
    expect(
      notificationDeliveryListQuerySchema.safeParse({ state: 'unknown' })
        .success,
    ).toBe(false);
  });

  it('accepts strict HTTP decimal-text limit values for the ledger query', () => {
    expect(
      notificationDeliveryListQuerySchema.parse({
        limit: '1',
        state: 'failed',
      }),
    ).toEqual({ limit: 1, state: 'failed' });
    expect(notificationDeliveryListQuerySchema.parse({ limit: '100' })).toEqual(
      { limit: 100, state: 'all' },
    );
  });

  it('rejects ledger query limit values without coercion', () => {
    const invalid = [
      '0',
      '101',
      '01',
      '-1',
      '1.5',
      ' 5',
      '5 ',
      '',
      'true',
      'false',
      '1e2',
      'NaN',
    ];
    for (const limit of invalid) {
      expect(
        notificationDeliveryListQuerySchema.safeParse({ limit }).success,
      ).toBe(false);
    }
    for (const limit of [['5'], ['5', '6'], true, false, null]) {
      expect(
        notificationDeliveryListQuerySchema.safeParse({ limit }).success,
      ).toBe(false);
    }
  });

  it('exposes delivery state only, never a destination or message body', () => {
    const parsed = notificationDeliveryItemSchema.parse(item);
    expect(Object.keys(parsed).sort()).toEqual([
      'attempts',
      'channel',
      'created_at',
      'id',
      'last_attempt_at',
      'last_error_code',
      'locale',
      'next_attempt_at',
      'notification_id',
      'sent_at',
      'state',
      'template_version',
    ]);
    expect(
      notificationDeliveryItemSchema.safeParse({
        ...item,
        destination: 'a@example.test',
      }).success,
    ).toBe(false);
    expect(
      notificationDeliveryItemSchema.safeParse({ ...item, body: 'secret' })
        .success,
    ).toBe(false);
  });

  it('enumerates every durable delivery state', () => {
    for (const state of [
      'pending',
      'processing',
      'sent',
      'failed',
      'dead_letter',
    ]) {
      expect(
        notificationDeliveryItemSchema.safeParse({ ...item, state }).success,
      ).toBe(true);
    }
    expect(
      notificationDeliveryItemSchema.safeParse({ ...item, state: 'archived' })
        .success,
    ).toBe(false);
  });

  it('wraps ledger rows in the bounded response envelope', () => {
    const parsed = notificationDeliveryListResponseSchema.parse({
      deliveries: [item],
      returned: 1,
    });
    expect(parsed.returned).toBe(1);
    expect(
      notificationDeliveryListResponseSchema.safeParse({
        deliveries: [],
        returned: 0,
        limit: 101,
      }).success,
    ).toBe(false);
  });
});

describe('notification verification contracts', () => {
  it('accepts a nonblank email destination or Telegram chat id', () => {
    expect(
      notificationVerificationStartSchema.parse({
        destination: 'owner@example.test',
      }),
    ).toEqual({ destination: 'owner@example.test' });
    expect(
      notificationVerificationStartSchema.parse({
        destination: '-1001234567890',
      }),
    ).toEqual({ destination: '-1001234567890' });
    expect(
      notificationVerificationStartSchema.parse({
        destination: 'a'.repeat(254),
      }).destination,
    ).toBe('a'.repeat(254));
  });

  it.each([
    '',
    '   ',
    '\t\n',
    'a'.repeat(255),
    'bad\0destination',
    7,
    null,
    { destination: 'owner@example.test' },
  ])('rejects a blank or oversized destination %j', (destination) => {
    expect(
      notificationVerificationStartSchema.safeParse({ destination }).success,
    ).toBe(false);
  });

  it('rejects unexpected verification start fields', () => {
    expect(
      notificationVerificationStartSchema.safeParse({
        destination: 'owner@example.test',
        channel: 'email',
      }).success,
    ).toBe(false);
  });

  it('trims and bounds the verification code', () => {
    expect(
      notificationVerificationConfirmSchema.parse({ code: '  1234  ' }),
    ).toEqual({ code: '1234' });
    expect(
      notificationVerificationConfirmSchema.parse({ code: 'a'.repeat(32) })
        .code,
    ).toBe('a'.repeat(32));
  });

  it.each([
    '123',
    'a'.repeat(33),
    '',
    '    ',
    1234,
    null,
    { code: '1234', extra: true },
  ])('rejects a malformed verification code %j', (code) => {
    expect(
      notificationVerificationConfirmSchema.safeParse({ code }).success,
    ).toBe(false);
  });

  it('returns the channel and expiry of a started verification', () => {
    const started = {
      channel: 'telegram',
      expires_at: '2026-12-16T12:05:00.000Z',
    };
    expect(notificationVerificationStartResponseSchema.parse(started)).toEqual(
      started,
    );
    expect(
      notificationVerificationStartResponseSchema.safeParse({
        ...started,
        channel: 'sms',
      }).success,
    ).toBe(false);
    expect(
      notificationVerificationStartResponseSchema.safeParse({
        ...started,
        expires_at: 'not-a-date',
      }).success,
    ).toBe(false);
    expect(
      notificationVerificationStartResponseSchema.safeParse({
        channel: 'email',
      }).success,
    ).toBe(false);
  });
});

describe('human task-review notification projection', () => {
  const taskId = '22222222-2222-4222-8222-222222222222';
  const reviewItem = {
    id: notificationId,
    project_id: '11111111-1111-4111-8111-111111111111',
    project_name: 'Release',
    created_at: '2026-12-26T10:00:00.000Z',
    read_at: null,
    event: 'task_review_requested',
    task_id: taskId,
    question_id: null,
  };

  it('parses both review events as task-scoped items', () => {
    expect(notificationItemSchema.parse(reviewItem)).toEqual(reviewItem);
    expect(
      notificationItemSchema.parse({
        ...reviewItem,
        event: 'task_review_decided',
      }).event,
    ).toBe('task_review_decided');
    // A review event can never masquerade as a question event.
    expect(
      notificationItemSchema.safeParse({
        ...reviewItem,
        question_id: '33333333-3333-4333-8333-333333333333',
      }).success,
    ).toBe(false);
  });

  it('keeps the legacy inbox default and only projects review rows on opt-in', () => {
    expect(notificationInboxQuerySchema.parse({})).toEqual({
      limit: 25,
      state: 'all',
      review: false,
      reminders: false,
    });
    expect(notificationInboxHttpQuerySchema.parse({})).toEqual({
      state: 'all',
    });
    expect(notificationInboxHttpQuerySchema.parse({ review: 'true' })).toEqual({
      state: 'all',
      review: true,
    });
    expect(notificationInboxHttpQuerySchema.parse({ review: 'false' })).toEqual(
      { state: 'all', review: false },
    );
    expect(
      notificationInboxHttpQuerySchema.parse({ reminders: 'true' }),
    ).toEqual({ state: 'all', reminders: true });
    expect(
      notificationInboxHttpQuerySchema.safeParse({ reminders: 'yes' }).success,
    ).toBe(false);
    expect(
      notificationInboxHttpQuerySchema.safeParse({ review: 'yes' }).success,
    ).toBe(false);
  });

  it('keeps old response parsers closed and separate reminder projections opt-in', () => {
    const reminder = {
      ...reviewItem,
      event: 'task_due_reminder',
    };
    expect(notificationItemSchema.safeParse(reminder).success).toBe(false);
    expect(
      notificationListResponseSchema.safeParse({
        notifications: [reminder],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(false);
    expect(
      notificationReadResponseSchema.safeParse({ notification: reminder })
        .success,
    ).toBe(false);
    expect(notificationReminderItemSchema.parse(reminder).event).toBe(
      'task_due_reminder',
    );
    expect(
      notificationReminderListResponseSchema.parse({
        notifications: [reminder],
        returned: 1,
        next_cursor: null,
      }).returned,
    ).toBe(1);
    expect(
      notificationReminderReadResponseSchema.parse({ notification: reminder })
        .notification.event,
    ).toBe('task_due_reminder');
  });

  it('never accepts authored review content in a delivery payload', () => {
    const payload = {
      projectName: 'Release',
      actorName: 'Owner',
      taskId,
      taskNumber: 7,
      taskTitle: 'Ship it',
      questionId: null,
    };
    expect(notificationDeliveryPayloadSchema.parse(payload)).toEqual(payload);
    for (const authored of [
      { result: 'the submitted result' },
      { criterion_text: 'the acceptance criterion' },
      { reason: 'the reviewer reason' },
    ]) {
      expect(
        notificationDeliveryPayloadSchema.safeParse({ ...payload, ...authored })
          .success,
      ).toBe(false);
    }
  });
});

describe('WP10 reminder event contract', () => {
  const taskId = '22222222-2222-4222-8222-222222222222';
  const legacyItem = {
    id: notificationId,
    project_id: '11111111-1111-4111-8111-111111111111',
    project_name: 'Release',
    created_at: '2026-12-26T10:00:00.000Z',
    read_at: null,
    event: 'task_review_requested',
    task_id: taskId,
    question_id: null,
  };

  it('accepts exactly the four reminder events', () => {
    for (const event of [
      'task_due_reminder',
      'question_unanswered_reminder',
      'task_review_pending_reminder',
      'task_progress_stale_reminder',
    ]) {
      expect(notificationReminderEventSchema.parse(event)).toBe(event);
    }
    expect(
      notificationReminderEventSchema.safeParse('task_review_decided').success,
    ).toBe(false);
  });

  it('keeps the legacy item parser closed to reminder events', () => {
    // The default inbox projection and the strict legacy packet stay exactly
    // as before: a reminder row is never projected by notificationItemSchema.
    expect(notificationItemSchema.parse(legacyItem)).toEqual(legacyItem);
    expect(
      notificationItemSchema.safeParse({
        ...legacyItem,
        event: 'task_due_reminder',
      }).success,
    ).toBe(false);
    expect(
      notificationItemSchema.safeParse({
        ...legacyItem,
        event: 'question_unanswered_reminder',
      }).success,
    ).toBe(false);
  });

  it('keeps the delivery payload keys byte-identical for legacy surfaces', () => {
    expect(Object.keys(notificationDeliveryPayloadSchema.shape).sort()).toEqual(
      [
        'actorName',
        'projectName',
        'questionId',
        'taskId',
        'taskNumber',
        'taskTitle',
      ],
    );
  });
});
