import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  savedViewListResponseSchema,
  timelineListResponseSchema,
  type SavedView,
  type TimelineEntry,
} from '@arkebraid/contracts';
import { formatDateOnly, type Locale } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { preferredTimezone, todayInZone } from './Recurrence.js';
import {
  calendarMonthBounds,
  calendarMonthOf,
  shiftCalendarMonth,
} from './Calendar.js';
import { lifecycleKey, taskNumber } from './TaskHierarchy.js';
import type { PreferenceDraft } from './preferences.js';
import './calendar.css';

/**
 * Optional project timeline (WP15 slice).
 *
 * A read-only chronological projection of the same authored days the calendar
 * already reads: a task's due date and an active milestone's target date. It
 * adds two things the calendar does not: a single ascending date axis, and a
 * bounded indication of same-project dependency links between the tasks on the
 * current page. Nothing here writes, schedules, notifies or changes task state,
 * and nothing here invents a span, duration, priority or readiness rule.
 *
 * The optional lifecycle filter reuses the existing task lifecycle vocabulary,
 * and a compatible saved view may pre-fill it. A saved view whose other filters
 * the timeline cannot honor is reported explicitly instead of being applied
 * partially. No view preference is ever written.
 */

const PAGE_LIMIT = 50;

const LIFECYCLES = Object.keys(lifecycleKey) as (keyof typeof lifecycleKey)[];

/**
 * A saved view is applicable only when every filter it stores is one the
 * timeline can express. Presentation is deliberately ignored: the timeline has
 * its own layout and writes no preference.
 */
export function viewLifecycle(view: SavedView):
  | { compatible: true; lifecycle: SavedView['filters']['lifecycle'] }
  | {
      compatible: false;
    } {
  const { assignee, trashed, label_ids, triage_bucket } = view.filters;
  if (
    assignee !== null ||
    trashed !== false ||
    label_ids.length > 0 ||
    triage_bucket !== null
  )
    return { compatible: false };
  return { compatible: true, lifecycle: view.filters.lifecycle };
}

/** A target is an authored day, never an instant: format it as a day only. */
function dateOnly(value: string, locale: Locale): string {
  try {
    return formatDateOnly(value, locale);
  } catch {
    return value;
  }
}

