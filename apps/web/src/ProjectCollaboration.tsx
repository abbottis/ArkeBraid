import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  inboxPreviewResponseSchema,
  questionListResponseSchema,
  taskListResponseSchema,
  type InboxPreviewItem,
  type Question,
  type Task,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

interface ProjectViewProps {
  api: ApiClient;
  projectId: string;
  draft: PreferenceDraft;
}

interface AssignedViewProps extends ProjectViewProps {
  actorId: string;
  onTaskOpen: (id: string) => void;
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type ReadPage<T> = (
  api: ApiClient,
  path: string,
  signal: AbortSignal,
) => Promise<Page<T>>;

const readTasks: ReadPage<Task> = async (api, path, signal) => {
  const result = await api.request(path, taskListResponseSchema, { signal });
  return { items: result.tasks, nextCursor: result.next_cursor };
};

const readQuestions: ReadPage<Question> = async (api, path, signal) => {
  const result = await api.request(path, questionListResponseSchema, {
    signal,
  });
  return { items: result.questions, nextCursor: result.next_cursor };
};

const readInbox: ReadPage<InboxPreviewItem> = async (api, path, signal) => {
  const result = await api.request(path, inboxPreviewResponseSchema, {
    signal,
  });
  return { items: result.notifications, nextCursor: result.next_cursor };
};

type LoadMode = 'initial' | 'more' | 'refresh';

export interface CollectionOptions {
  refreshWhenVisible?: boolean | 'authoritative';
  /** Page size for the collection request. The hook owns the limit parameter. */
  limit?: number;
}

export function useCollection<T extends { id: string }>(
  api: ApiClient,
  path: string,
  readPage: ReadPage<T>,
  { refreshWhenVisible = false, limit = 25 }: CollectionOptions = {},
) {
  const [data, setData] = useState<Page<T> | null>(null);
  const [pending, setPending] = useState<LoadMode | null>('initial');
  const [failure, setFailure] = useState<{
    code: string;
    mode: LoadMode;
  } | null>(null);
  const request = useRef<AbortController | null>(null);
  const refreshLimit = useRef(limit);

  const load = useCallback(
    async (mode: LoadMode, cursor?: string) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setPending(mode);
      if (mode !== 'refresh') setFailure(null);
      const delimiter = path.includes('?') ? '&' : '?';
      const authoritative = refreshWhenVisible === 'authoritative';
      const query = new URLSearchParams({
        limit: String(
          mode === 'refresh' && authoritative ? refreshLimit.current : limit,
        ),
      });
      if (cursor) query.set('cursor', cursor);
      try {
        const page = await readPage(
          api,
          `${path}${delimiter}${query}`,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (authoritative && mode === 'more')
          refreshLimit.current = Math.min(refreshLimit.current + 25, 100);
        if (mode === 'initial') refreshLimit.current = limit;
        setFailure(null);
        setData((previous) => {
          if (mode === 'more' && previous) {
            const seen = new Set(previous.items.map((item) => item.id));
            return {
              items: [
                ...previous.items,
                ...page.items.filter((item) => !seen.has(item.id)),
              ],
              nextCursor: page.nextCursor,
            };
          }
          if (
            mode === 'refresh' &&
            !authoritative &&
            previous &&
            page.nextCursor
          ) {
            // The inbox is newest-first. Keep already loaded older rows when
            // the refreshed first page still overlaps the prior window.
            const lastNewId = page.items.at(-1)?.id;
            const overlap = previous.items.findIndex(
              (item) => item.id === lastNewId,
            );
            if (overlap >= 0)
              return {
                items: [...page.items, ...previous.items.slice(overlap + 1)],
                nextCursor: previous.nextCursor,
              };
          }
          return page;
        });
      } catch (error) {
        if (aborted(error) || controller.signal.aborted) return;
        if (
          error instanceof ApiFailure &&
          [401, 403, 404].includes(error.status)
        )
          setData(null);
        setFailure({ code: errorCode(error), mode });
      } finally {
        if (request.current === controller) {
          request.current = null;
          setPending(null);
        }
      }
    },
    [api, path, readPage, refreshWhenVisible, limit],
  );

  useEffect(() => {
    void load('initial');
    const refresh = () => {
      if (document.visibilityState === 'visible') void load('refresh');
    };
    const interval = refreshWhenVisible
      ? window.setInterval(refresh, 60_000)
      : undefined;
    if (refreshWhenVisible) {
      window.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', refresh);
    }
    return () => {
      request.current?.abort();
      request.current = null;
      if (interval !== undefined) {
        window.clearInterval(interval);
        window.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', refresh);
      }
    };
  }, [load, refreshWhenVisible]);

  return {
    items: data?.items ?? [],
    nextCursor: data?.nextCursor ?? null,
    loading: pending === 'initial' || (pending === 'refresh' && data === null),
    busy: pending !== null,
    refresh: () => void load('initial'),
    error: failure?.code,
    more: () => {
      if (data?.nextCursor) void load('more', data.nextCursor);
    },
    retry: () => {
      if (failure?.mode === 'more' && data?.nextCursor)
        void load('more', data.nextCursor);
      else void load(data ? 'refresh' : 'initial');
    },
  };
}

export function Collection<T extends { id: string }>({
  title,
  empty,
  more,
  collection,
  render,
}: {
  title?: string;
  empty: string;
  more: string;
  collection: ReturnType<typeof useCollection<T>>;
  render: (item: T) => ReactNode;
}) {
  const titleId = useId();
  const { t } = useTranslation('projects');
  return (
    <section
      className="task-section"
      aria-labelledby={title ? titleId : undefined}
    >
      {title && (
        <h2 id={titleId} className="mb-3">
          {title}
        </h2>
      )}
      {collection.error && (
        <ErrorNotice code={collection.error} onRetry={collection.retry} />
      )}
      {collection.loading && <Spinner />}
      {collection.items.length > 0 ? (
        <ul className="task-list" role="list">
          {collection.items.map((item) => (
            <li key={item.id}>{render(item)}</li>
          ))}
        </ul>
      ) : (
        !collection.loading &&
        !collection.error && <p className="task-subtitle">{empty}</p>
      )}
      {collection.nextCursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            onClick={collection.more}
            disabled={collection.busy}
          >
            {collection.busy ? t('loadingMore') : more}
          </button>
        </div>
      )}
    </section>
  );
}

