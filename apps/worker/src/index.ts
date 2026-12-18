import { randomUUID } from 'node:crypto';
import { createDatabase } from '@arkebraid/db';
import {
  OUTBOX_DEFAULT_LEASE_MS,
  type OutboxTransport,
} from '@arkebraid/domain';
import {
  EmailConfigError,
  loadSmtpConfig,
  type SmtpTransportConfig,
} from './email-config.js';
import {
  createEmailTransport,
  type EmailTransportHandle,
} from './email-transport.js';
import { startWorkerHealth } from './health.js';
import { startOutboxRunner, type OutboxRunner } from './outbox-runner.js';
import {
  TelegramConfigError,
  loadTelegramConfig,
  type TelegramTransportConfig,
} from './telegram-config.js';
import {
  createTelegramTransport,
  type TelegramTransportHandle,
} from './telegram-transport.js';
import { WebhookConfigError, loadWebhookConfig } from './webhook-config.js';
import { createWebhookTransport } from './webhook-transport.js';
import { startWebhookRunner, type WebhookRunner } from './webhook-runner.js';
import { startWorker, type WorkerLifecycle } from './worker.js';

const lifecycleLogger = {
  info: (message: string) => {
    process.stdout.write(`[arkebraid-worker] ${message}\n`);
  },
  error: (message: string) => {
    process.stderr.write(`[arkebraid-worker] ${message}\n`);
  },
};

/** Extra lease time above the worst-case provider call. */
const OUTBOX_DISPATCH_LEASE_MARGIN_MS = 10_000;
/** Extra shutdown wait above the worst-case provider call. */
const OUTBOX_STOP_TIMEOUT_MARGIN_MS = 10_000;

/**
 * Worst-case provider-call bound for the configured notification transports.
 * The dispatch lease and shutdown bound are derived from it so a slow bounded
 * call is never reclaimed mid-flight and graceful stop waits long enough.
 */
function notificationTransportBoundMs(
  smtp: SmtpTransportConfig | undefined,
  telegram: TelegramTransportConfig | undefined,
): number {
  const smtpMs =
    (smtp?.connectionTimeoutMs ?? 0) +
    (smtp?.greetingTimeoutMs ?? 0) +
    (smtp?.socketTimeoutMs ?? 0);
  return Math.max(smtpMs, telegram?.timeoutMs ?? 0);
}

function startupCode(error: unknown, stage: string): string {
  if (
    error instanceof EmailConfigError ||
    error instanceof TelegramConfigError ||
    error instanceof WebhookConfigError
  ) {
    return error.code;
  }
  return stage;
}

async function main(): Promise<void> {
  let stage = 'notification_configuration';
  let health: Awaited<ReturnType<typeof startWorkerHealth>> | undefined;
  let email: EmailTransportHandle | undefined;
  let telegram: TelegramTransportHandle | undefined;
  let outboxRunner: OutboxRunner | undefined;
  let webhookRunner: WebhookRunner | undefined;
  let database: ReturnType<typeof createDatabase> | undefined;
  let lifecycle: WorkerLifecycle | undefined;

  const closeResources = async () => {
    const stopped = await Promise.allSettled([
      outboxRunner?.stop(),
      webhookRunner?.stop(),
    ]);
    const closed = await Promise.allSettled([
      email?.close(),
      telegram?.close(),
      database?.close(),
      health?.close(),
    ]);
    if ([...stopped, ...closed].some((result) => result.status === 'rejected'))
      throw new Error('Worker resource cleanup failed');
  };

  try {
    const smtpConfig = loadSmtpConfig(process.env);
    const telegramConfig = loadTelegramConfig(process.env);
    const webhookConfig = loadWebhookConfig(process.env);
    const notificationsActive =
      smtpConfig !== undefined || telegramConfig !== undefined;
    const webhooksActive = webhookConfig !== undefined;
    const active = notificationsActive || webhooksActive;

    stage = 'health_listener';
    health = await startWorkerHealth(
      active ? { scope: 'outbox_transport' } : {},
    );
    stage = 'lifecycle';
    lifecycle = startWorker({
      logger: lifecycleLogger,
      onStop: closeResources,
    });
    if (!active) return;

    stage = 'database_configuration';
    database = createDatabase(process.env.DATABASE_URL?.trim() ?? '');

    // Notifications and webhooks are independent subsystems: either can run
    // without the other, and each idles when its configuration is absent.
    if (notificationsActive) {
      stage = 'smtp_transport';
      const transports: Partial<Record<'email' | 'telegram', OutboxTransport>> =
        {};
      if (smtpConfig !== undefined) {
        email = createEmailTransport({ config: smtpConfig });
        transports.email = email.transport;
      }
      stage = 'telegram_transport';
      if (telegramConfig !== undefined) {
        telegram = createTelegramTransport({ config: telegramConfig });
        transports.telegram = telegram.transport;
      }

      stage = 'outbox_runner';
      const transportBoundMs = notificationTransportBoundMs(
        smtpConfig,
        telegramConfig,
      );
      outboxRunner = startOutboxRunner({
        database,
        transports,
        logger: {
          info: (message, fields) =>
            lifecycleLogger.info(`${message} ${JSON.stringify(fields ?? {})}`),
          error: (message, fields) =>
            lifecycleLogger.error(`${message} ${JSON.stringify(fields ?? {})}`),
        },
        workerId: 'outbox-' + randomUUID(),
        intervalMs: 5_000,
        dispatchLeaseMs: Math.max(
          OUTBOX_DEFAULT_LEASE_MS,
          transportBoundMs + OUTBOX_DISPATCH_LEASE_MARGIN_MS,
        ),
        stopTimeoutMs: transportBoundMs + OUTBOX_STOP_TIMEOUT_MARGIN_MS,
      });
      lifecycleLogger.info(
        `Notification transports registered (${Object.keys(transports).join(',')}); outbox worker started`,
      );
    }

    if (webhooksActive && webhookConfig !== undefined) {
      stage = 'webhook_transport';
      const webhookTransport = createWebhookTransport({
        config: webhookConfig,
      });

      stage = 'webhook_runner';
      const webhookBoundMs = webhookConfig.timeoutMs;
      webhookRunner = startWebhookRunner({
        database,
        secretKey: webhookConfig.secretKey,
        transport: webhookTransport,
        logger: {
          info: (message, fields) =>
            lifecycleLogger.info(`${message} ${JSON.stringify(fields ?? {})}`),
          error: (message, fields) =>
            lifecycleLogger.error(`${message} ${JSON.stringify(fields ?? {})}`),
        },
        workerId: 'webhook-outbox-' + randomUUID(),
        intervalMs: 5_000,
        dispatchLeaseMs: Math.max(
          OUTBOX_DEFAULT_LEASE_MS,
          webhookBoundMs + OUTBOX_DISPATCH_LEASE_MARGIN_MS,
        ),
        stopTimeoutMs: webhookBoundMs + OUTBOX_STOP_TIMEOUT_MARGIN_MS,
      });
      lifecycleLogger.info(
        'Webhook transport registered; webhook worker started',
      );
    }
  } catch (error) {
    await (lifecycle?.stop() ?? closeResources()).catch(() => {
      lifecycleLogger.error('worker resource cleanup failed during startup');
    });
    lifecycleLogger.error(
      `worker startup failed (${startupCode(error, stage)})`,
    );
    process.exitCode = 1;
  }
}

void main();
