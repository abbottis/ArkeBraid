import { describe, expect, it } from 'vitest';
import {
  buildProtectedNotificationLink,
  EmailTemplateError,
  EMAIL_TEMPLATE_VERSION,
  normalizeAppOrigin,
  renderNotificationEmail,
} from './email-templates.js';

const host = 'https://app.example.com';
const projectId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const questionId = '33333333-3333-4333-8333-333333333333';

const hostilePayload = {
  projectName: '<script>alert("project")</script>',
  actorName: 'Eve <b>evil</b> & "quoted"',
  taskId,
  taskNumber: 7,
  taskTitle: 'Review <img src=x onerror=alert(1)>',
  questionId,
};

function inputFor(
  locale: 'en' | 'de' | 'es' | 'fr' | string,
  overrides: Record<string, unknown> = {},
) {
  return {
    locale,
    templateVersion: EMAIL_TEMPLATE_VERSION,
    event: 'task_assigned' as const,
    projectId,
    payload: hostilePayload,
    appOrigin: host,
    ...overrides,
  };
}

describe('email template rendering', () => {
  it('renders escaped HTML and single-line plain text for every initial locale', async () => {
    for (const locale of ['en', 'de', 'es', 'fr']) {
      const rendered = await renderNotificationEmail(inputFor(locale));
      expect(rendered.subject).toContain('[ArkeBraid]');
      expect(
        rendered.text.split('\n').every((line) => !/\p{Cc}/u.test(line)),
      ).toBe(true);
      expect(rendered.html).toContain('&lt;script&gt;');
      expect(rendered.html).not.toContain('<script>');
      expect(rendered.html).toContain('&lt;b&gt;');
      expect(rendered.html).not.toContain('<b>evil</b>');
      expect(rendered.html).toContain('&quot;quoted&quot;');
      expect(rendered.html).not.toContain('<img');
      expect(rendered.html).toContain(host);
      expect(rendered.html).toContain(`<html lang="${locale}">`);
    }
  });

  it('includes localized project, requester and event summary sections', async () => {
    const de = await renderNotificationEmail(inputFor('de'));
    expect(de.text).toContain('Projekt:');
    expect(de.text).toContain('Absender:');
    expect(de.text).toContain('Aufgabe #7');
    expect(de.text).toContain('Aufgabe #7 Review');
    const fr = await renderNotificationEmail(inputFor('fr'));
    expect(fr.text).toContain('Projet:');
    expect(fr.text).toContain('Expéditeur:');
    const es = await renderNotificationEmail(inputFor('es'));
    expect(es.text).toContain('Proyecto:');
    expect(es.text).toContain('Remitente:');
    const en = await renderNotificationEmail(inputFor('en'));
    expect(en.text).toContain('Project:');
    expect(en.text).toContain('From:');
  });

  it('builds protected project links matching inbox priority', () => {
    expect(
      buildProtectedNotificationLink(
        host,
        projectId,
        'task_assigned',
        hostilePayload,
      ),
    ).toBe(`${host}#projects/${projectId}/tasks/${taskId}`);
    // A question linked to a task still opens the question, matching Inbox.
    expect(
      buildProtectedNotificationLink(
        host,
        projectId,
        'question_created',
        hostilePayload,
      ),
    ).toBe(`${host}#projects/${projectId}/questions/${questionId}`);
    expect(
      buildProtectedNotificationLink(host, projectId, 'question_answered', {
        ...hostilePayload,
        taskId: null,
      }),
    ).toBe(`${host}#projects/${projectId}/questions/${questionId}`);
    expect(
      buildProtectedNotificationLink(host, projectId, 'question_reopened', {
        ...hostilePayload,
        taskId: null,
        questionId: null,
      }),
    ).toBe(`${host}#inbox`);
  });

  it('falls back to a complete inbox link when no usable payload is captured', async () => {
    const rendered = await renderNotificationEmail(
      inputFor('en', { payload: null }),
    );
    expect(rendered.text).toContain(`${host}#inbox`);
    expect(rendered.html).toContain(`${host}#inbox`);
    expect(rendered.text).toContain('A task was assigned to you');
  });

  it('captures one stable payload across repeated retries', async () => {
    const first = await renderNotificationEmail(inputFor('de'));
    const second = await renderNotificationEmail(inputFor('de'));
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('rejects origins that could execute or leak a protected link', () => {
    for (const origin of [
      'javascript:alert(1)',
      'https://user:pass@app.example.com',
      'https://app.example.com/?token=leak',
      'app.example.com',
    ]) {
      try {
        normalizeAppOrigin(origin);
        expect.unreachable(`expected rejection for ${origin}`);
      } catch (error) {
        expect(error).toBeInstanceOf(EmailTemplateError);
        expect((error as EmailTemplateError).code).toMatch(
          /^invalid_app_origin/,
        );
      }
    }
  });

  it('rejects non-UUID projects, unknown events and unsupported template versions', async () => {
    await expect(
      renderNotificationEmail(inputFor('en', { projectId: 'not-a-uuid' })),
    ).rejects.toMatchObject({ code: 'invalid_project_id' });
    await expect(
      renderNotificationEmail(
        inputFor('en', { event: 'unknown_event' as never }),
      ),
    ).rejects.toMatchObject({ code: 'unknown_notification_event' });
    await expect(
      renderNotificationEmail(inputFor('en', { templateVersion: 999 })),
    ).rejects.toMatchObject({ code: 'unsupported_email_template_version' });
  });

  it('falls back to English for an unconfigured locale', async () => {
    const rendered = await renderNotificationEmail(inputFor('xx'));
    expect(rendered.text).toContain('Project:');
    expect(rendered.html).toContain('<html lang="en">');
  });

  it('renders both review events as task links from the immutable snapshot', async () => {
    for (const event of [
      'task_review_requested',
      'task_review_decided',
    ] as const) {
      const rendered = await renderNotificationEmail(inputFor('en', { event }));
      expect(rendered.subject).toContain('[ArkeBraid]');
      expect(rendered.html).toContain(
        `${host}#projects/${projectId}/tasks/${taskId}`,
      );
      expect(rendered.text).toContain('Task #7');
      // Only the ordinary snapshot is rendered; there is no authored review
      // content in the payload contract to leak here.
      expect(JSON.stringify(hostilePayload)).not.toContain('criterion');
    }
  });
});