const taskState = {
  open: 'lifecycleOpen',
  in_progress: 'lifecycleInProgress',
  done: 'lifecycleDone',
  cancelled: 'lifecycleCancelled',
} as const;
const questionState = {
  open: 'assignedQuestionOpen',
  answered: 'assignedQuestionAnswered',
  withdrawn: 'assignedQuestionWithdrawn',
} as const;
const inboxEvent = {
  question_created: 'inboxQuestionCreated',
  question_reopened: 'inboxQuestionReopened',
  question_reassigned: 'inboxQuestionReassigned',
  question_answered: 'inboxQuestionAnswered',
} as const;

function questionHref(projectId: string, id: string): string {
  return `#projects/${projectId}/questions/${id}`;
}

export function AssignedView(props: AssignedViewProps) {
  return (
    <AssignedContent key={`${props.projectId}:${props.actorId}`} {...props} />
  );
}

function AssignedContent({
  api,
  projectId,
  actorId,
  draft,
  onTaskOpen,
}: AssignedViewProps) {
  const { t } = useTranslation(['projects', 'tasks']);
  const filters = new URLSearchParams({
    project_id: projectId,
    assignee_id: actorId,
    trashed: 'false',
  });
  const tasks = useCollection(api, `/tasks?${filters}`, readTasks);
  const questions = useCollection(
    api,
    `/projects/${projectId}/questions?addressee_id=me`,
    readQuestions,
  );
  const number = new Intl.NumberFormat(draft.locale);
  return (
    <div data-testid="assigned-view">
      <Collection
        title={t('assignedTasks')}
        empty={t('noAssignedTasks')}
        more={t('loadMoreAssignedTasks')}
        collection={tasks}
        render={(item) => (
          <button
            type="button"
            className="task-row"
            data-testid={`assigned-task-${item.id}`}
            onClick={() => onTaskOpen(item.id)}
          >
            <span className="task-number">{number.format(item.number)}</span>
            <span className="task-row-main">
              <span className="task-row-title">{item.title}</span>
              <span className="task-row-meta">
                <span className={`status-pill status-${item.lifecycle}`}>
                  {t(taskState[item.lifecycle], { ns: 'tasks' })}
                </span>
              </span>
            </span>
          </button>
        )}
      />
      <Collection
        title={t('assignedQuestions')}
        empty={t('noAssignedQuestions')}
        more={t('loadMoreAssignedQuestions')}
        collection={questions}
        render={(item) => (
          <a
            className="task-row"
            href={questionHref(projectId, item.id)}
            data-testid={`assigned-question-${item.id}`}
          >
            <span className="task-row-main">
              <span className="task-row-title line-clamp-3 whitespace-pre-wrap">
                {item.text}
              </span>
              <span className="task-row-meta">
                <span className={`status-pill status-${item.state}`}>
                  {t(questionState[item.state])}
                </span>
                <span className="task-assignee">
                  {item.requester.display_name}
                </span>
              </span>
            </span>
          </a>
        )}
      />
    </div>
  );
}

export function InboxPreview(props: ProjectViewProps) {
  return <InboxContent key={props.projectId} {...props} />;
}

function InboxContent({ api, projectId, draft }: ProjectViewProps) {
  const { t } = useTranslation('projects');
  const inbox = useCollection(
    api,
    `/projects/${projectId}/inbox-preview`,
    readInbox,
    { refreshWhenVisible: true },
  );
  const timezone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <div data-testid="inbox-preview">
      <Collection
        empty={t('inboxEmpty')}
        more={t('loadMoreInbox')}
        collection={inbox}
        render={(item) => (
          <a
            className="task-row"
            href={questionHref(projectId, item.question_id)}
            data-testid={`inbox-row-${item.id}`}
          >
            <span className="task-row-main">
              <span className="task-row-title">
                {t(inboxEvent[item.event])}
              </span>
              <time className="task-row-meta" dateTime={item.created_at}>
                {formatInstant(item.created_at, draft.locale, timezone)}
              </time>
            </span>
          </a>
        )}
      />
    </div>
  );
}
