import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateOnly } from '@arkebraid/i18n';
import {
  ArrowLeft,
  ListChecks,
  LoaderCircle,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  projectSchema,
  taskListResponseSchema,
  taskClaimSchema,
  taskReleaseSchema,
  taskCompleteSchema,
  taskRecoverSchema,
  taskSchema,
  type Task,
} from '@arkebraid/contracts';
import { ApiClient, ApiFailure, aborted } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import {
  DraftStore,
  createTaskPayload,
  editTaskPayload,
  emptyProjectDrafts,
  emptyTaskEditDraft,
  intentFor,
  taskActionIntent,
  taskExecutionIntent,
  taskPatch,
  useProjectDrafts,
  type TaskEditDraft,
  type TaskExecutionBody,
  type TaskExecutionIntent,
  type TaskExecutionKind,
} from './drafts.js';
import type { PreferenceDraft } from './preferences.js';
import { QuestionSection } from './Questions.js';
import { Comments } from './Comments.js';
import {
  SubtaskForm,
  TaskChildren,
  TaskTreeEntry,
  blockingReasons,
  lifecycleKey,
  taskNumber,
} from './TaskHierarchy.js';
import { TaskPlanning } from './TaskPlanning.js';
import { TaskAssignee } from './TaskAssignee.js';
import { KanbanSection } from './KanbanSection.js';
import { TaskDetailPanel, useCompactTaskDetail } from './TaskDetailPanel.js';
import { ProjectViewSaveNotice } from './ProjectViewSaveNotice.js';
import { SavedViewBar, SavedViewPanel, useSavedViews } from './SavedViews.js';
import { taskExecutionAvailability } from './taskExecutionAvailability.js';
import { formatTaskInstant } from './taskInstant.js';
import { taskListQuery } from './taskListQuery.js';
import './task-detail.css';

const pageSize = 25;
const priorityKey = {
  low: 'priorityLow',
  normal: 'priorityNormal',
  high: 'priorityHigh',
  urgent: 'priorityUrgent',
} as const;

type Project = ReturnType<typeof projectSchema.parse>;

