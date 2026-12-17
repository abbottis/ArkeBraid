import { pathToFileURL } from 'node:url';
import { notificationChannelSchema } from '@arkebraid/contracts';
import { createDatabase, type Database } from '@arkebraid/db';
import { attestNotificationBinding } from '@arkebraid/domain';
import { readPasswordInput, readPasswordLine } from '../auth/admin-cli.js';
import {
  createTelegramVerificationGateway,
  generateStartChallenge,
  loadTelegramVerificationSettings,
  TelegramVerificationError,
  verifyTelegramChatOwnership,
} from './telegram-verification.js';

const JSON_ERROR = (error: string): string =>
  `{"ok":false,"error":"${error}"}\n`;

async function runVerifyTelegram(): Promise<number> {
  const workspace = process.env.WORKSPACE_ID;
  const databaseUrl = process.env.DATABASE_URL?.trim();
  // The one-shot challenge is printed only to an interactive local terminal;
  // captured stdout/stderr pipelines must not receive it.
  if (!workspace || !databaseUrl || !process.stderr.isTTY) {
    process.stderr.write(JSON_ERROR('invalid_arguments'));
    return 1;
  }

  let challenge: string;
  let settings: ReturnType<typeof loadTelegramVerificationSettings>;
  try {
    settings = loadTelegramVerificationSettings(process.env);
    challenge = generateStartChallenge();
  } catch {
    process.stderr.write(JSON_ERROR('invalid_arguments'));
    return 1;
  }

  // Availability/progress is human-readable interactive-terminal output only;
  // captured stdout/stderr pipelines never receive the challenge or these
  // status lines, and non-interactive runs already exited above.
  process.stderr.write(
    'Telegram chat verification is available. Anchoring a fresh update offset…\n',
  );

  let matched: Awaited<ReturnType<typeof verifyTelegramChatOwnership>>;
  try {
    matched = await verifyTelegramChatOwnership({
      challenge,
      gateway: createTelegramVerificationGateway(settings),
      now: () => Date.now(),
      sleep: async (milliseconds) => {
        await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
      },
      deadlineMs: settings.deadlineMs,
      pollIntervalMs: settings.pollIntervalMs,
      onChallengeReady: () => {
        process.stderr.write(
          `Send exactly this command to your bot in a private chat:\n/start ${challenge}\nWaiting for the one-shot verification message…\n`,
        );
      },
    });
  } catch (error) {
    process.stderr.write(
      JSON_ERROR(
        error instanceof TelegramVerificationError
          ? error.code
          : 'operation_failed',
      ),
    );
    return 1;
  }

  let database: Database | undefined;
  let changed: boolean | undefined;
  try {
    database = createDatabase(databaseUrl);
    changed = await attestNotificationBinding(
      database.pool,
      workspace,
      'telegram',
      matched.chatId,
      process.env.PRINCIPAL_ID,
    );
  } catch {
    changed = undefined;
  } finally {
    try {
      await database?.close();
    } catch {
      changed = undefined;
    }
  }
  if (changed === undefined) {
    process.stderr.write(JSON_ERROR('operation_failed'));
    return 1;
  }
  process.stdout.write(`${JSON.stringify({ ok: true, changed })}\n`);
  return 0;
}

async function run(): Promise<number> {
  const [command, channelValue, ...extra] = process.argv.slice(2);
  if (command === 'verify-telegram') {
    if (channelValue !== undefined || extra.length) {
      process.stderr.write(JSON_ERROR('invalid_arguments'));
      return 1;
    }
    return runVerifyTelegram();
  }
  const channel = notificationChannelSchema.safeParse(channelValue);
  const workspace = process.env.WORKSPACE_ID;
  const databaseUrl = process.env.DATABASE_URL;
  if (
    (command !== 'bind-verified' && command !== 'unbind') ||
    !channel.success ||
    extra.length ||
    !workspace ||
    !databaseUrl?.trim() ||
    (command === 'bind-verified' && process.stdin.isTTY)
  ) {
    process.stderr.write('{"ok":false,"error":"invalid_arguments"}\n');
    return 1;
  }
  let database: Database | undefined;
  let changed: boolean | undefined;
  try {
    const destination =
      command === 'bind-verified'
        ? readPasswordLine(await readPasswordInput(process.stdin, 256))
        : null;
    database = createDatabase(databaseUrl);
    changed = await attestNotificationBinding(
      database.pool,
      workspace,
      channel.data,
      destination,
      process.env.PRINCIPAL_ID,
    );
  } catch {
    changed = undefined;
  } finally {
    try {
      await database?.close();
    } catch {
      changed = undefined;
    }
  }
  if (changed === undefined) {
    process.stderr.write('{"ok":false,"error":"operation_failed"}\n');
    return 1;
  }
  process.stdout.write(`${JSON.stringify({ ok: true, changed })}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await run();
