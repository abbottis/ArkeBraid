import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  activityListResponseSchema,
  taskDependencyListResponseSchema,
  taskManualBlockerWriteSchema,
  taskProgressListResponseSchema,
  taskSchema,
  type Activity,
  type Task,
  type TaskDependencyListResponse,
  type TaskProgress,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import {
  emptyBlocker,
  newIdempotencyKey,
  useProjectDrafts,
  type DraftStore,
} from './drafts.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import { lifecycleKey, taskNumber } from './TaskHierarchy.js';
import { TaskEstimate } from './TaskEstimate.js';

type Dependency = TaskDependencyListResponse['items'][number] & { id: string };
function isRedactedDependencyTask(
  task: Dependency['task'],
): task is Extract<Dependency['task'], { redacted: true }> {
  return 'redacted' in task && task.redacted === true;
}
const readDependencies: ReadPage<Dependency> = async (api, path, signal) => {
  const result = await api.request(path, taskDependencyListResponseSchema, {
    signal,
  });
  return {
    items: result.items.map((item) => ({ ...item, id: item.task.id })),
    nextCursor: result.next_cursor,
  };
};
const readProgress: ReadPage<TaskProgress> = async (api, path, signal) => {
  const result = await api.request(path, taskProgressListResponseSchema, {
    signal,
  });
  return { items: result.progress, nextCursor: result.next_cursor };
};
const readTaskActivity: ReadPage<Activity> = async (api, path, signal) => {
  const result = await api.request(path, activityListResponseSchema, {
    signal,
  });
  return { items: result.activity, nextCursor: result.next_cursor };
};

