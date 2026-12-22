import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeClaimClock } from './claimTiming.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('claim clock', () => {
  it('serves every consumer with one timer aligned to the minute boundary', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:30.000Z'));
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = subscribeClaimClock(first);
    const stopSecond = subscribeClaimClock(second);

    expect(vi.getTimerCount()).toBe(1);
    expect(first).not.toHaveBeenCalled();
    vi.advanceTimersToNextTimer();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    const tick = first.mock.calls[0]?.[0];
    expect(tick).toBe(Date.parse('2024-01-01T00:01:00.000Z'));

    stopFirst();
    vi.advanceTimersToNextTimer();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    stopSecond();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('restarts the shared timer for a later subscriber', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    const stop = subscribeClaimClock(vi.fn());
    stop();
    expect(vi.getTimerCount()).toBe(0);

    const listener = vi.fn();
    const restart = subscribeClaimClock(listener);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersToNextTimer();
    expect(listener).toHaveBeenCalledTimes(1);
    restart();
  });

  it('pauses while hidden and refreshes immediately on return to visible', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:30.000Z'));
    const handlers = new Set<() => void>();
    const documentStub = {
      visibilityState: 'visible',
      addEventListener: (_event: string, handler: () => void) => {
        handlers.add(handler);
      },
      removeEventListener: (_event: string, handler: () => void) => {
        handlers.delete(handler);
      },
    };
    vi.stubGlobal('document', documentStub);

    const listener = vi.fn();
    const stop = subscribeClaimClock(listener);
    expect(vi.getTimerCount()).toBe(1);

    documentStub.visibilityState = 'hidden';
    for (const handler of handlers) handler();
    expect(vi.getTimerCount()).toBe(0);
    expect(listener).not.toHaveBeenCalled();

    documentStub.visibilityState = 'visible';
    for (const handler of handlers) handler();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    stop();
    expect(handlers.size).toBe(0);
  });
});
