import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Locale } from '@arkebraid/i18n';
import {
  taskCreateSchema,
  taskListResponseSchema,
  taskSchema,
  type Task,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import {
  emptySubtask,
  newIdempotencyKey,
  useProjectDrafts,
  type DraftStore,
  type TaskListView,
} from './drafts.js';
import { TaskLabelChips } from './TaskLabelPicker.js';
import { formatTaskInstant } from './taskInstant.js';

export const lifecycleKey = {
  open: 'lifecycleOpen',
  in_progress: 'lifecycleInProgress',
  done: 'lifecycleDone',
  cancelled: 'lifecycleCancelled',
} as const;

export function blockingReasons(task: Task) {
  const reasons: [
    'blocked_question' | 'blocked_manual' | 'blocked_prerequisite',
    string,
  ][] = [];
  if (task.blocking_question_count > 0)
    reasons.push(['blocked_question', 'task-question-blocked']);
  if (task.manual_blocker !== null)
    reasons.push(['blocked_manual', 'task-manual-blocked']);
  if (task.blocking_prerequisite_count > 0)
    reasons.push(['blocked_prerequisite', 'task-prerequisite-blocked']);
  return reasons;
}

export function taskNumber(locale: string, number: number): string {
  return new Intl.NumberFormat(locale).format(number);
}

interface TreeProps {
  api: ApiClient;
  locale: string;
  onOpen: (id: string) => void;
  onExpand: (id: string, expanded: boolean) => void;
  expanded: TaskListView['expanded'];
  timezone?: string;
}

const readChildren: ReadPage<Task> = async (api, path, signal) => {
  const result = await api.request(path, taskListResponseSchema, { signal });
  return { items: result.tasks, nextCursor: result.next_cursor };
};

export function TaskTreeEntry({
  task,
  tree,
  ...props
}: TreeProps & { task: Task; tree: boolean }) {
  const { t } = useTranslation(['tasks', 'taskPlanning']);
  const id = useId();
  const expandable = tree && task.child_count > 0;
  const open = expandable && props.expanded[task.id] === true;
  return (
    <>
      <div className="task-tree-entry">
        {expandable && (
          <button
            className="icon-button task-tree-toggle"
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={t('taskPlanning:toggleChildren', { title: task.title })}
            data-testid={`task-expand-${task.id}`}
            onClick={() => props.onExpand(task.id, !open)}
          >
            {open ? (
              <ChevronDown size={18} aria-hidden="true" />
            ) : (
              <ChevronRight size={18} aria-hidden="true" />
            )}
          </button>
        )}
        <button
          type="button"
          className="task-row"
          data-testid={`task-row-${task.id}`}
          onClick={() => props.onOpen(task.id)}
          aria-label={t('openTask', {
            number: taskNumber(props.locale, task.number),
          })}
        >
          <span className="task-number">
            {taskNumber(props.locale, task.number)}
          </span>
          <span className="task-row-main">
            <span className="task-row-title">{task.title}</span>
            <span className="task-row-meta">
              <span className={`status-pill status-${task.lifecycle}`}>
                {t(lifecycleKey[task.lifecycle])}
              </span>
              <span className="task-assignee">
                {task.assignee?.display_name ?? t('unassigned')}
              </span>
              <TaskLabelChips labels={task.labels} />
              {task.trashed_at && (
                <span className="task-trashed-tag">{t('trashed')}</span>
              )}
              {blockingReasons(task).map(([code]) => (
                <span key={code} className="task-trashed-tag">
                  {t(code, { ns: 'errors' })}
                </span>
              ))}
              {task.active_claim && (
                <span
                  className="task-claim-meta"
                  data-testid={`task-claim-meta-${task.id}`}
                >
                  <span>
                    {t('claimStartedAt', {
                      time: formatTaskInstant(task.active_claim.acquired_at, {
                        locale: props.locale as Locale,
                        timezone: props.timezone ?? 'UTC',
                      }),
                    })}
                  </span>
                  <span>
                    {task.active_claim.last_progress_at !== null
                      ? t('lastSavedAt', {
                          time: formatTaskInstant(
                            task.active_claim.last_progress_at,
                            {
                              locale: props.locale as Locale,
                              timezone: props.timezone ?? 'UTC',
                            },
                          ),
                        })
                      : t('noSavedProgress')}
                  </span>
                </span>
              )}
            </span>
          </span>
        </button>
      </div>
      {expandable && (
        <div className="task-tree-children" id={id}>
          {open && <TaskChildren key={task.version} parent={task} {...props} />}
        </div>
      )}
    </>
  );
}

export function TaskChildren({
  parent,
  ...props
}: TreeProps & { parent: Task }) {
  const { t } = useTranslation(['taskPlanning', 'tasks']);
  const query = new URLSearchParams({
    project_id: parent.project_id,
    parent_id: parent.id,
  });
  const collection = useCollection(props.api, `/tasks?${query}`, readChildren);
  return (
    <Collection
      empty={t('emptyChildren')}
      more={t('tasks:loadMore')}
      collection={collection}
      render={(child) => <TaskTreeEntry task={child} tree {...props} />}
    />
  );
}

export function SubtaskForm({
  api,
  parent,
  draftStore,
  onChanged,
}: {
  api: ApiClient;
  parent: Task;
  draftStore: DraftStore;
  onChanged: () => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks']);
  const draft =
    useProjectDrafts(draftStore)[parent.project_id]?.subtasks[parent.id] ??
    emptySubtask;
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const name = useId();
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current) return;
    let intent = draft.pending;
    if (!intent) {
      const parsed = taskCreateSchema.safeParse({
        project_id: parent.project_id,
        parent_id: parent.id,
        parent_version: parent.version,
        title: draft.title,
      });
      if (!parsed.success) {
        draftStore.updateSubtask(parent.project_id, parent.id, {
          error: 'validation_failed',
        });
        return;
      }
      intent = { key: newIdempotencyKey(), payload: parsed.data };
    }
    const controller = new AbortController();
    request.current = controller;
    draftStore.updateSubtask(parent.project_id, parent.id, {
      pending: intent,
      error: null,
    });
    setBusy(true);
    try {
      await api.request('/tasks', taskSchema, {
        method: 'POST',
        body: intent.payload,
        idempotencyKey: intent.key,
        csrf: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      draftStore.updateSubtask(parent.project_id, parent.id, emptySubtask);
      draftStore.setTaskExpanded(parent.project_id, parent.id, true);
      onChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      const definitive =
        failure instanceof ApiFailure &&
        failure.status < 500 &&
        failure.status !== 429;
      draftStore.updateSubtask(parent.project_id, parent.id, {
        error: errorCode(failure),
        ...(definitive ? { pending: null } : {}),
      });
      if (definitive && failure.code === 'conflict_stale_version') onChanged();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!draft.open)
    return (
      <button
        type="button"
        className="button button-secondary"
        data-testid="task-new-subtask"
        onClick={() =>
          draftStore.updateSubtask(parent.project_id, parent.id, { open: true })
        }
      >
        <Plus size={18} aria-hidden="true" />
        {t('newSubtask')}
      </button>
    );
  return (
    <form
      className="task-form"
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      {draft.error && (
        <ErrorNotice code={draft.error} testId="task-subtask-error" />
      )}
      <div className="form-field">
        <label htmlFor={name}>{t('tasks:taskTitle')}</label>
        <input
          id={name}
          required
          maxLength={200}
          value={draft.title}
          disabled={busy || draft.pending !== null}
          data-testid="task-subtask-title"
          onChange={(event) =>
            draftStore.updateSubtask(parent.project_id, parent.id, {
              title: event.target.value,
            })
          }
        />
      </div>
      <div className="form-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={busy}
          data-testid="task-subtask-submit"
        >
          {t(
            busy
              ? 'tasks:creating'
              : draft.pending
                ? 'common:retry'
                : 'newSubtask',
          )}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={busy || draft.pending !== null}
          onClick={() =>
            draftStore.updateSubtask(parent.project_id, parent.id, {
              open: false,
              error: null,
            })
          }
        >
          {t('tasks:cancel')}
        </button>
      </div>
    </form>
  );
}