export function TimelineSection({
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
  const { t } = useTranslation('timeline');
  const locale = draft.locale;
  const today = todayInZone(preferredTimezone(draft));
  const [month, setMonth] = useState(() => calendarMonthOf(today));
  const { from, to } = useMemo(() => calendarMonthBounds(month), [month]);
  const [lifecycle, setLifecycle] = useState('');
  const [views, setViews] = useState<SavedView[]>([]);
  const [viewId, setViewId] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [page, setPage] = useState<{
    items: TimelineEntry[];
    nextCursor: string | null;
    hasUndated: boolean;
    incomplete: boolean;
  } | null>(null);
  const [pending, setPending] = useState<'initial' | 'more' | null>('initial');
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  // Saved views are read only here: the timeline never writes a preference.
  useEffect(() => {
    const controller = new AbortController();
    void api
      .request(
        `/projects/${projectId}/saved-views`,
        savedViewListResponseSchema,
        { signal: controller.signal },
      )
      .then((result) => {
        if (!controller.signal.aborted) setViews(result.views);
      })
      .catch(() => {
        /* A saved-view list failure must not break the timeline itself. */
      });
    return () => controller.abort();
  }, [api, projectId]);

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
      if (lifecycle) query.set('lifecycle', lifecycle);
      const cursor = mode === 'more' ? page?.nextCursor : undefined;
      if (cursor) query.set('cursor', cursor);
      try {
        const result = await api.request(
          `/projects/${projectId}/timeline?${query}`,
          timelineListResponseSchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setPage((previous) => {
          if (mode === 'more' && previous) {
            // A row is identified by kind plus id: a task and a milestone may
            // legally share a UUID, and neither may swallow the other.
            const identity = (item: TimelineEntry) => `${item.kind}:${item.id}`;
            const seen = new Set(previous.items.map(identity));
            return {
              items: [
                ...previous.items,
                ...result.entries.filter((item) => !seen.has(identity(item))),
              ],
              nextCursor: result.next_cursor,
              hasUndated: previous.hasUndated || result.has_undated_tasks,
              // An appended page can only add uncertainty: an earlier page's
              // clipped or off-page hint is never cleared by a later response
              // that happened to be complete on its own.
              incomplete: previous.incomplete || result.dependencies_incomplete,
            };
          }
          return {
            items: result.entries,
            nextCursor: result.next_cursor,
            hasUndated: result.has_undated_tasks,
            incomplete: result.dependencies_incomplete,
          };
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
    [api, projectId, from, to, lifecycle, page?.nextCursor],
  );

  // A new range or filter starts from an empty list: entries from the previous
  // selection are never shown under a different range or filter label.
  useEffect(() => {
    setPage(null);
    setFailure(null);
    void load('initial');
    return () => request.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, from, to, lifecycle]);

  const items = useMemo(() => page?.items ?? [], [page?.items]);
  const showEmpty = pending === null && failure === null && items.length === 0;
  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items)
      if (item.kind === 'task') map.set(item.id, item.title);
    return map;
  }, [items]);

  const chooseView = (id: string) => {
    setViewId(id);
    if (!id) {
      setUnsupported(false);
      return;
    }
    const view = views.find((candidate) => candidate.id === id);
    if (!view) return;
    const resolved = viewLifecycle(view);
    if (!resolved.compatible) {
      setUnsupported(true);
      return;
    }
    setUnsupported(false);
    setLifecycle(resolved.lifecycle ?? '');
  };

  return (
    <div className="timeline-view" data-testid="project-timeline">
      <div className="section-heading">
        <h2>{t('title')}</h2>
      </div>
      <p className="task-subtitle">{t('subtitle')}</p>
      <div
        className="calendar-nav"
        role="group"
        aria-label={t('title')}
        data-testid="timeline-nav"
      >
        <button
          type="button"
          className="button button-secondary"
          data-testid="timeline-previous"
          onClick={() => setMonth((current) => shiftCalendarMonth(current, -1))}
        >
          {t('previous')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="timeline-today"
          onClick={() => setMonth(calendarMonthOf(today))}
        >
          {t('today')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="timeline-next"
          onClick={() => setMonth((current) => shiftCalendarMonth(current, 1))}
        >
          {t('next')}
        </button>
      </div>
      <p
        className="calendar-range"
        data-testid="timeline-range"
        data-from={from}
        data-to={to}
        aria-live="polite"
      >
        {t('range', {
          from: dateOnly(from, locale),
          to: dateOnly(to, locale),
        })}
      </p>
      <div className="timeline-filters">
        <label htmlFor="timeline-lifecycle">{t('lifecycleFilter')}</label>
        <select
          id="timeline-lifecycle"
          data-testid="timeline-lifecycle"
          value={lifecycle}
          onChange={(event) => {
            setViewId('');
            setUnsupported(false);
            setLifecycle(event.target.value);
          }}
        >
          <option value="">{t('lifecycleAll')}</option>
          {LIFECYCLES.map((value) => (
            <option key={value} value={value}>
              {t(lifecycleKey[value], { ns: 'tasks' })}
            </option>
          ))}
        </select>
        <label htmlFor="timeline-saved-view">{t('savedView')}</label>
        <select
          id="timeline-saved-view"
          data-testid="timeline-saved-view"
          value={viewId}
          onChange={(event) => {
            chooseView(event.target.value);
          }}
        >
          <option value="">{t('savedViewAll')}</option>
          {views.map((view) => (
            <option key={view.id} value={view.id}>
              {view.name}
            </option>
          ))}
        </select>
      </div>
      {unsupported && (
        <p
          className="timeline-unsupported"
          role="status"
          data-testid="timeline-unsupported-view"
        >
          {t('unsupportedView')}
        </p>
      )}
      {page?.hasUndated && (
        <p className="task-subtitle" data-testid="timeline-undated">
          {t('undated')}
        </p>
      )}
      {page?.incomplete && (
        <p
          className="task-subtitle"
          data-testid="timeline-dependencies-incomplete"
        >
          {t('dependenciesIncomplete')}
        </p>
      )}
      {failure !== null && (
        <div data-testid="timeline-error">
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
        <p className="task-subtitle" data-testid="timeline-empty">
          {t('empty')}
        </p>
      )}
      {items.length > 0 && (
        <TimelineEntries
          entries={items}
          titles={titles}
          locale={locale}
          projectId={projectId}
          onOpenTask={onOpenTask}
        />
      )}
      {page?.nextCursor && (
        <div className="load-more">
          <p className="task-subtitle" data-testid="timeline-truncated">
            {t('truncated')}
          </p>
          <button
            type="button"
            className="button button-secondary"
            data-testid="timeline-more"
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
 * Chronological, day-grouped list. Entries arrive in the server's ascending
 * order (day, milestone before task, id), so grouping preserves that order and
 * a row is identified by kind plus id because tasks and milestones are separate
 * tables that may legally share a UUID. Every row is a real button or link, so
 * the list is reachable by keyboard and by touch without a pointer-only affordance.
 */
export function TimelineEntries({
  entries,
  titles,
  locale,
  projectId,
  onOpenTask,
}: {
  entries: TimelineEntry[];
  titles: Map<string, string>;
  locale: Locale;
  projectId: string;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('timeline');
  const days = useMemo(() => {
    const grouped = new Map<string, TimelineEntry[]>();
    for (const entry of entries) {
      const bucket = grouped.get(entry.date);
      if (bucket) bucket.push(entry);
      else grouped.set(entry.date, [entry]);
    }
    return [...grouped.entries()];
  }, [entries]);
  return (
    <ul
      className="calendar-days timeline-days"
      role="list"
      data-testid="timeline-days"
    >
      {days.map(([day, dayEntries]) => (
        <li
          key={day}
          className="calendar-day"
          data-testid={`timeline-day-${day}`}
        >
          <h3 className="calendar-day-label">{dateOnly(day, locale)}</h3>
          <ul className="calendar-entries" role="list">
            {dayEntries.map((entry) =>
              entry.kind === 'task' ? (
                <li key={`task-${entry.id}`} className="calendar-entry">
                  <button
                    type="button"
                    className="calendar-entry-link"
                    data-testid={`timeline-task-${entry.id}`}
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
                  {entry.prerequisite_ids.length > 0 && (
                    <span
                      className="timeline-prerequisites"
                      data-testid={`timeline-prerequisites-${entry.id}`}
                    >
                      {t('after')}
                      {entry.prerequisite_ids.map((prerequisiteId, index) => (
                        <button
                          key={prerequisiteId}
                          type="button"
                          className="timeline-prerequisite-link"
                          data-testid={`timeline-prerequisite-${entry.id}-${prerequisiteId}`}
                          onClick={() => onOpenTask(prerequisiteId)}
                        >
                          {titles.get(prerequisiteId) ?? t('unknownTask')}
                          {index === entry.prerequisite_ids.length - 1
                            ? ''
                            : ', '}
                        </button>
                      ))}
                    </span>
                  )}
                </li>
              ) : (
                <li key={`milestone-${entry.id}`} className="calendar-entry">
                  <a
                    className="calendar-entry-link"
                    data-testid={`timeline-milestone-${entry.id}`}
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
