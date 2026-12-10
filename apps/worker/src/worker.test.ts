import { describe, expect, it, vi } from 'vitest';
import { startWorker, type WorkerLogger } from './worker.js';

function createLogger(): { logger: WorkerLogger; messages: string[] } {
  const messages: string[] = [];
  return {
    logger: {
      info: (message) => messages.push(message),
      error: (message) => messages.push(message),
    },
    messages,
  };
}

describe('startWorker', () => {
  it('starts idle and reports running', () => {
    const { logger, messages } = createLogger();
    const worker = startWorker({
      logger,
      handleSignals: false,
      keepAlive: false,
    });

    expect(worker.running).toBe(true);
    expect(messages).toContain('worker started (lifecycle skeleton)');
  });

  it('stops idempotently, runs onStop once and clears the keep-alive timer', async () => {
    const { logger, messages } = createLogger();
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    let stopped = 0;
    const worker = startWorker({
      logger,
      handleSignals: false,
      keepAlive: true,
      onStop: () => {
        stopped += 1;
      },
    });

    const first = worker.stop();
    const second = worker.stop();

    expect(worker.running).toBe(false);
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(stopped).toBe(1);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(
      messages.filter(
        (message) => message === 'stop requested (lifecycle skeleton)',
      ),
    ).toHaveLength(1);
  });

  it('registers signal listeners, stops from a signal and removes both listeners', async () => {
    const { logger } = createLogger();
    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');
    let stopped = 0;

    const worker = startWorker({
      logger,
      handleSignals: true,
      keepAlive: true,
      onStop: () => {
        stopped += 1;
      },
    });

    expect(process.listenerCount('SIGINT')).toBe(sigintBefore + 1);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore + 1);

    const sigtermListener = process.listeners('SIGTERM').at(-1);
    expect(sigtermListener).toBeTypeOf('function');
    if (typeof sigtermListener === 'function') {
      sigtermListener('SIGTERM');
    }

    await worker.stop();

    expect(stopped).toBe(1);
    expect(worker.running).toBe(false);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
  });

  it('awaits asynchronous cleanup once before completing stop', async () => {
    const { logger } = createLogger();
    let release: (() => void) | undefined;
    let completed = false;
    const onStop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const worker = startWorker({
      logger,
      handleSignals: false,
      keepAlive: false,
      onStop,
    });
    const stopping = worker.stop().then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(completed).toBe(false);
    release?.();
    await stopping;
    expect(completed).toBe(true);
  });

  it('handles signal cleanup rejection with a generic error and nonzero exit status', async () => {
    const { logger, messages } = createLogger();
    const previousExitCode = process.exitCode;
    const worker = startWorker({
      logger,
      keepAlive: true,
      onStop: async () => {
        throw new Error('private cleanup details');
      },
    });
    try {
      const listener = process.listeners('SIGINT').at(-1);
      if (typeof listener === 'function') listener('SIGINT');
      await expect(worker.stop()).rejects.toThrow('private cleanup details');
      expect(process.exitCode).toBe(1);
      expect(messages).toContain('worker shutdown failed');
      expect(messages.join(' ')).not.toContain('private cleanup details');
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});