export function TaskSection({
  api,
  projectId,
  actorId,
  actorKind,
  status,
  draft,
  draftStore,
  revision,
  linkedTaskId,
}: {
  api: ApiClient;
  projectId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  status: Project['status'];
  draft: PreferenceDraft;
  draftStore: DraftStore;
  revision: number;
  linkedTaskId?: string | undefined;
}) {
  const { t } = useTranslation(['tasks', 'taskPlanning', 'taskMovement']);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const savedViews = useSavedViews(api, projectId, draftStore);
  const { lifecycle, assignee, trashed, mode, expanded, surface, boardSort } =
    projectDrafts.taskView;
  const viewLoaded = projectDrafts.taskViewSave.status !== 'loading';
  const tree =
    mode === 'tree' && lifecycle === '' && assignee === '' && !trashed;
  const openTask = (id: string) => {
    if (linkedTaskId) location.hash = `projects/${projectId}/tasks/${id}`;
    else draftStore.setSelectedTask(projectId, id);
  };
  const expandTask = (id: string, open: boolean) =>
    draftStore.setTaskExpanded(projectId, id, open);
  const creating = projectDrafts.createOpen;
  const openTaskId = linkedTaskId ?? projectDrafts.selectedTaskId;
  const compactDetail = useCompactTaskDetail();
  const more = useRef<AbortController | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const surfaceControl = useRef<HTMLSelectElement>(null);
  const detailWasOpen = useRef(Boolean(openTaskId));

  useLayoutEffect(() => {
    if (!openTaskId && detailWasOpen.current) {
      const target = opener.current;
      opener.current = null;
      if (target?.isConnected && target.getClientRects().length) {
        target.focus();
      } else {
        surfaceControl.current?.focus();
      }
    }
    detailWasOpen.current = Boolean(openTaskId);
  }, [openTaskId]);

  useEffect(() => {
    draftStore.loadTaskView(projectId, api);
  }, [api, draftStore, projectId]);

  useEffect(() => {
    if (
      !viewLoaded ||
      surface === 'board' ||
      savedViews.active.kind === 'ready' ||
      savedViews.active.kind === 'questions'
    )
      return;
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    void api
      .request(
        `/tasks?${taskListQuery({
          projectId,
          actorId,
          limit: pageSize,
          lifecycle,
          assignee,
          trashed,
          tree,
        })}`,
        taskListResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setTasks(response.tasks);
        setCursor(response.next_cursor);
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setError(errorCode(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      more.current?.abort();
    };
  }, [
    api,
    projectId,
    actorId,
    lifecycle,
    assignee,
    trashed,
    tree,
    surface,
    viewLoaded,
    reload,
    revision,
    savedViews.active.kind,
  ]);

  async function loadMore() {
    if (!cursor || busy) return;
    const controller = new AbortController();
    more.current = controller;
    setBusy(true);
    setError(null);
    try {
      const response = await api.request(
        `/tasks?${taskListQuery({
          projectId,
          actorId,
          limit: pageSize,
          lifecycle,
          assignee,
          trashed,
          tree,
          cursor,
        })}`,
        taskListResponseSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setTasks((current) => [
        ...current,
        ...response.tasks.filter(
          (item) => !current.some((existing) => existing.id === item.id),
        ),
      ]);
      setCursor(response.next_cursor);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const closeTask = () => {
    draftStore.setSelectedTask(projectId, null);
    if (linkedTaskId) location.hash = `projects/${projectId}`;
  };
  const detail = openTaskId && (
    <TaskDetailPanel
      compact={compactDetail}
      label={t('taskPlanning:taskDetails')}
      taskId={openTaskId}
      onDismiss={closeTask}
    >
      <TaskDetail
        key={openTaskId}
        api={api}
        projectId={projectId}
        taskId={openTaskId}
        actorId={actorId}
        actorKind={actorKind}
        status={status}
        draft={draft}
        draftStore={draftStore}
        revision={revision}
        writing={status !== 'archived'}
        onBack={closeTask}
        onTaskOpen={openTask}
        onSaved={() => {
          setNotice('taskUpdated');
          setReload((value) => value + 1);
        }}
        onTrashed={() => {
          opener.current = null;
          closeTask();
          setNotice('taskTrashed');
          setReload((value) => value + 1);
        }}
        onRestored={() => {
          setNotice('taskRestored');
          setReload((value) => value + 1);
        }}
      />
    </TaskDetailPanel>
  );

  const overview = (
    <section
      className="content-card task-section"
      aria-label={t('title')}
      hidden={Boolean(openTaskId) && !compactDetail}
      onClickCapture={(event) => {
        // Pointer activation need not focus the button in Safari.
        if (event.target instanceof Element)
          opener.current = event.target.closest('button');
      }}
    >
      <header className="task-workspace-heading">
        <div className="section-heading">
          <ListChecks size={20} aria-hidden="true" />
          <h2>{t('title')}</h2>
        </div>
        {!creating && status !== 'archived' && (
          <button
            type="button"
            className="button button-primary"
            data-testid="new-task-button"
            onClick={() => draftStore.setCreateOpen(projectId, true)}
          >
            <Plus size={18} aria-hidden="true" />
            {t('newTask')}
          </button>
        )}
      </header>
      <ProjectViewSaveNotice
        state={projectDrafts.taskViewSave}
        onRetry={() => draftStore.retryTaskView(projectId)}
        onUseSaved={() => draftStore.keepSavedTaskView(projectId)}
      />
      <SavedViewBar controller={savedViews} />
      {status === 'archived' && (
        <Notice tone="info" testId="tasks-archived-notice">
          {t('archivedNotice')}
        </Notice>
      )}
      {status === 'paused' && (
        <Notice tone="info" testId="tasks-paused-notice">
          {t('pausedNotice')}
        </Notice>
      )}
      {surface === 'list' && error && (
        <ErrorNotice
          code={error}
          onRetry={() => setReload((value) => value + 1)}
          testId="tasks-retry"
        />
      )}
      {notice && (
        <Notice tone="success" testId="task-notice">
          {t(notice)}
        </Notice>
      )}
      {creating && status !== 'archived' && (
        <TaskCreateForm
          api={api}
          projectId={projectId}
          actorId={actorId}
          draftStore={draftStore}
          onCancel={() => draftStore.setCreateOpen(projectId, false)}
          onCreated={(_task, keptOpen) => {
            // Preserve a draft the user typed while the request was pending.
            if (!keptOpen) draftStore.setCreateOpen(projectId, false);
            setNotice('taskCreated');
            setReload((value) => value + 1);
          }}
        />
      )}
      <div className="task-filters">
        <div className="control-field">
          <label htmlFor="task-surface">{t('taskMovement:view')}</label>
          <div className="select-wrap">
            <select
              ref={surfaceControl}
              id="task-surface"
              data-testid="task-surface"
              value={surface}
              onChange={(event) =>
                draftStore.editTaskView(projectId, {
                  surface: event.target.value === 'board' ? 'board' : 'list',
                })
              }
            >
              <option value="list">{t('taskMovement:list')}</option>
              <option value="board">{t('taskMovement:board')}</option>
            </select>
          </div>
        </div>
        {surface === 'board' ? (
          <div className="control-field">
            <label htmlFor="kanban-sort">{t('taskMovement:sort')}</label>
            <div className="select-wrap">
              <select
                id="kanban-sort"
                data-testid="kanban-sort"
                value={boardSort}
                onChange={(event) =>
                  draftStore.editTaskView(projectId, {
                    board_order:
                      event.target.value === 'priority' ? 'priority' : 'manual',
                  })
                }
              >
                <option value="manual">{t('taskMovement:manual')}</option>
                <option value="priority">{t('taskMovement:priority')}</option>
              </select>
            </div>
          </div>
        ) : (
          <>
            <div className="control-field">
              <label htmlFor="task-lifecycle-filter">
                {t('filterLifecycle')}
              </label>
              <div className="select-wrap">
                <select
                  id="task-lifecycle-filter"
                  data-testid="task-lifecycle-filter"
                  value={lifecycle}
                  onChange={(event) =>
                    draftStore.updateTaskView(projectId, {
                      lifecycle: event.target.value as '' | Task['lifecycle'],
                    })
                  }
                >
                  <option value="">{t('filterAll')}</option>
                  {Object.entries(lifecycleKey).map(([value, key]) => (
                    <option key={value} value={value}>
                      {t(key)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="control-field">
              <label htmlFor="task-assignee-filter">
                {t('filterAssignee')}
              </label>
              <div className="select-wrap">
                <select
                  id="task-assignee-filter"
                  data-testid="task-assignee-filter"
                  value={assignee}
                  onChange={(event) =>
                    draftStore.updateTaskView(projectId, {
                      assignee: event.target.value as
                        '' | 'mine' | 'unassigned',
                    })
                  }
                >
                  <option value="">{t('filterAll')}</option>
                  <option value="mine">{t('filterMine')}</option>
                  <option value="unassigned">{t('filterUnassigned')}</option>
                </select>
              </div>
            </div>
            <div className="control-field">
              <label htmlFor="task-trash-filter">{t('trashTitle')}</label>
              <div className="select-wrap">
                <select
                  id="task-trash-filter"
                  data-testid="task-trash-filter"
                  value={trashed ? 'true' : 'false'}
                  onChange={(event) =>
                    draftStore.updateTaskView(projectId, {
                      trashed: event.target.value === 'true',
                    })
                  }
                >
                  <option value="false">{t('hideTrash')}</option>
                  <option value="true">{t('showTrash')}</option>
                </select>
              </div>
            </div>
            <div className="control-field">
              <label htmlFor="task-list-mode">{t('taskPlanning:view')}</label>
              <div className="select-wrap">
                <select
                  id="task-list-mode"
                  data-testid="task-list-mode"
                  value={mode}
                  onChange={(event) =>
                    draftStore.editTaskView(projectId, {
                      list_mode:
                        event.target.value === 'tree' ? 'tree' : 'flat',
                    })
                  }
                >
                  <option value="tree">{t('taskPlanning:tree')}</option>
                  <option value="flat">{t('taskPlanning:flat')}</option>
                </select>
              </div>
            </div>
          </>
        )}
      </div>
      {savedViews.active.kind === 'ready' ||
      savedViews.active.kind === 'questions' ? (
        <SavedViewPanel
          controller={savedViews}
          api={api}
          projectId={projectId}
          locale={draft.locale}
          openTask={openTask}
        />
      ) : surface === 'board' ? (
        <KanbanSection
          api={api}
          projectId={projectId}
          actorId={actorId}
          actorKind={actorKind}
          status={status}
          sort={boardSort}
          filtersActive={savedViews.active.kind === 'saved'}
          lifecycle={lifecycle}
          assignee={assignee}
          trashed={trashed}
          revision={`${revision}:${reload}`}
          onOpen={openTask}
          draftStore={draftStore}
        />
      ) : (
        <>
          {mode === 'tree' && !tree && (
            <p className="field-help">{t('taskPlanning:filterMatches')}</p>
          )}
          {busy && tasks.length === 0 ? (
            <div className="content-loading">
              <Spinner />
            </div>
          ) : tasks.length === 0 && !error ? (
            <div className="empty-state task-empty">
              <span className="empty-icon">
                <ListChecks size={31} aria-hidden="true" />
              </span>
              <h2>{t('emptyTitle')}</h2>
              <p>{t('emptyDescription')}</p>
            </div>
          ) : null}
          {tasks.length > 0 && (
            <ul className="task-list" role="list" aria-label={t('listLabel')}>
              {tasks.map((task) => (
                <li key={task.id}>
                  <TaskTreeEntry
                    api={api}
                    task={task}
                    tree={tree}
                    expanded={expanded}
                    onExpand={expandTask}
                    onOpen={openTask}
                    locale={draft.locale}
                  />
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <div className="load-more">
              <button
                type="button"
                className="button button-secondary"
                onClick={() => void loadMore()}
                disabled={busy}
                data-testid="task-load-more"
              >
                {t(busy ? 'loadingMore' : 'loadMore')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
  return (
    <>
      {viewLoaded ? (
        overview
      ) : (
        <div
          className="content-card task-section"
          hidden={Boolean(openTaskId) && !compactDetail}
          data-testid="project-view-preferences-loading"
        >
          <Spinner />
        </div>
      )}
      {detail}
    </>
  );
}

function TaskCreateForm({
  api,
  projectId,
  actorId,
  draftStore,
  onCreated,
  onCancel,
}: {
  api: ApiClient;
  projectId: string;
  actorId: string;
  draftStore: DraftStore;
  onCreated: (task: Task, keptOpen: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('tasks');
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const create = projectDrafts.create;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    let payload;
    try {
      payload = createTaskPayload(create, actorId, projectId);
    } catch {
      setValidation('titleRequired');
      return;
    }
    const intent = intentFor(projectDrafts.createIntent, payload);
    draftStore.setCreateIntent(projectId, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setValidation(null);
    try {
      const created = await api.request('/tasks', taskSchema, {
        method: 'POST',
        body: payload,
        csrf: true,
        idempotencyKey: intent.key,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      const keptOpen = draftStore.confirmCreate(projectId, intent, actorId);
      onCreated(created, keptOpen);
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      const code = errorCode(failure);
      if (code === 'validation_failed') setValidation('titleRequired');
      else setError(code);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="task-form"
      onSubmit={(event) => void submit(event)}
      noValidate
      data-testid="task-create-form"
    >
      <h3>{t('createTitle')}</h3>
      <p className="field-help">{t('createDescription')}</p>
      {error && <ErrorNotice code={error} testId="task-create-error" />}
      {validation && (
        <Notice
          tone="error"
          testId="task-create-validation"
          id="task-create-validation"
        >
          {t(validation)}
        </Notice>
      )}
      <div className="form-field">
        <label htmlFor="task-create-title">{t('taskTitle')}</label>
        <input
          id="task-create-title"
          data-testid="task-create-title"
          value={create.title}
          maxLength={200}
          required
          aria-invalid={validation !== null}
          aria-describedby={validation ? 'task-create-validation' : undefined}
          onChange={(event) =>
            draftStore.updateCreate(projectId, { title: event.target.value })
          }
        />
        <p className="field-help">{t('taskTitleHint')}</p>
      </div>
      <div className="form-field">
        <label htmlFor="task-create-description">{t('taskDescription')}</label>
        <textarea
          id="task-create-description"
          data-testid="task-create-description"
          value={create.description}
          maxLength={20_000}
          rows={4}
          onChange={(event) =>
            draftStore.updateCreate(projectId, {
              description: event.target.value,
            })
          }
        />
        <p className="field-help">{t('taskDescriptionHint')}</p>
      </div>
      <div className="form-field checkbox-field">
        <label htmlFor="task-create-assign">
          <input
            id="task-create-assign"
            data-testid="task-create-assign"
            type="checkbox"
            checked={create.assignToMe}
            onChange={(event) =>
              draftStore.updateCreate(projectId, {
                assignToMe: event.target.checked,
              })
            }
          />
          {t('assignToMe')}
        </label>
      </div>
      <div className="form-actions">
        <button
          type="submit"
          className="button button-primary"
          data-testid="task-create-submit"
          disabled={busy}
        >
          {busy ? (
            <LoaderCircle size={18} className="spin" aria-hidden="true" />
          ) : null}
          {t(busy ? 'creating' : 'create')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="task-create-cancel"
          onClick={onCancel}
          disabled={busy}
        >
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

function TaskDetail({
  api,
  projectId,
  taskId,
  actorId,
  actorKind,
  status,
  draft,
  draftStore,
  revision,
  writing,
  onBack,
  onTaskOpen,
  onSaved,
  onTrashed,
  onRestored,
}: {
  api: ApiClient;
  projectId: string;
  taskId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  status: Project['status'];
  draft: PreferenceDraft;
  draftStore: DraftStore;
  revision: number;
  writing: boolean;
  onBack: () => void;
  onTaskOpen: (id: string) => void;
  onSaved: () => void;
  onTrashed: () => void;
  onRestored: () => void;
}) {
  const { t } = useTranslation(['tasks', 'taskPlanning']);
  const [task, setTask] = useState<Task | null>(null);
  const [latest, setLatest] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [executionBusy, setExecutionBusy] = useState(false);
  const [recoveryValidation, setRecoveryValidation] = useState<string | null>(
    null,
  );
  const initialized = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const relationRequest = useRef<AbortController | null>(null);
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const stored = projectDrafts.edit[taskId];
  const [edit, setEdit] = useState<TaskEditDraft | null>(stored ?? null);

  useEffect(
    () => () => {
      controller.current?.abort();
      relationRequest.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setTask(null);
    setError(null);
    setConflict(false);
    if (!initialized.current?.startsWith(`${taskId}:`)) setNotice(null);
    void api
      .request(`/tasks/${encodeURIComponent(taskId)}`, taskSchema, {
        signal: request.signal,
      })
      .then((response) => {
        if (request.signal.aborted) return;
        if (response.project_id !== projectId) setError('not_found');
        else setTask(response);
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !request.signal.aborted)
          setError(errorCode(failure));
      });
    return () => request.abort();
  }, [api, projectId, taskId, reload, revision]);

  useEffect(() => {
    if (!task) return;
    const key = `${task.id}:${task.version}`;
    if (initialized.current === key) return;
    initialized.current = key;
    setEdit(stored ?? emptyTaskEditDraft(task, actorId));
    if (stored?.base && stored.base.version !== task.version) {
      setLatest(task);
      setConflict(true);
    }
  }, [task, stored, actorId]);

  function renderDetail(content: ReactNode) {
    return (
      <section className="content-card task-detail" aria-label={t('title')}>
        <button type="button" className="back-link" onClick={onBack}>
          <ArrowLeft size={17} aria-hidden="true" />
          {t('backToTasks')}
        </button>
        <div className="task-detail-content">{content}</div>
      </section>
    );
  }

  if (error && !task) {
    return renderDetail(
      <ErrorNotice
        code={error}
        onRetry={() => setReload((value) => value + 1)}
        testId="task-retry"
      />,
    );
  }
  if (!task) {
    return renderDetail(
      <div className="content-loading">
        <Spinner />
      </div>,
    );
  }

  const item = task;
  const parentId = item.parent_id;
  const current = edit ?? stored ?? emptyTaskEditDraft(item, actorId);
  const isTrashed = item.trashed_at !== null;
  const claim = item.active_claim;
  const ownClaim = claim !== null && claim.principal_id === actorId;
  const foreignClaim = claim !== null && claim.principal_id !== actorId;
  const foreignAssignee =
    item.assignee_id !== null && item.assignee_id !== actorId;
  const execution = projectDrafts.execution[taskId] ?? {
    result: '',
    recoveryReason: '',
    recoveryAction: 'start' as const,
  };
  const executionIntent = projectDrafts.executionIntents[taskId] ?? null;
  const archived = status === 'archived';
  const paused = status === 'paused';
  const blockers = blockingReasons(item);
  const grouping = item.child_count > 0;
  const terminal = item.lifecycle === 'done' || item.lifecycle === 'cancelled';
  const mayTakeOver = !paused && blockers.length === 0;
  const recoveryAction = mayTakeOver ? execution.recoveryAction : 'release';
  const executionDisabled = busy || executionBusy || executionIntent !== null;
  const { canStart, canUnclaimedDone, canClaimDone } =
    taskExecutionAvailability(item, actorId, actorKind, status);
  const canRelease = !isTrashed && !archived && ownClaim;
  // Owner recovery is the only deliberate foreign takeover and always needs a
  // reason. Normal Start/Done never see a foreign assignment or claim.
  const recoveryVisible =
    !grouping &&
    actorKind === 'human' &&
    !isTrashed &&
    !archived &&
    !terminal &&
    (mayTakeOver || claim !== null) &&
    (foreignClaim || (claim === null && foreignAssignee));
  const keptResult =
    execution.result !== '' &&
    execution.result !== item.completion?.result &&
    !canClaimDone &&
    !canUnclaimedDone &&
    !(recoveryVisible && recoveryAction === 'complete');
  const keptReason = !recoveryVisible && execution.recoveryReason !== '';

  function discardNote(
    field: 'result' | 'recoveryReason',
    button: HTMLButtonElement,
  ) {
    button
      .closest('section.task-detail')
      ?.querySelector<HTMLButtonElement>('.back-link')
      ?.focus();
    draftStore.updateExecution(projectId, taskId, { [field]: '' });
  }

  function update(patch: Partial<TaskEditDraft>) {
    const next = { ...current, ...patch, base: current.base ?? item };
    setEdit(next);
    draftStore.setEdit(projectId, taskId, next);
  }

  async function refreshRelations() {
    relationRequest.current?.abort();
    const request = new AbortController();
    relationRequest.current = request;
    try {
      const fresh = await api.request(
        `/tasks/${encodeURIComponent(item.id)}`,
        taskSchema,
        { signal: request.signal },
      );
      if (request.signal.aborted) return;
      if (fresh.project_id !== projectId)
        throw new ApiFailure('not_found', 404);
      setTask((previous) =>
        previous && previous.version > fresh.version ? previous : fresh,
      );
      onSaved();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        [401, 403, 404].includes(failure.status)
      )
        setTask(null);
      setError(errorCode(failure));
    }
  }

  async function mutationFailure(failure: unknown, signal: AbortSignal) {
    if (
      failure instanceof ApiFailure &&
      failure.code === 'conflict_stale_version'
    ) {
      setConflict(true);
      setLatest(null);
      try {
        const fresh = await api.request(
          `/tasks/${encodeURIComponent(item.id)}`,
          taskSchema,
          { signal },
        );
        if (!signal.aborted) setLatest(fresh);
      } catch (refreshFailure) {
        if (!aborted(refreshFailure) && !signal.aborted)
          setError(errorCode(refreshFailure));
      }
    } else setError(errorCode(failure));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (
      busy ||
      executionBusy ||
      isTrashed ||
      conflict ||
      (current.base && current.base.version !== item.version)
    )
      return;
    let patch;
    try {
      patch = taskPatch(editTaskPayload(current, item, actorId));
    } catch {
      setValidation('titleRequired');
      return;
    }
    if (Object.keys(patch).length === 0) {
      setValidation(null);
      setNotice(null);
      return;
    }
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setValidation(null);
    setConflict(false);
    setNotice(null);
    try {
      const updated = await api.request(
        `/tasks/${encodeURIComponent(item.id)}`,
        taskSchema,
        {
          method: 'PATCH',
          body: patch,
          version: item.version,
          csrf: true,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmEdit(projectId, item.id, patch, item, actorId);
      setTask(updated);
      // Keep any text typed while the save was in flight; otherwise seed the
      // local draft from the new server version.
      const remaining = draftStore.get(projectId).edit[item.id];
      const next = remaining
        ? { ...remaining, base: updated }
        : emptyTaskEditDraft(updated, actorId);
      if (remaining) draftStore.setEdit(projectId, item.id, next);
      setEdit(next);
      initialized.current = `${updated.id}:${updated.version}`;
      setNotice('taskUpdated');
      onSaved();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function trash() {
    if (busy || executionBusy) return;
    const intent = taskActionIntent(
      projectDrafts.trashIntents[item.id] ?? null,
      item,
    );
    draftStore.setTrashIntent(projectId, item.id, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.request(`/tasks/${encodeURIComponent(item.id)}`, taskSchema, {
        method: 'DELETE',
        body: {},
        version: intent.payload.expected_version,
        csrf: true,
        idempotencyKey: intent.key,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      draftStore.confirmTrash(projectId, item.id, intent);
      onTrashed();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      )
        draftStore.confirmTrash(projectId, item.id, intent);
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function restore() {
    if (busy || executionBusy) return;
    const intent = taskActionIntent(
      projectDrafts.restoreIntents[item.id] ?? null,
      item,
    );
    draftStore.setRestoreIntent(projectId, item.id, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const restored = await api.request(
        `/tasks/${encodeURIComponent(item.id)}/restore`,
        taskSchema,
        {
          method: 'POST',
          body: {},
          version: intent.payload.expected_version,
          csrf: true,
          idempotencyKey: intent.key,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmRestore(projectId, item.id, intent);
      draftStore.clearEdit(projectId, item.id);
      setTask(restored);
      setEdit(emptyTaskEditDraft(restored, actorId));
      initialized.current = `${restored.id}:${restored.version}`;
      setNotice('taskRestored');
      onRestored();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      )
        draftStore.confirmRestore(projectId, item.id, intent);
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function runExecution(
    kind: TaskExecutionKind,
    body: TaskExecutionBody,
    intent: TaskExecutionIntent,
  ) {
    const request = new AbortController();
    controller.current = request;
    setExecutionBusy(true);
    setExecutionError(null);
    setNotice(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(item.id)}/${kind}`,
        taskSchema,
        {
          method: 'POST',
          body,
          version: intent.payload.expected_version,
          csrf: true,
          idempotencyKey: intent.key,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmExecution(projectId, item.id, intent, body);
      setNotice(
        kind === 'claim'
          ? 'taskClaimed'
          : kind === 'release'
            ? 'taskReleased'
            : kind === 'recover'
              ? 'taskRecovered'
              : 'taskCompleted',
      );
      onSaved();
      // A historical idempotency replay can return a stale task; resync the
      // current detail so the UI does not revive an invalidated run.
      setReload((value) => value + 1);
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      setExecutionError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      ) {
        // Definitive: retire the intent; the user must form a new one after
        // seeing the reloaded current state.
        draftStore.retireExecutionIntent(projectId, item.id, intent);
        setReload((value) => value + 1);
      }
      // Uncertain (network/5xx): keep the original intent for an exact retry.
    } finally {
      if (!request.signal.aborted) setExecutionBusy(false);
    }
  }

  async function sendExecution(
    kind: TaskExecutionKind,
    body: TaskExecutionBody,
  ) {
    if (
      executionBusy ||
      busy ||
      draftStore.get(projectId).executionIntents[item.id]
    )
      return;
    const checked = {
      claim: taskClaimSchema,
      release: taskReleaseSchema,
      complete: taskCompleteSchema,
      recover: taskRecoverSchema,
    }[kind].safeParse(body);
    if (!checked.success) {
      setExecutionError('validation_failed');
      return;
    }
    body = checked.data;
    const intent = taskExecutionIntent(null, item, kind, body);
    draftStore.setExecutionIntent(projectId, item.id, intent);
    await runExecution(kind, body, intent);
  }

  async function retryExecution() {
    if (executionBusy || !executionIntent) return;
    // Resend the stored payload exactly: same key, version and generation.
    await runExecution(
      executionIntent.payload.kind,
      executionIntent.payload.body,
      executionIntent,
    );
  }

  function submitClaim() {
    void sendExecution('claim', {});
  }

  function submitRelease() {
    if (!claim) return;
    void sendExecution('release', { generation: claim.generation });
  }

  function submitComplete() {
    if (ownClaim && claim) {
      void sendExecution('complete', {
        mode: 'claimed',
        generation: claim.generation,
        result: execution.result,
      });
      return;
    }
    void sendExecution('complete', {
      mode: grouping ? 'grouping' : 'quick',
      result: execution.result,
    });
  }

  function submitRecovery() {
    if (execution.recoveryReason.trim() === '') {
      setRecoveryValidation('recoveryReasonRequired');
      return;
    }
    setRecoveryValidation(null);
    if (paused && recoveryAction !== 'release') {
      setRecoveryValidation('pausedExecution');
      return;
    }
    if (recoveryAction === 'release') {
      if (!claim) {
        setRecoveryValidation('releaseUnavailable');
        return;
      }
      void sendExecution('recover', {
        action: 'release',
        generation: claim.generation,
        reason: execution.recoveryReason,
      });
      return;
    }
    if (recoveryAction === 'start') {
      void sendExecution('recover', {
        action: 'start',
        generation: claim?.generation ?? null,
        reason: execution.recoveryReason,
      });
      return;
    }
    void sendExecution('recover', {
      action: 'complete',
      generation: claim?.generation ?? null,
      reason: execution.recoveryReason,
      result: execution.result,
    });
  }

  return renderDetail(
    <>
      <div className="task-detail-heading">
        <div>
          <p className="task-number task-number-large">
            {t('taskNumber', {
              number: taskNumber(draft.locale, item.number),
            })}
          </p>
          <h2 className="task-detail-title">{item.title}</h2>
        </div>
        <span className={`status-pill status-${item.lifecycle}`}>
          {t(lifecycleKey[item.lifecycle])}
        </span>
      </div>
      {notice && (
        <Notice tone="success" testId="task-detail-notice">
          {t(notice)}
        </Notice>
      )}
      {error && <ErrorNotice code={error} testId="task-detail-error" />}
      {isTrashed && (
        <Notice tone="info" testId="task-trashed-notice">
          {t('taskTrashed')}
        </Notice>
      )}
      {conflict && (
        <Notice tone="error" testId="task-conflict">
          <p>
            <strong>{t('conflictTitle')}</strong>
          </p>
          <p>{t('conflictDescription')}</p>
          <div className="notice-actions">
            <button
              type="button"
              className="text-button"
              data-testid="task-conflict-latest"
              disabled={!latest}
              onClick={() => {
                if (!latest) return;
                const next = emptyTaskEditDraft(latest, actorId);
                draftStore.setEdit(projectId, taskId, next);
                setTask(latest);
                setEdit(next);
                initialized.current = `${latest.id}:${latest.version}`;
                setLatest(null);
                setConflict(false);
                setNotice(null);
              }}
            >
              {t('useLatest')}
            </button>
            <button
              type="button"
              className="text-button"
              data-testid="task-conflict-keep"
              disabled={!latest}
              onClick={() => {
                if (!latest) return;
                // Rebase only the caller's changed fields; preserve unrelated concurrent edits.
                const changed = editTaskPayload(
                  current,
                  current.base ?? item,
                  actorId,
                );
                const next = emptyTaskEditDraft(
                  Object.assign({}, latest, changed),
                  actorId,
                );
                if (
                  current.assigneeMode === 'participant' &&
                  changed.assignee_id
                ) {
                  next.assigneeMode = current.assigneeMode;
                  next.assigneeId = changed.assignee_id;
                  if (current.assigneeLabel !== undefined) {
                    next.assigneeLabel = current.assigneeLabel;
                  }
                }
                next.base = latest;
                draftStore.setEdit(projectId, taskId, next);
                setTask(latest);
                setEdit(next);
                initialized.current = `${latest.id}:${latest.version}`;
                setLatest(null);
                setConflict(false);
                setNotice(null);
              }}
            >
              {t('keepEditing')}
            </button>
          </div>
        </Notice>
      )}
      <dl className="task-facts">
        <div>
          <dt>{t('assignee')}</dt>
          <dd data-testid="task-detail-assignee">
            {item.assignee?.display_name ?? t('unassigned')}
          </dd>
        </div>
        <div>
          <dt>{t('priority')}</dt>
          <dd>{t(priorityKey[item.priority])}</dd>
        </div>
        <div>
          <dt>{t('position')}</dt>
          <dd>{taskNumber(draft.locale, item.position)}</dd>
        </div>
        <div>
          <dt>{t('dueDate')}</dt>
          <dd data-testid="task-detail-due">
            {item.due_date
              ? formatDateOnly(item.due_date, draft.locale)
              : t('unassigned')}
          </dd>
        </div>
        {item.trashed_at && (
          <div>
            <dt>{t('trashed')}</dt>
            <dd>
              <time dateTime={item.trashed_at}>
                {formatTaskInstant(item.trashed_at, draft)}
              </time>
            </dd>
          </div>
        )}
      </dl>
      {item.completion && (
        <div className="completion-result">
          <p className="field-help">{t('completionResult')}</p>
          <p className="user-content" data-testid="task-completion-result">
            {item.completion.result}
          </p>
        </div>
      )}
      {blockers.map(([code, testId]) => (
        <Notice key={code} tone="info" testId={testId}>
          {t(code, { ns: 'errors' })}
          {code === 'blocked_manual' && item.manual_blocker && (
            <p className="user-content">{item.manual_blocker.reason}</p>
          )}
        </Notice>
      ))}
      {writing && !isTrashed && (
        <section
          className="task-execution"
          aria-label={t('executionTitle')}
          data-testid="task-execution"
        >
          <h3>{t('executionTitle')}</h3>
          {paused && <p className="field-help">{t('pausedExecution')}</p>}
          {claim && (
            <p className="claim-holder" data-testid="task-claim-holder">
              {ownClaim
                ? t('claimHeldByYou')
                : t('claimHeldByName', {
                    name: claim.principal.display_name,
                  })}
            </p>
          )}
          {executionError && (
            <ErrorNotice code={executionError} testId="task-execution-error" />
          )}
          {executionIntent && (
            <div className="execution-actions">
              <p className="field-help" data-testid="task-execution-pending">
                {t('pendingExecution')}
              </p>
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-execution-retry"
                disabled={executionBusy || busy}
                onClick={() => void retryExecution()}
              >
                {t('retry', { ns: 'common' })}
              </button>
            </div>
          )}
          {(canClaimDone || canUnclaimedDone) && (
            <div className="form-field">
              <label htmlFor="task-result">{t('resultLabel')}</label>
              <textarea
                id="task-result"
                data-testid="task-result"
                value={execution.result}
                maxLength={40_000}
                rows={3}
                onChange={(event) =>
                  draftStore.updateExecution(projectId, taskId, {
                    result: event.target.value,
                  })
                }
              />
              <p className="field-help">{t('resultHint')}</p>
            </div>
          )}
          {canStart && (
            <div className="execution-actions">
              <button
                type="button"
                className="button button-primary"
                data-testid="task-start"
                disabled={executionDisabled}
                onClick={submitClaim}
              >
                {t('start')}
              </button>
            </div>
          )}
          {canRelease && (
            <div className="execution-actions">
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-release"
                disabled={executionDisabled}
                onClick={submitRelease}
              >
                {t('release')}
              </button>
              {canClaimDone && (
                <button
                  type="button"
                  className="button button-primary"
                  data-testid="task-done"
                  disabled={executionDisabled}
                  onClick={submitComplete}
                >
                  {t('done')}
                </button>
              )}
            </div>
          )}
          {canUnclaimedDone && (
            <div className="execution-actions">
              <button
                type="button"
                className="button button-primary"
                data-testid="task-done"
                disabled={executionDisabled}
                onClick={submitComplete}
              >
                {t('done')}
              </button>
            </div>
          )}
          {recoveryVisible && (
            <div className="recovery-panel">
              <h4>{t('recoveryTitle')}</h4>
              <p className="field-help">{t('recoveryDescription')}</p>
              {recoveryValidation && (
                <Notice
                  tone="error"
                  testId="recovery-validation"
                  id="recovery-validation"
                >
                  {t(recoveryValidation)}
                </Notice>
              )}
              <div className="form-field">
                <label htmlFor="recovery-action">{t('recoveryAction')}</label>
                <div className="select-wrap">
                  <select
                    id="recovery-action"
                    data-testid="recovery-action"
                    value={recoveryAction}
                    onChange={(event) =>
                      draftStore.updateExecution(projectId, taskId, {
                        recoveryAction: event.target.value as
                          'release' | 'start' | 'complete',
                      })
                    }
                  >
                    <option value="release" disabled={claim === null}>
                      {t('recoveryRelease')}
                    </option>
                    {mayTakeOver && (
                      <option value="start">{t('recoveryStart')}</option>
                    )}
                    {mayTakeOver && (
                      <option value="complete">{t('recoveryComplete')}</option>
                    )}
                  </select>
                </div>
              </div>
              {recoveryAction === 'release' && claim === null && (
                <p className="field-help">{t('releaseUnavailable')}</p>
              )}
              <div className="form-field">
                <label htmlFor="recovery-reason">{t('recoveryReason')}</label>
                <textarea
                  id="recovery-reason"
                  data-testid="recovery-reason"
                  value={execution.recoveryReason}
                  maxLength={2_000}
                  rows={3}
                  required
                  aria-invalid={recoveryValidation !== null}
                  aria-describedby={
                    recoveryValidation ? 'recovery-validation' : undefined
                  }
                  onChange={(event) => {
                    setRecoveryValidation(null);
                    draftStore.updateExecution(projectId, taskId, {
                      recoveryReason: event.target.value,
                    });
                  }}
                />
                <p className="field-help">{t('recoveryReasonHint')}</p>
              </div>
              {recoveryAction === 'complete' && (
                <div className="form-field">
                  <label htmlFor="recovery-result">{t('resultLabel')}</label>
                  <textarea
                    id="recovery-result"
                    data-testid="recovery-result"
                    value={execution.result}
                    maxLength={40_000}
                    rows={3}
                    onChange={(event) =>
                      draftStore.updateExecution(projectId, taskId, {
                        result: event.target.value,
                      })
                    }
                  />
                </div>
              )}
              <div className="form-actions">
                <button
                  type="button"
                  className="button button-primary"
                  data-testid="recovery-submit"
                  disabled={
                    executionDisabled ||
                    (recoveryAction === 'release' && claim === null)
                  }
                  onClick={submitRecovery}
                >
                  {t('recoverySubmit')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      {(keptResult || keptReason) && (
        <section
          className="task-local-drafts"
          aria-label={t('retainedDraftTitle')}
        >
          <h3>{t('retainedDraftTitle')}</h3>
          <p className="field-help" id="task-retained-notes-help">
            {t('retainedDraftHint')}
          </p>
          {keptResult && (
            <div className="form-field">
              <label htmlFor="task-result-draft">{t('resultDraftLabel')}</label>
              <textarea
                id="task-result-draft"
                data-testid="task-result-draft"
                value={execution.result}
                readOnly
                rows={3}
                aria-describedby="task-retained-notes-help"
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={executionDisabled}
                onClick={(event) => discardNote('result', event.currentTarget)}
              >
                {t('discardDraft')}
              </button>
            </div>
          )}
          {keptReason && (
            <div className="form-field">
              <label htmlFor="task-recovery-reason-draft">
                {t('reasonDraftLabel')}
              </label>
              <textarea
                id="task-recovery-reason-draft"
                data-testid="task-recovery-reason-draft"
                value={execution.recoveryReason}
                readOnly
                rows={3}
                aria-describedby="task-retained-notes-help"
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={executionDisabled}
                onClick={(event) =>
                  discardNote('recoveryReason', event.currentTarget)
                }
              >
                {t('discardDraft')}
              </button>
            </div>
          )}
        </section>
      )}
      {writing && !isTrashed && (
        <form
          className="task-form"
          onSubmit={(event) => void save(event)}
          noValidate
          data-testid="task-edit-form"
        >
          <h3>{t('editTask')}</h3>
          {validation && (
            <Notice
              tone="error"
              testId="task-edit-validation"
              id="task-edit-validation"
            >
              {t(validation)}
            </Notice>
          )}
          <div className="form-field">
            <label htmlFor="task-edit-title">{t('taskTitle')}</label>
            <input
              id="task-edit-title"
              data-testid="task-edit-title"
              value={current.title}
              maxLength={200}
              required
              aria-invalid={validation !== null}
              onChange={(event) => update({ title: event.target.value })}
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-description">
              {t('taskDescription')}
            </label>
            <textarea
              id="task-edit-description"
              data-testid="task-edit-description"
              value={current.description}
              maxLength={20_000}
              rows={4}
              onChange={(event) => update({ description: event.target.value })}
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-acceptance">
              {t('acceptanceCriteria')}
            </label>
            <textarea
              id="task-edit-acceptance"
              data-testid="task-edit-acceptance"
              value={current.acceptanceCriteria}
              maxLength={20_000}
              rows={3}
              onChange={(event) =>
                update({ acceptanceCriteria: event.target.value })
              }
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-priority">{t('priority')}</label>
            <div className="select-wrap">
              <select
                id="task-edit-priority"
                data-testid="task-edit-priority"
                value={current.priority}
                onChange={(event) =>
                  update({
                    priority: event.target.value as Task['priority'],
                  })
                }
              >
                {Object.entries(priorityKey).map(([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-due">{t('dueDate')}</label>
            <input
              id="task-edit-due"
              data-testid="task-edit-due"
              type="date"
              value={current.dueDate}
              onChange={(event) => update({ dueDate: event.target.value })}
            />
          </div>
          <TaskAssignee
            api={api}
            task={item}
            actorId={actorId}
            value={
              claim !== null || terminal
                ? emptyTaskEditDraft(item, actorId)
                : current
            }
            disabled={claim !== null || terminal}
            onChange={update}
          />
          <div className="form-field checkbox-field">
            <label htmlFor="task-edit-pull">
              <input
                id="task-edit-pull"
                data-testid="task-edit-pull"
                type="checkbox"
                checked={
                  claim !== null || terminal
                    ? item.pull_enabled
                    : current.pullEnabled
                }
                disabled={claim !== null || terminal}
                onChange={(event) =>
                  update({ pullEnabled: event.target.checked })
                }
              />
              {t('pullEnabled')}
            </label>
          </div>
          {item.active_claim !== null && (
            <p className="field-help">{t('claimLocked')}</p>
          )}
          <div className="form-actions">
            <button
              type="submit"
              className="button button-primary"
              data-testid="task-save"
              disabled={busy || executionBusy || conflict}
            >
              {busy ? (
                <LoaderCircle size={18} className="spin" aria-hidden="true" />
              ) : null}
              {t(busy ? 'saving' : 'saveChanges')}
            </button>
          </div>
        </form>
      )}
      {writing &&
        (isTrashed || (claim === null && item.lifecycle !== 'in_progress')) && (
          <div className="task-detail-actions">
            {isTrashed ? (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-restore"
                onClick={() => void restore()}
                disabled={busy || executionBusy}
              >
                <RotateCcw size={18} aria-hidden="true" />
                {t('restore')}
              </button>
            ) : (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-trash"
                onClick={() => void trash()}
                disabled={busy || executionBusy}
              >
                <Trash2 size={18} aria-hidden="true" />
                {t('trash')}
              </button>
            )}
          </div>
        )}
      {(!writing || isTrashed) && (
        <div className="task-readonly">
          {item.description !== '' && (
            <div>
              <p className="field-help">{t('taskDescription')}</p>
              <p className="user-content">{item.description}</p>
            </div>
          )}
          {item.acceptance_criteria !== '' && (
            <div>
              <p className="field-help">{t('acceptanceCriteria')}</p>
              <p className="user-content">{item.acceptance_criteria}</p>
            </div>
          )}
        </div>
      )}
      {(parentId ||
        grouping ||
        (writing && !isTrashed && !terminal && !claim)) && (
        <section
          className="task-related"
          aria-labelledby="task-hierarchy-title"
        >
          <h3 id="task-hierarchy-title">{t('taskPlanning:hierarchy')}</h3>
          {parentId && (
            <button
              type="button"
              className="button button-secondary"
              data-testid="task-open-parent"
              onClick={() => onTaskOpen(parentId)}
            >
              {t('taskPlanning:openParent')}
            </button>
          )}
          {grouping && (
            <TaskChildren
              key={item.version}
              parent={item}
              api={api}
              locale={draft.locale}
              expanded={projectDrafts.taskView.expanded}
              onOpen={onTaskOpen}
              onExpand={(id, open) =>
                draftStore.setTaskExpanded(projectId, id, open)
              }
            />
          )}
          {writing && !isTrashed && !terminal && !claim && (
            <SubtaskForm
              api={api}
              parent={item}
              draftStore={draftStore}
              onChanged={() => void refreshRelations()}
            />
          )}
        </section>
      )}
      <TaskPlanning
        api={api}
        task={item}
        draft={draft}
        draftStore={draftStore}
        canWrite={writing && !isTrashed && !terminal}
        busy={executionDisabled || conflict}
        onTaskOpen={onTaskOpen}
        onChanged={() => void refreshRelations()}
      />
      <Comments
        api={api}
        projectId={projectId}
        target={{ kind: 'task', id: taskId }}
        canWrite={writing && !isTrashed}
        draft={draft}
      />
      <QuestionSection
        api={api}
        projectId={projectId}
        projectStatus={status}
        task={item}
        actorId={actorId}
        draftStore={draftStore}
        onTaskChanged={() => {
          setReload((value) => value + 1);
        }}
      />
    </>,
  );
}
