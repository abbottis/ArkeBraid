import type { SentMessageInfo } from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import type { OutboxMessage } from '@arkebraid/domain';
import { OutboxTransportError } from '@arkebraid/domain';
import { loadSmtpConfig, type SmtpTransportConfig } from './email-config.js';
import {
  createEmailTransport,
  smtpTransporterSettings,
  type EmailTransportOptions,
  type SendMailTransporter,
} from './email-transport.js';

type MailOptions = Parameters<SendMailTransporter['sendMail']>[0];

const loadedConfig = loadSmtpConfig({
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'worker@example.com',
  SMTP_PASSWORD: 'not-a-real-secret',
  SMTP_FROM_ADDRESS: 'no-reply@example.com',
  APP_ORIGIN: 'https://app.example.com',
});
if (loadedConfig === undefined) throw new Error('fixture configuration failed');
const config: SmtpTransportConfig = loadedConfig;

const projectId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const questionId = '33333333-3333-4333-8333-333333333333';
const destination = 'owner@example.com';

function message(overrides: Partial<OutboxMessage> = {}): OutboxMessage {
  return {
    deliveryId: '44444444-4444-4444-8444-444444444444',
    notificationId: '55555555-5555-4555-8555-555555555555',
    workspaceId: '66666666-6666-4666-8666-666666666666',
    projectId,
    recipientPrincipalId: '77777777-7777-4777-8777-777777777777',
    channel: 'email',
    destination,
    locale: 'fr',
    templateVersion: 1,
    event: 'task_assigned',
    createdAt: new Date('2026-01-02T03:04:05Z'),
    payload: {
      projectName: '<b>ArkeBraid</b>',
      actorName: 'Eve <script>alert(1)</script>',
      taskId,
      taskNumber: 7,
      taskTitle: 'Review <img src=x onerror=alert(1)>',
      questionId,
    },
    ...overrides,
  };
}

function fixture(
  response: Partial<SentMessageInfo>,
  sendMail: (options: MailOptions) => Promise<SentMessageInfo> = () =>
    Promise.resolve({
      accepted: [],
      rejected: [],
      ...response,
    } as SentMessageInfo),
) {
  const sent: MailOptions[] = [];
  const send = vi.fn(async (options: MailOptions): Promise<SentMessageInfo> => {
    sent.push(options);
    return sendMail(options);
  });
  const close = vi.fn(async () => {});
  const transporter = { sendMail: send, close };
  const requiredConfig: SmtpTransportConfig = config;
  const options: EmailTransportOptions = {
    config: requiredConfig,
    createTransporter: () => transporter,
  };
  return { options, sent, send, close, handle: createEmailTransport(options) };
}