function Dependencies({
  api,
  task,
  direction,
  locale,
  onTaskOpen,
}: {
  api: ApiClient;
  task: Task;
  direction: 'prerequisites' | 'dependents';
  locale: string;
  onTaskOpen: (id: string) => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks']);
  const collection = useCollection(
    api,
    `/tasks/${task.id}/dependencies?direction=${direction}`,
    readDependencies,
  );
  return (
    <Collection
      title={t(direction)}
      empty={t('emptyDependencies')}
      more={t('tasks:loadMore')}
      collection={collection}
      render={({ task: related, satisfied, cross_project: crossProject }) => {
        if (isRedactedDependencyTask(related)) {
          return (
            <span className="task-row" aria-disabled="true">
              <span className="task-row-main">
                <span className="task-row-title">
                  {t('redactedDependency')}
                </span>
              </span>
            </span>
          );
        }
        return (
          <button
            type="button"
            className="task-row"
            onClick={() => onTaskOpen(related.id)}
          >
            <span className="task-number">
              {taskNumber(locale, related.number)}
            </span>
            <span className="task-row-main">
              <span className="task-row-title">
                {related.title}
                {crossProject && (
                  <span className="badge badge-muted">
                    {t('crossProjectBadge')}
                  </span>
                )}
              </span>
              <span className="task-row-meta">
                <span className={`status-pill status-${related.lifecycle}`}>
                  {t(`tasks:${lifecycleKey[related.lifecycle]}`)}
                </span>
                <span>
                  {t(satisfied ? 'dependencySatisfied' : 'dependencyWaiting')}
                </span>
                {related.trashed && (
                  <span className="task-trashed-tag">{t('tasks:trashed')}</span>
                )}
              </span>
            </span>
          </button>
        );
      }}
    />
  );
}

function Progress({
  api,
  task,
  draft,
}: {
  api: ApiClient;
  task: Task;
  draft: PreferenceDraft;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks']);
  const collection = useCollection(
    api,
    `/tasks/${task.id}/progress`,
    readProgress,
  );
  const zone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <Collection
      empty={t('emptyProgress')}
      more={t('tasks:loadMore')}
      collection={collection}
      render={(item) => (
        <article className="task-progress-entry">
          <div className="task-row-meta">
            <strong>
              {t(item.kind === 'result' ? 'savedResult' : 'savedHandoff')}
            </strong>
            <time dateTime={item.created_at}>
              {formatInstant(item.created_at, draft.locale, zone)}
            </time>
          </div>
          {item.note && <p className="user-content">{item.note}</p>}
          {item.handoff_receipt !== null && (
            <div
              className="handoff-receipt-box"
              data-testid={`task-progress-receipt-${item.id}`}
            >
              {item.handoff_receipt.summary && (
                <p className="user-content">
                  <strong>{t('receiptSummary')}:</strong>{' '}
                  {item.handoff_receipt.summary}
                </p>
              )}
              {item.handoff_receipt.open_items.length > 0 && (
                <>
                  <strong>{t('receiptOpenItems')}</strong>
                  <ul>
                    {item.handoff_receipt.open_items.map((entry, idx) => (
                      <li key={idx} className="user-content">
                        {entry}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {item.handoff_receipt.blockers.length > 0 && (
                <>
                  <strong>{t('receiptBlockers')}</strong>
                  <ul>
                    {item.handoff_receipt.blockers.map((entry, idx) => (
                      <li key={idx} className="user-content">
                        {entry}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {item.question_id && (
            <a
              className="text-button"
              href={`#projects/${task.project_id}/questions/${item.question_id}`}
            >
              {t('openLinkedQuestion')}
            </a>
          )}
        </article>
      )}
    />
  );
}

function TaskActivity({
  api,
  task,
  draft,
}: {
  api: ApiClient;
  task: Task;
  draft: PreferenceDraft;
}) {
  const { t } = useTranslation(['collaboration', 'tasks']);
  const collection = useCollection(
    api,
    `/tasks/${task.id}/activity`,
    readTaskActivity,
  );
  const zone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <Collection
      empty={t('collaboration:activityEmpty')}
      more={t('collaboration:activityMore')}
      collection={collection}
      render={(entry) => (
        <article
          className="task-progress-entry"
          data-testid={`task-activity-row-${entry.id}`}
        >
          <div className="task-row-meta">
            <strong>{t(`collaboration:events.${entry.event}`)}</strong>
            {entry.actor && (
              <span className="user-content">{entry.actor.display_name}</span>
            )}
            <time dateTime={entry.created_at}>
              {formatInstant(entry.created_at, draft.locale, zone)}
            </time>
          </div>
        </article>
      )}
    />
  );
}

function ManualBlocker({
  api,
  task,
  draftStore,
  disabled,
  onChanged,
}: {
  api: ApiClient;
  task: Task;
  draftStore: DraftStore;
  disabled: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks']);
  const draft =
    useProjectDrafts(draftStore)[task.project_id]?.blockers[task.id] ??
    emptyBlocker;
  const id = useId();
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(method: 'PUT' | 'DELETE') {
    if (disabled || request.current) return;
    let intent = draft.pending;
    if (!intent) {
      let body: { reason: string } | undefined;
      if (method === 'PUT') {
        const parsed = taskManualBlockerWriteSchema.safeParse({
          reason: draft.reason,
        });
        if (!parsed.success) {
          draftStore.updateBlocker(task.project_id, task.id, {
            error: 'validation_failed',
          });
          return;
        }
        body = parsed.data;
      }
      intent = {
        key: newIdempotencyKey(),
        version: task.version,
        method,
        ...(body ? { body } : {}),
      };
    }
    const controller = new AbortController();
    request.current = controller;
    draftStore.updateBlocker(task.project_id, task.id, {
      pending: intent,
      error: null,
    });
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/blocker`, taskSchema, {
        method: intent.method,
        ...(intent.body ? { body: intent.body } : {}),
        idempotencyKey: intent.key,
        version: intent.version,
        csrf: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      draftStore.updateBlocker(task.project_id, task.id, emptyBlocker);
      onChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      const definitive =
        failure instanceof ApiFailure &&
        failure.status < 500 &&
        failure.status !== 429;
      draftStore.updateBlocker(task.project_id, task.id, {
        error: errorCode(failure),
        ...(definitive ? { pending: null } : {}),
      });
      if (definitive && failure.code === 'conflict_stale_version') onChanged();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit('PUT');
  }

  return (
    <form className="task-form" onSubmit={onSubmit} noValidate>
      {draft.error && (
        <ErrorNotice code={draft.error} testId="task-blocker-error" />
      )}
      <div className="form-field">
        <label htmlFor={id}>{t('blockerReason')}</label>
        <textarea
          id={id}
          data-testid="task-blocker-reason"
          rows={2}
          maxLength={1000}
          value={draft.reason}
          disabled={disabled || busy || draft.pending !== null}
          onChange={(event) =>
            draftStore.updateBlocker(task.project_id, task.id, {
              reason: event.target.value,
            })
          }
        />
      </div>
      <div className="form-actions">
        <button
          type="submit"
          className="button button-secondary"
          disabled={disabled || busy}
          data-testid="task-blocker-submit"
        >
          {t(
            busy
              ? 'tasks:saving'
              : draft.pending
                ? 'common:retry'
                : task.manual_blocker
                  ? 'replaceBlocker'
                  : 'setBlocker',
          )}
        </button>
        {task.manual_blocker && !draft.pending && (
          <button
            type="button"
            className="button button-secondary"
            disabled={disabled || busy}
            data-testid="task-blocker-clear"
            onClick={() => void submit('DELETE')}
          >
            {t('clearBlocker')}
          </button>
        )}
      </div>
    </form>
  );
}

export function TaskPlanning({
  api,
  task,
  draft,
  draftStore,
  canWrite,
  canEditEstimate,
  busy,
  onTaskOpen,
  onChanged,
}: {
  api: ApiClient;
  task: Task;
  draft: PreferenceDraft;
  draftStore: DraftStore;
  canWrite: boolean;
  canEditEstimate: boolean;
  busy: boolean;
  onTaskOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks', 'collaboration']);
  const [planningOpen, setPlanningOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);
  return (
    <>
      <details
        className="task-planning"
        onToggle={(event) => setPlanningOpen(event.currentTarget.open)}
      >
        <summary data-testid="task-planning-open">{t('planning')}</summary>
        {planningOpen && (
          <div className="task-planning-content">
            <TaskEstimate
              api={api}
              task={task}
              locale={draft.locale}
              draftStore={draftStore}
              canWrite={canEditEstimate}
              busy={busy}
              onChanged={onChanged}
            />
            {canWrite && (
              <ManualBlocker
                api={api}
                task={task}
                draftStore={draftStore}
                disabled={busy}
                onChanged={onChanged}
              />
            )}
            <Dependencies
              key={`prerequisites-${task.version}`}
              api={api}
              task={task}
              direction="prerequisites"
              locale={draft.locale}
              onTaskOpen={onTaskOpen}
            />
            <Dependencies
              key={`dependents-${task.version}`}
              api={api}
              task={task}
              direction="dependents"
              locale={draft.locale}
              onTaskOpen={onTaskOpen}
            />
          </div>
        )}
      </details>
      <details
        className="task-planning"
        onToggle={(event) => setProgressOpen(event.currentTarget.open)}
      >
        <summary data-testid="task-progress-open">{t('progress')}</summary>
        {progressOpen && (
          <div className="task-planning-content">
            <Progress key={task.version} api={api} task={task} draft={draft} />
          </div>
        )}
      </details>
      <details className="task-audit-details" data-testid="task-audit-trail">
        <summary>{t('collaboration:taskActivity')}</summary>
        <TaskActivity api={api} task={task} draft={draft} />
      </details>
    </>
  );
}
