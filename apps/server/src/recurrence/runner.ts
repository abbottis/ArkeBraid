import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  runRecurrencePass,
  type RecurrencePassCursor,
} from '@arkebraid/domain';

/** One bounded pass per interval; a slow pass never overlaps itself. */
export const RECURRENCE_RUNNER_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Production recurrence scheduler. It reuses the existing authenticated server
 * lifecycle and the bounded domain pass: no listener, transport or extra
 * environment flag is introduced here. The pass reads the database clock and
 * only materialises the latest eligible slot per active series, so brief
 * overlapping runs during a rolling restart stay duplicate-safe.
 */
export const recurrenceRunner: FastifyPluginAsync<{
  pool: Database['pool'];
  intervalMs?: number;
  /** Test seam only; production reads the database clock. */
  now?: Date;
}> = async (app, { pool, intervalMs = RECURRENCE_RUNNER_INTERVAL_MS, now }) => {
  let cursor: RecurrencePassCursor | null = null;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closing = false;
  const shutdown = new AbortController();

  const tick = async (): Promise<void> => {
    const result = await runRecurrencePass(pool, {
      cursor,
      signal: shutdown.signal,
      ...(now === undefined ? {} : { now }),
    });
    cursor = result.cursor;
  };

  const start = (): Promise<void> => {
    if (closing) return Promise.resolve();
    if (active !== undefined) return active;
    active = tick()
      .catch(() => {
        // Match auth maintenance: never log query text, parameters or errors.
        app.log.warn(
          { event: 'recurrence_pass_failed' },
          'Recurrence pass failed',
        );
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
    // Stop scheduling and ask the pass to stop between candidates. Any
    // in-flight candidate transaction completes; no new pass starts after close.
    closing = true;
    shutdown.abort();
    if (timer !== undefined) clearInterval(timer);
    await active;
  });
};