describe('SMTP outbox transport', () => {
  it('uses implicit TLS or STARTTLS with certificate verification, bounded waits and no file/URL access', () => {
    expect(smtpTransporterSettings(config)).toMatchObject({
      host: 'smtp.example.com',
      port: 587,
      secure: true,
      requireTLS: false,
      auth: { user: 'worker@example.com', pass: 'not-a-real-secret' },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      logger: false,
      debug: false,
      tls: { rejectUnauthorized: true },
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const starttls = loadSmtpConfig({
      ...smtpEnvironment(),
      SMTP_SECURE: 'false',
      SMTP_REQUIRE_TLS: 'true',
    });
    if (starttls === undefined) throw new Error('fixture configuration failed');
    expect(smtpTransporterSettings(starttls)).toMatchObject({
      secure: false,
      requireTLS: true,
      tls: { rejectUnauthorized: true },
    });
  });

  it('keeps protocol and content logging off for production even if a caller forces it', () => {
    const production = loadSmtpConfig({
      ...smtpEnvironment(),
      NODE_ENV: 'production',
      SMTP_DEBUG: 'true',
      SMTP_LOGGER: 'true',
    });
    if (production === undefined)
      throw new Error('fixture configuration failed');
    expect(production).toMatchObject({ debug: false, logger: false });
    expect(smtpTransporterSettings(production)).toMatchObject({
      debug: false,
      logger: false,
    });
    const forced: SmtpTransportConfig = {
      ...production,
      debug: true,
      logger: true,
    };
    expect(smtpTransporterSettings(forced)).toMatchObject({
      debug: false,
      logger: false,
    });
  });

  it('renders and sends one localized message addressed only to the captured recipient', async () => {
    const { handle, sent, close } = fixture({
      accepted: [destination],
      rejected: [],
    });
    await handle.transport.send(message());
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.from).toEqual({
      name: 'ArkeBraid',
      address: 'no-reply@example.com',
    });
    expect(mail.to).toEqual({ address: destination });
    expect(mail.subject).toContain('[ArkeBraid]');
    expect(mail.text).toContain('#projects');
    expect(mail.html).toContain('<html lang="fr">');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).not.toContain('<script>');
    await handle.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('treats only exact single-mailbox acceptance as success', async () => {
    const cases: Array<Partial<SentMessageInfo>> = [
      { accepted: ['other@example.com'], rejected: [] },
      { accepted: [], rejected: [destination] },
      { accepted: [destination, 'extra@example.com'], rejected: [] },
      { accepted: [], rejected: [] },
    ];
    for (const response of cases) {
      const { handle } = fixture(response);
      try {
        await handle.transport.send(message());
        expect.unreachable('expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(OutboxTransportError);
        expect((error as OutboxTransportError).code).toBe('transport_rejected');
      }
      await handle.close();
    }
  });

  it('maps timeout, authentication and generic failures without provider details', async () => {
    const cases: Array<[Error, string]> = [
      [
        Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
        'transport_timeout',
      ],
      [
        Object.assign(new Error('socket'), { code: 'ESOCKET' }),
        'transport_timeout',
      ],
      [
        Object.assign(new Error('auth'), { code: 'EAUTH' }),
        'transport_rejected',
      ],
      [
        Object.assign(new Error('dns'), { code: 'ENOTFOUND' }),
        'transport_failed',
      ],
      [new Error('unexpected'), 'transport_failed'],
    ];
    for (const [failure, code] of cases) {
      const { handle } = fixture({}, async () => {
        throw failure;
      });
      try {
        await handle.transport.send(message());
        expect.unreachable('expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(OutboxTransportError);
        const mapped = error as OutboxTransportError;
        expect(mapped.code).toBe(code);
        expect(mapped.message).toMatch(/^smtp_send_failed:(.*)$/);
        expect(mapped.message).not.toContain(failure.message);
      }
      await handle.close();
    }
  });

  it('refuses foreign channels, unverified destinations and unsupported payload versions', async () => {
    const foreign = fixture({ accepted: [destination], rejected: [] });
    await expect(
      foreign.handle.transport.send(message({ channel: 'telegram' as never })),
    ).rejects.toMatchObject({
      code: 'transport_rejected',
      message: /channel_mismatch/,
    });
    await foreign.handle.close();

    const unverified = fixture({ accepted: [destination], rejected: [] });
    await expect(
      unverified.handle.transport.send(
        message({ destination: 'plainaddress' }),
      ),
    ).rejects.toMatchObject({
      code: 'transport_failed',
      message: /invalid_captured_destination/,
    });
    await unverified.handle.close();

    const stale = fixture({ accepted: [destination], rejected: [] });
    await expect(
      stale.handle.transport.send(message({ templateVersion: 999 })),
    ).rejects.toMatchObject({
      code: 'transport_failed',
      message: /template_render_failed:unsupported_email_template_version/,
    });
    await stale.handle.close();
  });

  it('closes an injected provider exactly once', async () => {
    const { handle, close } = fixture({
      accepted: [destination],
      rejected: [],
    });
    await handle.close();
    await handle.close();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

function smtpEnvironment(): Record<string, string> {
  return {
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_USER: 'worker@example.com',
    SMTP_PASSWORD: 'not-a-real-secret',
    SMTP_FROM_ADDRESS: 'no-reply@example.com',
    APP_ORIGIN: 'https://app.example.com',
  };
}
