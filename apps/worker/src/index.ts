import { createDatabase } from '@arkebraid/db';
import type { OutboxTransport } from '@arkebraid/domain';
import { loadSmtpConfig } from './email-config.js';
import {
  createEmailTransport,
  type EmailTransportHandle,
} from './email-transport.js';
import { startWorkerHealth } from './health.js';
import { startOutboxRunner, type OutboxRunner } from './outbox-runner.js';
import { loadTelegramConfig } from './telegram-config.js';
import {
  createTelegramTransport,
  type TelegramTransportHandle,
} from './telegram-transport.js';
import { startWorker } from './worker.js';

const lifecycleLogger = {
  info: (message: string) => {
    process.stdout.write(`[arkebraid-worker] ${message}\n`);
  },
  error: (message: string) => {
    process.stderr.write(`[arkebraid-worker] ${message}\n`);
  },
};

async function main(): Promise<void> {
  const smtpConfig = loadSmtpConfig(process.env);
  const telegramConfig = loadTelegramConfig(process.env);

  // No channel configuration at all: preserve the P5.2 idle lifecycle exactly.
  if (smtpConfig === undefined && telegramConfig === undefined) {
    const health = await startWorkerHealth();
    try {
      startWorker({ onStop: () => health.close() });
    } catch {
      await health.close();
      throw new Error('Worker startup failed');
    }
    return;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl)
    throw new Error(
      'DATABASE_URL is required when a notification transport is configured',
    );

  const health = await startWorkerHealth({ scope: 'outbox_transport' });
  let email: EmailTransportHandle | undefined;
  let telegram: TelegramTransportHandle | undefined;
  let runner: OutboxRunner | undefined;
  const lifecycle = startWorker({
    logger: lifecycleLogger,
    onStop: async () => {
      await runner?.stop();
      await email?.close();
      await telegram?.close();
      await health.close();
    },
  });

  try {
    const transports: Partial<Record<'email' | 'telegram', OutboxTransport>> =
      {};
    if (smtpConfig !== undefined) {
      email = createEmailTransport({ config: smtpConfig });
      transports.email = email.transport;
    }
    if (telegramConfig !== undefined) {
      telegram = createTelegramTransport({ config: telegramConfig });
      transports.telegram = telegram.transport;
    }
    const database = createDatabase(databaseUrl);
    runner = startOutboxRunner({
      database,
      transports,
      logger: {
        info: (message, fields) =>
          lifecycleLogger.info(`${message} ${JSON.stringify(fields ?? {})}`),
        error: (message, fields) =>
          lifecycleLogger.error(`${message} ${JSON.stringify(fields ?? {})}`),
      },
      intervalMs: 5_000,
      onStop: () => database.close(),
    });
    const channels = [
      ...(email ? ['email'] : []),
      ...(telegram ? ['telegram'] : []),
    ].join(',');
    lifecycleLogger.info(
      `Notification transports registered (${channels}); outbox worker started`,
    );
  } catch {
    await runner?.stop();
    await email?.close();
    await telegram?.close();
    await health.close();
    await lifecycle.stop();
    throw new Error('Worker startup failed');
  }
}

void main().catch(() => {
  process.stderr.write('[arkebraid-worker] worker startup failed\n');
  process.exitCode = 1;
});
