import type { NotificationDeliveryPayload } from '@arkebraid/contracts';
import { createI18n, locales, type Locale } from '@arkebraid/i18n';
import {
  buildProtectedNotificationLink,
  escapeHtml,
  singleLine,
} from './email-templates.js';

/**
 * P5.4 localized Telegram rendering.
 *
 * Rendering depends only on the captured delivery snapshot (locale, template
 * version and immutable payload), never on live project state, so every retry
 * produces identical content. The output is short Telegram HTML: dynamic text
 * is escaped and previews are disabled by the transport. Links reuse the same
 * protected, fragment-only inbox targets as email.
 */

export const TELEGRAM_TEMPLATE_VERSION = 1;

const NOTIFICATION_EVENTS = [
  'question_created',
  'question_reopened',
  'question_reassigned',
  'question_answered',
  'task_assigned',
  'task_review_requested',
  'task_review_decided',
  'task_due_reminder',
  'question_unanswered_reminder',
  'task_review_pending_reminder',
  'task_progress_stale_reminder',
] as const;

type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Telegram sendMessage accepts at most 4096 characters of text. */
export const TELEGRAM_TEXT_MAX_BYTES = 4_096;

export interface RenderedTelegramMessage {
  readonly text: string;
}

export interface RenderTelegramNotificationInput {
  readonly locale: string;
  readonly templateVersion: number;
  readonly event: string;
  readonly projectId: string;
  readonly payload: NotificationDeliveryPayload | null;
  readonly appOrigin: string;
}

export class TelegramTemplateError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'TelegramTemplateError';
  }
}

interface Translator {
  (key: string, options?: Record<string, unknown>): string;
}

const translators = new Map<Locale, Promise<Translator>>();

function translator(locale: Locale): Promise<Translator> {
  let cached = translators.get(locale);
  if (cached === undefined) {
    cached = createI18n(locale).then((instance) => {
      const translate = instance.t.bind(instance) as unknown as (
        key: string,
        options?: Record<string, unknown>,
      ) => string;
      return (key: string, options?: Record<string, unknown>) =>
        translate(key, options);
    });
    translators.set(locale, cached);
  }
  return cached;
}

function supportedLocale(value: string): Locale {
  return (locales as readonly string[]).includes(value)
    ? (value as Locale)
    : 'en';
}

function taskLine(
  t: Translator,
  payload: NotificationDeliveryPayload,
): string | null {
  if (
    payload.taskId === null ||
    payload.taskNumber === null ||
    payload.taskTitle === null
  )
    return null;
  return `${t('notifications:telegram_task')} #${payload.taskNumber} ${singleLine(payload.taskTitle)}`;
}

/**
 * Renders one captured delivery. Throws TelegramTemplateError for an
 * unsupported event or template version; link/build errors are already safe.
 */
export async function renderTelegramNotification(
  input: RenderTelegramNotificationInput,
): Promise<RenderedTelegramMessage> {
  if (!NOTIFICATION_EVENTS.includes(input.event as NotificationEvent)) {
    throw new TelegramTemplateError('unknown_notification_event');
  }
  if (input.templateVersion !== TELEGRAM_TEMPLATE_VERSION) {
    throw new TelegramTemplateError('unsupported_telegram_template_version');
  }
  const locale = supportedLocale(input.locale);
  const t = await translator(locale);
  const title = t(`notifications:${input.event}`);
  const summary =
    input.payload === null
      ? title
      : t(`notifications:telegram_summary_${input.event}`, {
          actorName: singleLine(input.payload.actorName),
          projectName: singleLine(input.payload.projectName),
        });

  const lines = [`<b>${escapeHtml(title)}</b>`, escapeHtml(summary)];
  if (input.payload !== null) {
    const line = taskLine(t, input.payload);
    if (line !== null) lines.push(escapeHtml(line));
  }

  const linkUrl = buildProtectedNotificationLink(
    input.appOrigin,
    input.projectId,
    input.event,
    input.payload,
  );
  lines.push(
    `<a href="${escapeHtml(linkUrl)}">${escapeHtml(t('notifications:telegram_link'))}</a>`,
    escapeHtml(t('notifications:telegram_security')),
  );

  return { text: lines.join('\n') };
}
