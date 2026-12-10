import type { SentMessageInfo } from 'nodemailer';
import type { SendMailOptions } from 'nodemailer/lib/mailer';
import nodemailer from 'nodemailer';
import {
  OutboxTransportError,
  type OutboxMessage,
  type OutboxTransport,
  type OutboxTransportErrorCode,
} from '@arkebraid/domain';
import {
  isVerifiedEmailAddress,
  type SmtpTransportConfig,
} from './email-config.js';
import {
  renderNotificationEmail,
  type RenderedEmail,
} from './email-templates.js';

/**
 * P5.3 SMTP adapter.
 *
 * The adapter sends exactly one message to the destination captured with the
 * verified binding. It never accepts a recipient from any other source, never
 * enables file/URL access, and treats provider acceptance of that single
 * mailbox as the only success condition.
 */

export interface SendMailTransporter {
  sendMail(options: SendMailOptions): Promise<SentMessageInfo>;
}

export type TransporterFactory = (
  config: SmtpTransportConfig,
) => SendMailTransporter;

export interface EmailTransportOptions {
  readonly config: SmtpTransportConfig;
  readonly createTransporter?: TransporterFactory;
}

export interface EmailTransportHandle {
  readonly transport: OutboxTransport;
  close(): Promise<void>;
}

/** Nodemailer settings: implicit TLS or STARTTLS, verified certificates, bounded waits. */
export function smtpTransporterSettings(
  config: SmtpTransportConfig,
): Record<string, unknown> {
  // Defense in depth: even a caller-supplied production config cannot turn on
  // protocol/content logging through the default transporter.
  const production = config.nodeEnv === 'production';
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTls,
    auth: { user: config.user, pass: config.password },
    connectionTimeout: config.connectionTimeoutMs,
    greetingTimeout: config.greetingTimeoutMs,
    socketTimeout: config.socketTimeoutMs,
    logger: production ? false : config.logger,
    debug: production ? false : config.debug,
    tls: { rejectUnauthorized: config.rejectUnauthorized },
    // Templates never read local files or remote URLs.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

function defaultTransporter(config: SmtpTransportConfig): SendMailTransporter {
  return nodemailer.createTransport(smtpTransporterSettings(config));
}

/** Extracts a comparable address from a string or structured address. */
function addressOf(value: unknown): string | null {
  if (typeof value === 'string') {
    const bracketed = /<([^<>@\s]+@[^<>\s]+)>/u.exec(value);
    return (bracketed?.[1] ?? value).trim().toLowerCase();
  }
  if (typeof value === 'object' && value !== null && 'address' in value) {
    const address = (value as { address?: unknown }).address;
    if (typeof address === 'string') return address.trim().toLowerCase();
  }
  return null;
}

function errorCodeFor(error: unknown): OutboxTransportErrorCode {
  const candidate = error as { code?: unknown; responseCode?: unknown };
  if (candidate.code === 'ETIMEDOUT' || candidate.code === 'ESOCKET')
    return 'transport_timeout';
  if (candidate.code === 'EAUTH') return 'transport_rejected';
  return 'transport_failed';
}

function sanitizedDetail(error: unknown): string {
  const candidate = error as { code?: unknown };
  if (typeof candidate.code === 'string') return candidate.code;
  return error instanceof Error ? error.name : 'unknown_error';
}

export function createEmailTransport(
  options: EmailTransportOptions,
): EmailTransportHandle {
  const config = options.config;
  const transporter =
    options.createTransporter?.(config) ?? defaultTransporter(config);

  const transport: OutboxTransport = {
    async send(message: OutboxMessage): Promise<void> {
      if (message.channel !== 'email') {
        throw new OutboxTransportError(
          'transport_rejected',
          'channel_mismatch',
        );
      }
      if (!isVerifiedEmailAddress(message.destination)) {
        throw new OutboxTransportError(
          'transport_failed',
          'invalid_captured_destination',
        );
      }

      let rendered: RenderedEmail;
      try {
        rendered = await renderNotificationEmail({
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

      const mailOptions: SendMailOptions = {
        from: { name: config.fromName, address: config.fromAddress },
        to: { address: message.destination },
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      };

      let info: SentMessageInfo;
      try {
        info = await transporter.sendMail(mailOptions);
      } catch (error) {
        throw new OutboxTransportError(
          errorCodeFor(error),
          `smtp_send_failed:${sanitizedDetail(error)}`,
        );
      }

      const accepted = (info.accepted ?? [])
        .map(addressOf)
        .filter((address): address is string => address !== null);
      const rejected = (info.rejected ?? []).filter(
        (address) => address !== null,
      );
      if (rejected.length > 0) {
        throw new OutboxTransportError(
          'transport_rejected',
          'provider_rejected_intended_recipient',
        );
      }
      if (accepted.length !== 1) {
        throw new OutboxTransportError(
          'transport_rejected',
          'expected_single_accepted_recipient',
        );
      }
      if (accepted[0] !== message.destination.trim().toLowerCase()) {
        throw new OutboxTransportError(
          'transport_rejected',
          'accepted_recipient_differs_from_captured_binding',
        );
      }
    },
  };

  let closed = false;
  return {
    transport,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await (transporter as { close?: () => void | Promise<void> }).close?.();
    },
  };
}
