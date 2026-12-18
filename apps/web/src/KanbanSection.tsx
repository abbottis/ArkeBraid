import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  taskListResponseSchema,
  taskSchema,
  type Task,
  type TaskTriageBucket,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import { KanbanBoard, kanbanLifecycles } from './KanbanBoard.js';
import { kanbanCommands, previewBoardMove } from './kanbanMoves.js';
import {
  newIdempotencyKey,
  useProjectDrafts,
  type BoardCommand,
  type BoardIntent,
  type DraftStore,
  type TaskListView,
} from './drafts.js';
import { lifecycleKey } from './TaskHierarchy.js';
import { taskListQuery } from './taskListQuery.js';
import './kanban-actions.css';

const pageSize = 25;
type Page = Pick<
  ReturnType<typeof taskListResponseSchema.parse>,
  'tasks' | 'next_cursor'
>;
const emptyPage: Page = { tasks: [], next_cursor: null };

function accessLost(error: unknown) {
  return error instanceof ApiFailure && [401, 403, 404].includes(error.status);
}

export function KanbanSection({
  api,
  projectId,
  actorId,
  actorKind,
  status,
  sort,
  filtersActive,
  lifecycle,
  assignee,
  labelId,
  triage,
  trashed,
  revision,
  onOpen,
  draftStore,
  timezone,
}: {
  api: ApiClient;
  projectId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  status: 'active' | 'paused' | 'archived';
  sort: TaskListView['boardSort'];
  filtersActive: boolean;
  lifecycle: '' | Task['lifecycle'];
  assignee: '' | 'mine' | 'unassigned';
  labelId?: string;
  triage?: '' | TaskTriageBucket;
  trashed: boolean;
  revision: string;
  onOpen: (id: string) => void;
  draftStore: DraftStore;
  timezone?: string;
}) {
  const { t } = useTranslation(['taskMovement', 'tasks', 'errors']);
  const pending = useProjectDrafts(draftStore)[projectId]?.boardIntent ?? null;
  const [page, setPage] = useState(emptyPage);
  const [optimistic, setOptimistic] = useState<Task[] | null>(null);
  const [reading, setReading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const request = useRef<AbortController | null>(null);
  const windowSize = useRef(pageSize);
  const board = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<string | null>(null);

  const read = useCallback(
    (limit: number, signal: AbortSignal, cursor?: string) =>
      api.request(
        `/tasks?${taskListQuery({
          projectId,
          actorId,
          limit,
          sort,
          ...(filtersActive ? { lifecycle, assignee, trashed } : {}),
          ...(labelId ? { labelId } : {}),
          ...(triage ? { triage } : {}),
          ...(cursor ? { cursor } : {}),
        })}`,
        taskListResponseSchema,
        { signal },
      ),
    [
      api,
      projectId,
      actorId,
      sort,
      filtersActive,
      lifecycle,
      assignee,
      trashed,
      labelId,
      triage,
    ],
  );

  const refreshWindow = useCallback(
    async (signal: AbortSignal) => {
      let remaining = windowSize.current;
      let cursor: string | undefined;
      const collected = new Map<string, Task>();
      do {
        const limit = Math.min(remaining, 100);
        const result = await read(limit, signal, cursor);
        for (const task of result.tasks) collected.set(task.id, task);
        cursor = result.next_cursor ?? undefined;
        remaining -= limit;
      } while (cursor && remaining > 0);
      if (!signal.aborted)
        setPage({
          tasks: [...collected.values()],
          next_cursor: cursor ?? null,
        });
    },
    [read],
  );

  const load = useCallback(
    async (next?: string) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setReading(true);
      setReadError(null);
      try {
        if (!next) await refreshWindow(controller.signal);
        else {
          const result = await read(pageSize, controller.signal, next);
          if (controller.signal.aborted) return;
          windowSize.current += pageSize;
          setPage((previous) => {
            const tasks = new Map(
              previous.tasks.map((task) => [task.id, task]),
            );
            for (const task of result.tasks) tasks.set(task.id, task);
            return {
              tasks: [...tasks.values()],
              next_cursor: result.next_cursor,
            };
          });
        }
      } catch (error) {
        if (!aborted(error) && !controller.signal.aborted) {
          if (accessLost(error)) setPage(emptyPage);
          setReadError(errorCode(error));
        }
      } finally {
        if (request.current === controller) {
          request.current = null;
          setReading(false);
        }
      }
    },
    [read, refreshWindow],
  );

  useEffect(() => {
    setSaving(false);
    setOptimistic(null);
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load, revision]);

  useEffect(() => {
    const id = restoreFocus.current;
    if (reading || saving || !id) return;
    restoreFocus.current = null;
    if (document.activeElement !== document.body) return;
    board.current
      ?.querySelector<HTMLElement>(`[data-kanban-open="${id}"]`)
      ?.focus({ preventScroll: true });
  }, [reading, saving]);

  async function submit(intent: BoardIntent) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    restoreFocus.current = intent.taskId;
    setSaving(true);
    setMoveError(null);
    setSaved(false);
    draftStore.setBoardIntent(projectId, intent);
    const preview = previewBoardMove(page.tasks, intent.taskId, intent.command);
    setOptimistic(preview);
    try {
      const accepted = await api.request(
        `/tasks/${intent.taskId}/${intent.command.kind}`,
        taskSchema,
        {
          method: 'POST',
          body: intent.command.body,
          csrf: true,
          version: intent.version,
          idempotencyKey: intent.key,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      draftStore.setBoardIntent(projectId, null);
      setSaved(true);
      try {
        await refreshWindow(controller.signal);
      } catch (error) {
        if (aborted(error) || controller.signal.aborted) return;
        setPage(
          accessLost(error)
            ? emptyPage
            : {
                ...page,
                tasks: preview.map((task) =>
                  task.id === accepted.id ? accepted : task,
                ),
              },
        );
        setReadError(errorCode(error));
      }
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      setOptimistic(null);
      setMoveError(errorCode(error));
      if (
        error instanceof ApiFailure &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 429
      ) {
        draftStore.setBoardIntent(projectId, null);
        if (accessLost(error)) setPage(emptyPage);
        try {
          await refreshWindow(controller.signal);
        } catch (refreshError) {
          if (aborted(refreshError) || controller.signal.aborted) return;
          if (accessLost(refreshError)) setPage(emptyPage);
          setReadError(errorCode(refreshError));
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setOptimistic(null);
        setSaving(false);
      }
    }
  }

  const commands = kanbanCommands(page.tasks, status, sort, actorId, actorKind);
  const unavailable =
    reading || saving || pending !== null || readError !== null;
  const trashedReadOnly = filtersActive && trashed;
  function move(task: Task, command: BoardCommand | null) {
    if (
      trashedReadOnly ||
      !command ||
      unavailable ||
      draftStore.get(projectId).executionIntents[task.id]
    )
      return;
    void submit({
      key: newIdempotencyKey(),
      taskId: task.id,
      version: task.version,
      command,
    });
  }

  return (
    <div ref={board} className="kanban-section">
      <p className="field-help">
        {t(sort === 'manual' ? 'manualHelp' : 'priorityHelp')}
      </p>
      {trashedReadOnly && (
        <Notice testId="kanban-trash-readonly">{t('trashHelp')}</Notice>
      )}
      {moveError === 'conflict_stale_version' ? (
        <Notice testId="kanban-error">{t('staleMove')}</Notice>
      ) : moveError ? (
        <Notice testId="kanban-error">
          <p>{t('moveRolledBack')}</p>
          <p>{t(moveError, { ns: 'errors' })}</p>
        </Notice>
      ) : null}
      {readError && (
        <ErrorNotice code={readError} onRetry={() => void load()} />
      )}
      {pending && !saving && (
        <button
          type="button"
          className="button button-secondary"
          data-testid="kanban-retry"
          disabled={reading}
          onClick={() => void submit(pending)}
        >
          {t('retryMove')}
        </button>
      )}
      {saving && <p role="status">{t('moving')}</p>}
      {saved && (
        <Notice tone="success" testId="kanban-saved">
          {t('moved')}
        </Notice>
      )}
      {reading && page.tasks.length === 0 && <Spinner />}
      <KanbanBoard
        tasks={optimistic ?? page.tasks}
        busy={unavailable}
        onOpen={(task) => onOpen(task.id)}
        canDrop={(task, destination) =>
          !trashedReadOnly &&
          !draftStore.get(projectId).executionIntents[task.id] &&
          commands.placement(task, destination) !== null
        }
        onDrop={(task, destination) =>
          move(task, commands.placement(task, destination))
        }
        renderActions={(task) => {
          if (status === 'archived' || trashedReadOnly) return null;
          const destinations = kanbanLifecycles.flatMap((lifecycle) => {
            const command = commands.lifecycle(task, lifecycle);
            return command ? [{ lifecycle, command }] : [];
          });
          const actions = commands.actions(task);
          const disabled =
            unavailable ||
            !!draftStore.get(projectId).executionIntents[task.id];
          return (
            <details className="kanban-actions">
              <summary
                className="button button-secondary"
                data-testid={`kanban-actions-${task.id}`}
                aria-label={t('moveTask', { title: task.title })}
              >
                {t('move')}
              </summary>
              <div className="kanban-action-options">
                {destinations.length > 0 && (
                  <div role="group" aria-label={t('moveTo')}>
                    <p>{t('moveTo')}</p>
                    {destinations.map(({ lifecycle, command }) => (
                      <button
                        className="text-button"
                        data-testid={`kanban-move-to-${lifecycle}`}
                        key={lifecycle}
                        type="button"
                        disabled={disabled}
                        onClick={(event) => {
                          event.currentTarget
                            .closest('details')
                            ?.removeAttribute('open');
                          move(task, command);
                        }}
                      >
                        {t(lifecycleKey[lifecycle], { ns: 'tasks' })}
                      </button>
                    ))}
                  </div>
                )}
                <div role="group" aria-label={t('structure')}>
                  <p>{t('structure')}</p>
                  {(['up', 'down', 'indent', 'outdent'] as const).map(
                    (name) => (
                      <button
                        className="text-button"
                        data-testid={`kanban-${name === 'up' || name === 'down' ? `move-${name}` : name}`}
                        type="button"
                        key={name}
                        disabled={disabled || !actions[name]}
                        onClick={(event) => {
                          event.currentTarget
                            .closest('details')
                            ?.removeAttribute('open');
                          move(task, actions[name]);
                        }}
                      >
                        {t(name)}
                      </button>
                    ),
                  )}
                </div>
              </div>
            </details>
          );
        }}
        {...(timezone ? { timezone } : {})}
      />
      {page.next_cursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            data-testid="kanban-load-more"
            disabled={reading || saving}
            onClick={() => void load(page.next_cursor ?? undefined)}
          >
            {t(reading ? 'tasks:loadingMore' : 'tasks:loadMore')}
          </button>
        </div>
      )}
    </div>
  );
}
