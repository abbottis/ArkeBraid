import { describe, expect, it } from 'vitest';
import type { NotificationDeliveryPayload } from '@arkebraid/contracts';
import type { OutboxMessage } from '@arkebraid/domain';
import type { Locale } from '@arkebraid/i18n';
import {
  renderTelegramNotification,
  TelegramTemplateError,
} from './telegram-templates.js';
import { EmailTemplateError } from './email-templates.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const questionId = '00000000-0000-4000-8000-000000000003';

function message(
  event: OutboxMessage['event'],
  payload: Partial<NotificationDeliveryPayload> = {},
  locale: Locale = 'en',
): OutboxMessage {
  return {
    deliveryId: 'delivery-1',
    notificationId: 'notification-1',
    workspaceId: '22222222-2222-4222-8222-222222222222',
    projectId,
    recipientPrincipalId: '33333333-3333-4333-8333-333333333333',
    channel: 'telegram',
    destination: '1234567890123456',
    locale,
    templateVersion: 1,
    event,
    createdAt: new Date('2026-05-01T00:00:00.000Z'),
    payload: {
      actorName: 'Owner & <admin>',
      projectName: 'Project "quoted" <em>',
      taskNumber: 7,
      taskTitle: '<script>alert("task")</script>',
      taskId,
      questionId: null,
      ...payload,
    } as NotificationDeliveryPayload,
  };
}

async function rendered(input: OutboxMessage): Promise<string> {
  const result = await renderTelegramNotification({
    locale: input.locale,
    templateVersion: input.templateVersion,
    event: input.event,
    projectId: input.projectId,
    payload: input.payload,
    appOrigin: 'https://app.example.com',
  });
  return result.text;
}

function linkFrom(text: string): string | null {
  const match = /<a href="([^"]+)">/u.exec(text);
  return match?.[1] ?? null;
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

describe('renderTelegramNotification', () => {
  it('renders escaped HTML with a protected task link and no previews', async () => {
    const text = await rendered(message('task_assigned'));
    expect(text).toContain('<b>A task was assigned to you</b>');
    expect(text).toContain('Owner &amp; &lt;admin&gt; assigned a task to you');
    expect(text).toContain('Project &quot;quoted&quot; &lt;em&gt;.');
    expect(text).toContain(
      'Task #7 &lt;script&gt;alert(&quot;task&quot;)&lt;/script&gt;',
    );
    expect(linkFrom(text)).toBe(
      `https://app.example.com#projects/${projectId}/tasks/${taskId}`,
    );
    expect(text).toContain(
      `<a href="https://app.example.com#projects/${projectId}/tasks/${taskId}">Open this notification in ArkeBraid</a>`,
    );
    expect(text).toContain('verified destination · do not reply');
    expect(text).not.toContain('<script>');
  });

  it('prefers the question link when both task and question ids exist', async () => {
    const text = await rendered(
      message('question_created', { taskId, questionId }),
    );
    expect(text).toContain('<b>A question was addressed to you</b>');
    expect(text).toContain(
      'Owner &amp; &lt;admin&gt; addressed a question to you',
    );
    expect(linkFrom(text)).toBe(
      `https://app.example.com#projects/${projectId}/questions/${questionId}`,
    );
    expect(text).not.toContain(`/tasks/${taskId}`);
  });

  it('falls back to the protected inbox for absent targets', async () => {
    const text = await rendered(
      message('task_assigned', {
        taskId: null,
        taskNumber: null,
        taskTitle: null,
        questionId: null,
      }),
    );
    expect(text).toContain('<b>A task was assigned to you</b>');
    expect(linkFrom(text)).toBe('https://app.example.com#inbox');
  });

  it('localises title, body and link labels', async () => {
    const german = await rendered(message('task_assigned', {}, 'de'));
    expect(german).toContain('<b>Dir wurde eine Aufgabe zugewiesen</b>');
    expect(german).toContain('Diese Benachrichtigung in ArkeBraid öffnen');

    const spanish = await rendered(message('question_created', {}, 'es'));
    expect(spanish).toContain('<b>Te han dirigido una pregunta</b>');
    expect(spanish).toContain('Abrir esta notificación en ArkeBraid');

    const french = await rendered(message('task_assigned', {}, 'fr'));
    expect(french).toContain('<b>Une tâche vous a été attribuée</b>');
    expect(french).toContain('Ouvrir cette notification dans ArkeBraid');
  });

  it('falls back to English for unsupported locales', async () => {
    const text = await rendered(message('task_assigned', {}, 'pt' as Locale));
    expect(text).toContain('<b>A task was assigned to you</b>');
    expect(text).toContain('Open this notification in ArkeBraid');
  });

  it('renders both review events as task links', async () => {
    for (const event of [
      'task_review_requested',
      'task_review_decided',
    ] as const) {
      const text = await rendered(message(event));
      expect(text).toContain('Open this notification in ArkeBraid');
      expect(linkFrom(text)).toBe(
        `https://app.example.com#projects/${projectId}/tasks/${taskId}`,
      );
    }
  });

  it('rejects foreign template versions and unknown events structurally', async () => {
    const foreign = await captureFailure(() =>
      rendered({ ...message('task_assigned'), templateVersion: 999 }),
    );
    expect(foreign).toBeInstanceOf(TelegramTemplateError);
    expect((foreign as TelegramTemplateError).code).toBe(
      'unsupported_telegram_template_version',
    );

    const unknown = await captureFailure(() =>
      rendered({
        ...message('task_assigned'),
        event: 'made_up_event',
      } as OutboxMessage),
    );
    expect(unknown).toBeInstanceOf(TelegramTemplateError);
    expect((unknown as TelegramTemplateError).code).toBe(
      'unknown_notification_event',
    );
  });

  it('propagates invalid protected-link identifiers as structured errors', async () => {
    const failure = await captureFailure(() =>
      rendered({
        ...message('question_created'),
        projectId: 'not-a-uuid',
      }),
    );
    expect(failure).toBeInstanceOf(EmailTemplateError);
    expect((failure as EmailTemplateError).code).toBe('invalid_project_id');
  });
});
