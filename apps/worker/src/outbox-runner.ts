import {
  processOutboxOnce,
  type OutboxEngineOptions,
  type OutboxOutcome,
} from '@arkebraid/domain';
import type { OutboxTransport } from '@arkebraid/domain';

/**
 * Production boundary for the P5.2 worker loop.
 *
 * A real deployment registers SMTP/Telegram adapters here only when their
 * secure configuration exists. With an empty registry every eligible job is
 * durably scheduled or failed, never sent. The loop keeps provider calls
 * outside PostgreSQL transactions because processOutboxOnce commits its claim
 * before calling a transport.
 */
export interface OutboxRunnerOptions extends OutboxEngineOptions {
  readonly intervalMs?: number;
  /** Invoked once after the in-flight tick settles during shutdown. */
  readonly onStop?: () => void | Promise<void>;
}

export interface OutboxRunner {
  readonly running: boolean;
  stop(): Promise<void>;
}

export function startOutboxRunner(
  options: OutboxRunnerOptions,
  onTick?: (outcome: OutboxOutcome) => void,
): OutboxRunner {
  let running = true;
  let inFlight: Promise<void> | null = null;
  const intervalMs = Math.max(250, options.intervalMs ?? 5_000);
  const logger = options.logger;

  const tick = async (): Promise<void> => {
    if (!running) return;
    inFlight = processOutboxOnce(options)
      .then((outcome) => onTick?.(outcome))
      .catch((error: unknown) => {
        logger?.error('outbox_worker_error', {
          error_code:
            error instanceof Error ? error.name : 'unknown_worker_error',
        });
      })
      .finally(() => {
        inFlight = null;
      });
    await inFlight;
  };

  const timer = setInterval(() => {
    if (inFlight !== null || !running) return;
    void tick();
  }, intervalMs);
  timer.unref?.();

  void tick();
  return {
    get running() {
      return running;
    },
    async stop(): Promise<void> {
      if (!running) return;
      running = false;
      clearInterval(timer);
      await (inFlight ?? Promise.resolve()).catch(() => {});
      await options.onStop?.();
    },
  };
}

export type { OutboxTransport };
