import type { NotificationDeliveryPayload } from '@arkebraid/contracts';
import { createI18n, locales, type Locale } from '@arkebraid/i18n';

/**
 * P5.3 localized email rendering.
 *
 * The delivery row captures the recipient locale, template version and an
 * immutable payload snapshot. Rendering depends only on that captured data,
 * never on live project state, so every retry produces identical content.
 * Interpolated values are single-lined for plain text and HTML-escaped before
 * they enter either representation.
 */

export const EMAIL_TEMPLATE_VERSION = 1;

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

/** System-attributed reminders have no human requester line. */
const REMINDER_EVENTS = new Set<string>([
  'task_due_reminder',
  'question_unanswered_reminder',
  'task_review_pending_reminder',
  'task_progress_stale_reminder',
]);

function isReminderEvent(event: string): boolean {
  return REMINDER_EVENTS.has(event);
}

type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface RenderNotificationEmailInput {
  readonly locale: string;
  readonly templateVersion: number;
  readonly event: string;
  readonly projectId: string;
  readonly payload: NotificationDeliveryPayload | null;
  readonly appOrigin: string;
}

export class EmailTemplateError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'EmailTemplateError';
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

export function singleLine(value: string): string {
  return value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

/** Validates and normalizes the deployment origin used for protected links. */
export function normalizeAppOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new EmailTemplateError('invalid_app_origin');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new EmailTemplateError('invalid_app_origin_scheme');
  if (parsed.username !== '' || parsed.password !== '')
    throw new EmailTemplateError('invalid_app_origin_credentials');
  if (parsed.search !== '' || parsed.hash !== '')
    throw new EmailTemplateError('invalid_app_origin_query_or_fragment');
  return value.replace(/\/+$/u, '');
}

/** Builds a same-origin, fragment-only link; ids are validated before use. */
export function buildProtectedNotificationLink(
  appOrigin: string,
  projectId: string,
  event: string,
  payload: NotificationDeliveryPayload | null,
): string {
  const origin = normalizeAppOrigin(appOrigin);
  if (!uuidPattern.test(projectId))
    throw new EmailTemplateError('invalid_project_id');
  const taskId = payload?.taskId ?? null;
  const questionId = payload?.questionId ?? null;
  const taskFragment =
    taskId !== null && uuidPattern.test(taskId)
      ? `#projects/${projectId}/tasks/${taskId}`
      : null;
  const questionFragment =
    questionId !== null && uuidPattern.test(questionId)
      ? `#projects/${projectId}/questions/${questionId}`
      : null;

  // Match the inbox notificationHref priority: a task assignment and both
  // review events open their task; every question event opens its question
  // even when linked to a task. The other reference is only a defensive
  // fallback for a malformed snapshot.
  const taskScoped =
    event === 'task_assigned' ||
    event === 'task_review_requested' ||
    event === 'task_review_decided' ||
    event === 'task_due_reminder' ||
    event === 'task_review_pending_reminder' ||
    event === 'task_progress_stale_reminder';
  const preferred = taskScoped ? taskFragment : questionFragment;
  const fallback = taskScoped ? questionFragment : taskFragment;
  return `${origin}${preferred ?? fallback ?? '#inbox'}`;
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
  return `${t('notifications:email_task')} #${payload.taskNumber} ${singleLine(payload.taskTitle)}`;
}

/**
 * Renders one captured delivery. Throws EmailTemplateError for an unsupported
 * event or template version; the caller converts that into a transport error.
 */
export async function renderNotificationEmail(
  input: RenderNotificationEmailInput,
): Promise<RenderedEmail> {
  if (!NOTIFICATION_EVENTS.includes(input.event as NotificationEvent)) {
    throw new EmailTemplateError('unknown_notification_event');
  }
  if (input.templateVersion !== EMAIL_TEMPLATE_VERSION) {
    throw new EmailTemplateError('unsupported_email_template_version');
  }
  const locale = supportedLocale(input.locale);
  const t = await translator(locale);
  const title = t(`notifications:${input.event}`);
  const subject = t('notifications:email_subject', { title });
  const linkUrl = buildProtectedNotificationLink(
    input.appOrigin,
    input.projectId,
    input.event,
    input.payload,
  );
  const linkLabel = t('notifications:email_link');
  const security = t('notifications:email_security');

  const summary =
    input.payload === null
      ? title
      : t(`notifications:email_summary_${input.event}`, {
          actorName: singleLine(input.payload.actorName),
          projectName: singleLine(input.payload.projectName),
        });

  const detailLines: string[] = [];
  if (input.payload !== null) {
    detailLines.push(
      `${t('notifications:email_project')}: ${singleLine(input.payload.projectName)}`,
    );
    // A reminder is attributed to the system, never to a human author.
    if (!isReminderEvent(input.event)) {
      detailLines.push(
        `${t('notifications:email_requester')}: ${singleLine(input.payload.actorName)}`,
      );
    }
    const line = taskLine(t, input.payload);
    if (line !== null) detailLines.push(line);
  }

  const plainSections = [subject, '', summary];
  if (detailLines.length > 0) {
    plainSections.push('', ...detailLines);
  }
  plainSections.push('', `${linkLabel}: ${linkUrl}`, '', security);

  const htmlDetails = detailLines
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('\n');

  const html = `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(subject)}</title>
</head>
<body>
<h1>${escapeHtml(subject)}</h1>
<p>${escapeHtml(summary)}</p>
${htmlDetails}
<p><a href="${escapeHtml(linkUrl)}">${escapeHtml(linkLabel)}</a></p>
<p>${escapeHtml(security)}</p>
</body>
</html>
`;

  return { subject, text: plainSections.join('\n'), html };
}
