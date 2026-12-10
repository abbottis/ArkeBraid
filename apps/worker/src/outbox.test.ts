import { describe, expect, it } from 'vitest';
import {
  OutboxTransportError,
  OUTBOX_DEFAULT_BASE_BACKOFF_MS,
  OUTBOX_DEFAULT_MAX_BACKOFF_MS,
  outboxBackoffDelayMs,
} from '@arkebraid/domain';

describe('outbox retry backoff', () => {
  it('starts at the configured base delay', () => {
    expect(outboxBackoffDelayMs(1)).toBe(OUTBOX_DEFAULT_BASE_BACKOFF_MS);
    expect(outboxBackoffDelayMs(2)).toBe(60_000);
    expect(outboxBackoffDelayMs(3)).toBe(120_000);
  });

  it('never exceeds the twenty-four hour cap or drops below one millisecond', () => {
    expect(outboxBackoffDelayMs(13)).toBe(OUTBOX_DEFAULT_MAX_BACKOFF_MS);
    expect(outboxBackoffDelayMs(100)).toBe(OUTBOX_DEFAULT_MAX_BACKOFF_MS);
    expect(
      outboxBackoffDelayMs(1, OUTBOX_DEFAULT_BASE_BACKOFF_MS, 0),
    ).toBeGreaterThanOrEqual(1);
  });
});

describe('OutboxTransportError', () => {
  it('carries a bounded channel failure code without provider details', () => {
    const error = new OutboxTransportError('transport_timeout');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('transport_timeout');
    expect(String(error.message)).not.toContain('timeout=');
  });
});
