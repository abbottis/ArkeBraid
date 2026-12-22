import { useEffect, useState } from 'react';
import type { Locale } from '@arkebraid/i18n';
import { parseTaskInstant } from './taskInstant.js';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type ClockListener = (now: number) => void;

const listeners = new Set<ClockListener>();
let timer: ReturnType<typeof setTimeout> | null = null;

function documentVisible(): boolean {
  return (
    typeof document === 'undefined' || document.visibilityState === 'visible'
  );
}

function notify(): void {
  const now = Date.now();
  for (const listener of listeners) listener(now);
}

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

/**
 * A single timer serves every mounted claim-timing view. It fires on the next
 * minute boundary, so relative ages advance once a minute instead of on each
 * render, and it is dropped entirely while no claim is on screen.
 */
function scheduleMinuteTick(): void {
  if (timer !== null || listeners.size === 0) return;
  if (!documentVisible()) return;
  const delay = Math.max(0, MINUTE_MS - (Date.now() % MINUTE_MS));
  timer = setTimeout(() => {
    timer = null;
    notify();
    scheduleMinuteTick();
  }, delay);
}

function onVisibilityChange(): void {
  if (!documentVisible()) {
    clearTimer();
    return;
  }
  // Coming back to the tab must refresh immediately rather than waiting for the
  // next minute boundary.
  notify();
  scheduleMinuteTick();
}

export function subscribeClaimClock(listener: ClockListener): () => void {
  const first = listeners.size === 0;
  listeners.add(listener);
  if (first && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (first) scheduleMinuteTick();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

/**
 * Wall-clock time for claim ages. Mounted consumers re-render on minute
 * boundaries and on return to the visible tab; there is no per-card timer.
 */
export function useClaimTimingNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => subscribeClaimClock(setNow), []);
  return now;
}

/**
 * Elapsed time since a stored instant, phrased for `locale`.
 *
 * Returns null when the value is not an instant this app understands or lies in
 * the future (client clock skew). Callers render a neutral fallback rather than
 * a negative or misleading age.
 */
export function formatClaimElapsed(
  value: string,
  now: number,
  locale: Locale,
): string | null {
  const instant = parseTaskInstant(value);
  if (instant === null) return null;
  const elapsed = now - instant;
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (elapsed < MINUTE_MS) {
    const seconds = Math.floor(elapsed / SECOND_MS);
    return seconds <= 0
      ? formatter.format(0, 'second')
      : formatter.format(-seconds, 'second');
  }
  if (elapsed < HOUR_MS) {
    return formatter.format(-Math.floor(elapsed / MINUTE_MS), 'minute');
  }
  if (elapsed < DAY_MS) {
    return formatter.format(-Math.floor(elapsed / HOUR_MS), 'hour');
  }
  // Days stay numeric. `numeric: 'auto'` would render a calendar-relative word
  // such as "yesterday" for a one-day elapsed value, which does not describe
  // the elapsed duration and can point at the wrong calendar date.
  return new Intl.RelativeTimeFormat(locale, { numeric: 'always' }).format(
    -Math.floor(elapsed / DAY_MS),
    'day',
  );
}
