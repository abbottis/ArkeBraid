import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  notificationReminderEventSchema,
  notificationReminderListResponseSchema,
  notificationReminderReadResponseSchema,
  type NotificationProjectionItem,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';
import './notifications.css';

type InboxFilter = 'all' | 'unread';

const readNotifications: ReadPage<NotificationProjectionItem> = async (
  api,
  path,
  signal,
) => {
  const response = await api.request(
    path,
    notificationReminderListResponseSchema,
    {
      signal,
    },
  );
  return { items: response.notifications, nextCursor: response.next_cursor };
};

function notificationHref(item: NotificationProjectionItem): string {
  const project = `#projects/${item.project_id}`;
  // The reminder projection uses the same typed task/question link, so a
  // reminder opens exactly the underlying source it describes.
  return item.task_id
    ? `${project}/tasks/${item.task_id}`
    : `${project}/questions/${item.question_id}`;
}

export function Inbox({
  api,
  draft,
}: {
  api: ApiClient;
  draft: PreferenceDraft;
}) {
  const { t } = useTranslation('notifications');
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<Set<string>>(() => new Set());
  const [markError, setMarkError] = useState<string | null>(null);
  const [announced, setAnnounced] = useState(false);
  const request = useRef<AbortController | null>(null);
  const filterControl = useRef<HTMLSelectElement>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function markRead(id: string, button: HTMLButtonElement) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPendingId(id);
    setMarkError(null);
    setAnnounced(false);
    try {
      await api.request(
        `/notifications/${encodeURIComponent(id)}/read?review=true&reminders=true`,
        notificationReminderReadResponseSchema,
        { method: 'PUT', csrf: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (document.activeElement === button) {
        const target =
          filterControl.current?.value === 'unread'
            ? filterControl.current
            : button.parentElement?.querySelector('a');
        target?.focus();
      }
      // An in-flight page response can predate this successful write.
      setConfirmed((previous) => new Set([...previous, id]));
      setAnnounced(true);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setMarkError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setPendingId(null);
      }
    }
  }

  return (
    <div data-testid="workspace-inbox">
      <div className="page-heading">
        <h1 id="page-title" tabIndex={-1}>
          {t('title')}
        </h1>
      </div>
      <section className="content-card inbox-list" aria-labelledby="page-title">
        <div className="control-field inbox-filter">
          <label htmlFor="notifications-state">{t('filter')}</label>
          <select
            id="notifications-state"
            data-testid="notifications-state"
            ref={filterControl}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value === 'unread' ? 'unread' : 'all');
              setMarkError(null);
            }}
          >
            <option value="all">{t('all')}</option>
            <option value="unread">{t('unread')}</option>
          </select>
        </div>
        {markError && <ErrorNotice code={markError} />}
        <div className="sr-only" role="status">
          {announced && t('marked')}
        </div>
        <InboxItems
          key={filter}
          api={api}
          draft={draft}
          filter={filter}
          pendingId={pendingId}
          confirmed={confirmed}
          onMark={markRead}
        />
      </section>
    </div>
  );
}

function InboxItems({
  api,
  draft,
  filter,
  pendingId,
  confirmed,
  onMark,
}: {
  api: ApiClient;
  draft: PreferenceDraft;
  filter: InboxFilter;
  pendingId: string | null;
  confirmed: ReadonlySet<string>;
  onMark: (id: string, button: HTMLButtonElement) => Promise<void>;
}) {
  const { t } = useTranslation('notifications');
  const page = useCollection(
    api,
    `/notifications?state=${filter}&review=true&reminders=true`,
    readNotifications,
    { refreshWhenVisible: 'authoritative' },
  );
  const items =
    filter === 'unread'
      ? page.items.filter((item) => !item.read_at && !confirmed.has(item.id))
      : page.items;
  const timezone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <>
      {page.error && <ErrorNotice code={page.error} onRetry={page.retry} />}
      {page.loading && <Spinner />}
      {items.length > 0 ? (
        <ul className="task-list" role="list">
          {items.map((item) => {
            const read = item.read_at !== null || confirmed.has(item.id);
            const marking = pendingId === item.id;
            return (
              <li
                key={item.id}
                className="inbox-row"
                data-testid={`notification-row-${item.id}`}
              >
                <a
                  className="task-row"
                  href={notificationHref(item)}
                  data-testid={`notification-link-${item.id}`}
                >
                  <span className="task-row-main">
                    <span className="task-row-title">{t(item.event)}</span>
                    <span className="task-row-meta">
                      {notificationReminderEventSchema.safeParse(item.event)
                        .success && (
                        <span className="inbox-reminder-provenance">
                          {t('reminderSystem')} ·{' '}
                          {item.task_id
                            ? t('reminderSourceTask')
                            : t('reminderSourceQuestion')}
                        </span>
                      )}
                      <span className="inbox-project-name">
                        {item.project_name}
                      </span>
                      <time dateTime={item.created_at}>
                        {formatInstant(item.created_at, draft.locale, timezone)}
                      </time>
                      <span className="inbox-read-state">
                        {t(read ? 'read' : 'unreadItem')}
                      </span>
                    </span>
                  </span>
                </a>
                {!read && (
                  <button
                    className="button button-secondary"
                    type="button"
                    aria-disabled={pendingId !== null || undefined}
                    data-testid={`notification-mark-read-${item.id}`}
                    onClick={(event) =>
                      void onMark(item.id, event.currentTarget)
                    }
                  >
                    {t(marking ? 'marking' : 'markRead')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        !page.loading &&
        !page.error &&
        !page.nextCursor && (
          <p className="task-subtitle" data-testid="notifications-empty">
            {t(filter === 'unread' ? 'emptyUnread' : 'empty')}
          </p>
        )
      )}
      {page.nextCursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            disabled={page.busy}
            onClick={page.more}
            data-testid="notifications-more"
          >
            {t('loadMore')}
          </button>
        </div>
      )}
    </>
  );
}
