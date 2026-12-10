import type { OutboxEngineOptions } from '@arkebraid/domain';
import { describe, expect, it } from 'vitest';
import { startOutboxRunner } from './outbox-runner.js';

type OutboxDatabase = OutboxEngineOptions['database'];

function pendingDatabase(): OutboxDatabase {
  return {
    pool: {
      connect: () => new Promise(() => {}),
    },
  } as unknown as OutboxDatabase;
}

describe('startOutboxRunner', () => {
  it('stop() resolves within the deadline while a tick is pending', async () => {
    const errors: Array<Record<string, unknown>> = [];
    let stops = 0;
    const runner = startOutboxRunner({
      database: pendingDatabase(),
      transports: { email: { send: async () => {} } },
      intervalMs: 1_000_000,
      stopTimeoutMs: 5_000,
      logger: {
        info: () => {},
        error: (_message, fields) => errors.push(fields ?? {}),
      },
      onStop: () => {
        stops += 1;
      },
    });

    const started = Date.now();
    await runner.stop(25);

    expect(runner.running).toBe(false);
    expect(stops).toBe(1);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(errors).toContainEqual({ stop_timeout_ms: 25 });
  });

  it('stop() awaits an in-flight tick that settles before the deadline', async () => {
    let stops = 0;
    const runner = startOutboxRunner({
      database: {
        pool: {
          connect: () => Promise.reject(new Error('fixture database down')),
        },
      } as unknown as OutboxDatabase,
      transports: { email: { send: async () => {} } },
      intervalMs: 1_000_000,
      stopTimeoutMs: 5_000,
      onStop: () => {
        stops += 1;
      },
    });

    await runner.stop();

    expect(runner.running).toBe(false);
    expect(stops).toBe(1);
  });
});
