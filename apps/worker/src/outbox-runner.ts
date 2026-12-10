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
export const OUTBOX_DEFAULT_STOP_TIMEOUT_MS = 30_000;

export interface OutboxRunnerOptions extends OutboxEngineOptions {
  readonly intervalMs?: number;
  /**
   * Upper bound for awaiting an in-flight tick during shutdown. When the
   * bound elapses the runner returns and the deployment's stop grace is the
   * remaining hard limit. Defaults to
   * {@link OUTBOX_DEFAULT_STOP_TIMEOUT_MS}.
   */
  readonly stopTimeoutMs?: number;
  /** Invoked once after the in-flight tick settles or the stop bound elapses. */
  readonly onStop?: () => void | Promise<void>;
}

export interface OutboxRunner {
  readonly running: boolean;
  stop(timeoutMs?: number): Promise<void>;
}

export function startOutboxRunner(
  options: OutboxRunnerOptions,
  onTick?: (outcome: OutboxOutcome) => void,
): OutboxRunner {
  let running = true;
  let inFlight: Promise<void> | null = null;
  let stopPromise: Promise<void> | undefined;
  const stop = new AbortController();
  const intervalMs = Math.max(250, options.intervalMs ?? 5_000);
  const stopTimeoutMs = Math.max(
    1,
    options.stopTimeoutMs ?? OUTBOX_DEFAULT_STOP_TIMEOUT_MS,
  );
  const logger = options.logger;

  const tick = async (): Promise<void> => {
    if (!running) return;
    inFlight = processOutboxOnce({ ...options, stopSignal: stop.signal })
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
    stop(timeoutMs?: number): Promise<void> {
      if (stopPromise) return stopPromise;
      running = false;
      stop.abort();
      clearInterval(timer);
      const bound = Math.max(1, timeoutMs ?? stopTimeoutMs);
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        stopTimer = setTimeout(() => {
          logger?.error('outbox_stop_timed_out', { stop_timeout_ms: bound });
          resolve();
        }, bound);
        stopTimer.unref?.();
      });
      stopPromise = Promise.race([
        (inFlight ?? Promise.resolve()).catch(() => {}),
        timeout,
      ]).then(() => {
        if (stopTimer !== undefined) clearTimeout(stopTimer);
        return options.onStop?.();
      });
      return stopPromise;
    },
  };
}

export type { OutboxTransport };
