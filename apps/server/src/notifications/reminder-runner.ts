import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import { runReminderPass, type ReminderCursor } from '@arkebraid/domain';

/** One bounded pass per interval; a slow pass never overlaps itself. */
export const REMINDER_RUNNER_INTERVAL_MS = 15 * 60 * 1000;

export const reminderRunner: FastifyPluginAsync<{
  pool: Database['pool'];
  intervalMs?: number;
  /** Test seam only; production reads the database clock. */
  now?: Date;
}> = async (app, { pool, intervalMs = REMINDER_RUNNER_INTERVAL_MS, now }) => {
  let cursor: ReminderCursor | null = null;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const tick = async (): Promise<void> => {
    const result = await runReminderPass(pool, {
      cursor,
      ...(now === undefined ? {} : { now }),
    });
    cursor = result.cursor;
  };

  const start = (): Promise<void> => {
    if (active !== undefined) return active;
    active = tick()
      .catch((error: unknown) => {
        app.log.warn({ err: error }, 'reminder pass failed');
      })
      .finally(() => {
        active = undefined;
      });
    return active;
  };

  app.addHook('onListen', async () => {
    timer = setInterval(() => void start(), intervalMs);
    timer.unref();
    void start();
  });

  app.addHook('preClose', async () => {
    if (timer !== undefined) clearInterval(timer);
    // Join one bounded in-flight pass; no new pass is started after close.
    await active;
  });
};
