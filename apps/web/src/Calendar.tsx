import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  calendarListResponseSchema,
  type CalendarEntry,
} from '@arkebraid/contracts';
import { formatDateOnly, type Locale } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { preferredTimezone, todayInZone } from './Recurrence.js';
import { lifecycleKey, taskNumber } from './TaskHierarchy.js';
import type { PreferenceDraft } from './preferences.js';
import './calendar.css';

/**
 * Optional project calendar (WP13 slice).
 *
 * A read-only projection of existing authored days: a task's due date and an
 * active milestone's target date. Nothing here writes, schedules, notifies or
 * changes task state. Every entry stays a link back to its existing view, so
 * the calendar never becomes a second place where work lives.
 *
 * The visible range is one calendar month. Only the initial month comes from
 * the user's existing timezone; each authored DATE is then rendered by the
 * shared date-only formatter, so no timezone can shift a day.
 */

const PAGE_LIMIT = 50;

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

const isoDay = (date: Date): string =>
  `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

const utcDate = (year: number, monthIndex: number, day: number): Date => {
  // setUTCFullYear keeps years below 100 out of Date.UTC's 1900 offset.
  const instant = new Date(0);
  instant.setUTCFullYear(year, monthIndex, day);
  instant.setUTCHours(0, 0, 0, 0);
  return instant;
};

export const calendarMonthOf = (day: string): string => day.slice(0, 7);

export function shiftCalendarMonth(month: string, delta: number): string {
  const [year, index] = month.split('-').map(Number) as [number, number];
  const shifted = utcDate(year, index - 1 + delta, 1);
  return `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1)}`;
}

export function calendarMonthBounds(month: string): {
  from: string;
  to: string;
} {
  const [year, index] = month.split('-').map(Number) as [number, number];
  return {
    from: isoDay(utcDate(year, index - 1, 1)),
    to: isoDay(utcDate(year, index, 0)),
  };
}

/** A target is an authored day, never an instant: format it as a day only. */
function dateOnly(value: string, locale: Locale): string {
  try {
    return formatDateOnly(value, locale);
  } catch {
    return value;
  }
}

export function CalendarSection({
  api,
  projectId,
  draft,
  onOpenTask,
}: {
  api: ApiClient;
  projectId: string;
  draft: PreferenceDraft;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('calendar');
  const locale = draft.locale;
  const today = todayInZone(preferredTimezone(draft));
  const [month, setMonth] = useState(() => calendarMonthOf(today));
  const { from, to } = useMemo(() => calendarMonthBounds(month), [month]);
  const [page, setPage] = useState<{
    items: CalendarEntry[];
    nextCursor: string | null;
  } | null>(null);
  const [pending, setPending] = useState<'initial' | 'more' | null>('initial');
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'more') => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setPending(mode);
      setFailure(null);
      const query = new URLSearchParams({
        from_date: from,
        to_date: to,
        limit: String(PAGE_LIMIT),
      });
      const cursor = mode === 'more' ? page?.nextCursor : undefined;
      if (cursor) query.set('cursor', cursor);
      try {
        const result = await api.request(
          `/projects/${projectId}/calendar?${query}`,
          calendarListResponseSchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setPage((previous) => {
          if (mode === 'more' && previous) {
            // A calendar row is identified by kind plus id: a task and a
            // milestone may legally share a UUID, and neither may swallow the
            // other on a later page.
            const identity = (item: CalendarEntry) => `${item.kind}:${item.id}`;
            const seen = new Set(previous.items.map(identity));
            return {
              items: [
                ...previous.items,
                ...result.entries.filter((item) => !seen.has(identity(item))),
              ],
              nextCursor: result.next_cursor,
            };
          }
          return { items: result.entries, nextCursor: result.next_cursor };
        });
      } catch (caught: unknown) {
        if (aborted(caught) || controller.signal.aborted) return;
        if (
          caught instanceof ApiFailure &&
          [401, 403, 404].includes(caught.status)
        )
          setPage(null);
        setFailure(errorCode(caught));
      } finally {
        if (request.current === controller) {
          request.current = null;
          setPending(null);
        }
      }
    },
    [api, projectId, from, to, page?.nextCursor],
  );

  // A new range starts from an empty list: entries from the previous month are
  // never shown under a different range label.
  useEffect(() => {
    setPage(null);
    setFailure(null);
    void load('initial');
    return () => request.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, from, to]);

  const items = page?.items ?? [];
  const showEmpty = pending === null && failure === null && items.length === 0;

  return (
    <div className="calendar-view" data-testid="project-calendar">
      <div className="section-heading">
        <h2>{t('title')}</h2>
      </div>
      <p className="task-subtitle">{t('subtitle')}</p>
      <div
        className="calendar-nav"
        role="group"
        aria-label={t('title')}
        data-testid="calendar-nav"
      >
        <button
          type="button"
          className="button button-secondary"
          data-testid="calendar-previous"
          onClick={() => setMonth((current) => shiftCalendarMonth(current, -1))}
        >
          {t('previous')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="calendar-today"
          onClick={() => setMonth(calendarMonthOf(today))}
        >
          {t('today')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="calendar-next"
          onClick={() => setMonth((current) => shiftCalendarMonth(current, 1))}
        >
          {t('next')}
        </button>
      </div>
      <p
        className="calendar-range"
        data-testid="calendar-range"
        data-from={from}
        data-to={to}
        aria-live="polite"
      >
        {t('range', {
          from: dateOnly(from, locale),
          to: dateOnly(to, locale),
        })}
      </p>
      {failure !== null && (
        <div data-testid="calendar-error">
          <ErrorNotice
            code={failure}
            onRetry={() => {
              void load('initial');
            }}
          />
        </div>
      )}
      {pending === 'initial' && <Spinner />}
      {showEmpty && (
        <p className="task-subtitle" data-testid="calendar-empty">
          {t('empty')}
        </p>
      )}
      {items.length > 0 && (
        <CalendarEntries
          entries={items}
          locale={locale}
          projectId={projectId}
          onOpenTask={onOpenTask}
        />
      )}
      {page?.nextCursor && (
        <div className="load-more">
          <p className="task-subtitle" data-testid="calendar-truncated">
            {t('truncated')}
          </p>
          <button
            type="button"
            className="button button-secondary"
            data-testid="calendar-more"
            disabled={pending === 'more'}
            onClick={() => {
              void load('more');
            }}
          >
            {t('showMore')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Day-grouped compact list. Entries arrive in the server's ascending order
 * (day, milestone before task, id), so grouping preserves that order and a
 * row is identified by kind plus id because tasks and milestones are separate
 * tables that may legally share a UUID.
 */
export function CalendarEntries({
  entries,
  locale,
  projectId,
  onOpenTask,
}: {
  entries: CalendarEntry[];
  locale: Locale;
  projectId: string;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('calendar');
  const days = useMemo(() => {
    const grouped = new Map<string, CalendarEntry[]>();
    for (const entry of entries) {
      const bucket = grouped.get(entry.date);
      if (bucket) bucket.push(entry);
      else grouped.set(entry.date, [entry]);
    }
    return [...grouped.entries()];
  }, [entries]);
  return (
    <ul className="calendar-days" role="list" data-testid="calendar-days">
      {days.map(([day, dayEntries]) => (
        <li
          key={day}
          className="calendar-day"
          data-testid={`calendar-day-${day}`}
        >
          <h3 className="calendar-day-label">{dateOnly(day, locale)}</h3>
          <ul className="calendar-entries" role="list">
            {dayEntries.map((entry) =>
              entry.kind === 'task' ? (
                <li key={`task-${entry.id}`} className="calendar-entry">
                  <button
                    type="button"
                    className="calendar-entry-link"
                    data-testid={`calendar-task-${entry.id}`}
                    onClick={() => onOpenTask(entry.id)}
                  >
                    {t('taskEntry', {
                      title: entry.title,
                      number: taskNumber(locale, entry.number),
                    })}
                  </button>
                  <span className="calendar-entry-state">
                    {t(lifecycleKey[entry.lifecycle], { ns: 'tasks' })}
                  </span>
                </li>
              ) : (
                <li key={`milestone-${entry.id}`} className="calendar-entry">
                  <a
                    className="calendar-entry-link"
                    data-testid={`calendar-milestone-${entry.id}`}
                    href={`#projects/${projectId}/milestones/${entry.id}`}
                  >
                    {entry.title}
                  </a>
                  <span className="calendar-entry-kind">
                    {t('openMilestone')}
                  </span>
                </li>
              ),
            )}
          </ul>
        </li>
      ))}
    </ul>
  );
}
