import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ListChecks, Plus } from 'lucide-react';
import {
  projectLabelListResponseSchema,
  taskListResponseSchema,
  type ProjectLabel,
  type Task,
} from '@arkebraid/contracts';
import { ApiClient, aborted } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import { DraftStore, emptyProjectDrafts, useProjectDrafts } from './drafts.js';
import type { PreferenceDraft } from './preferences.js';
import { TaskTreeEntry } from './TaskHierarchy.js';
import { TaskCreateForm } from './TaskCreateForm.js';
import { TaskFiltersBar } from './TaskFiltersBar.js';
import { KanbanSection } from './KanbanSection.js';
import { TaskDetailPanel, useCompactTaskDetail } from './TaskDetailPanel.js';
import { ProjectViewSaveNotice } from './ProjectViewSaveNotice.js';
import { SavedViewBar, SavedViewPanel, useSavedViews } from './SavedViews.js';
import { taskListQuery } from './taskListQuery.js';
import { TaskDetail, type Project } from './TaskDetail.js';
import { TaskDecisionLinks } from './Decisions.js';
import './task-detail.css';

const pageSize = 25;

export function TaskSection({
  api,
  projectId,
  actorId,
  actorKind,
  status,
  canWrite,
  canVerify,
  draft,
  draftStore,
  revision,
  linkedTaskId,
  decisions,
}: {
  api: ApiClient;
  projectId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  status: Project['status'];
  /** Effective project writer role. Viewers never receive evidence write forms. */
  canWrite: boolean;
  /** Effective human project role may verify another principal's submission. */
  canVerify: boolean;
  draft: PreferenceDraft;
  draftStore: DraftStore;
  revision: number;
  linkedTaskId?: string | undefined;
  decisions?: ReactNode | undefined;
}) {
  const { t } = useTranslation(['tasks', 'taskPlanning', 'taskMovement']);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [projectLabels, setProjectLabels] = useState<ProjectLabel[]>([]);
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const savedViews = useSavedViews(api, projectId, draftStore);
  const {
    lifecycle,
    assignee,
    labelId,
    triage,
    trashed,
    mode,
    expanded,
    surface,
    boardSort,
  } = projectDrafts.taskView;
  const viewLoaded = projectDrafts.taskViewSave.status !== 'loading';
  const tree =
    mode === 'tree' &&
    lifecycle === '' &&
    assignee === '' &&
    labelId === '' &&
    triage === '' &&
    !trashed;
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
    const controller = new AbortController();
    void api
      .request(
        `/projects/${projectId}/labels`,
        projectLabelListResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (!controller.signal.aborted) setProjectLabels(response.labels);
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setProjectLabels([]);
      });
    return () => controller.abort();
  }, [api, projectId]);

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
          labelId,
          triage,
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
    labelId,
    triage,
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
          labelId,
          triage,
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
        projectLabels={projectLabels}
        writing={status !== 'archived'}
        canWrite={canWrite}
        canVerify={canVerify}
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
        decisions={
          decisions ?? (
            <TaskDecisionLinks
              api={api}
              projectId={projectId}
              taskId={openTaskId}
            />
          )
        }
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
      <TaskFiltersBar
        surfaceControlRef={surfaceControl}
        surface={surface}
        boardSort={boardSort}
        lifecycle={lifecycle}
        assignee={assignee}
        trashed={trashed}
        mode={mode}
        labelId={labelId}
        triage={triage}
        labels={projectLabels}
        onSurfaceChange={(next) =>
          draftStore.editTaskView(projectId, { surface: next })
        }
        onBoardSortChange={(next) =>
          draftStore.editTaskView(projectId, { board_order: next })
        }
        onLifecycleChange={(next) =>
          draftStore.updateTaskView(projectId, { lifecycle: next })
        }
        onAssigneeChange={(next) =>
          draftStore.updateTaskView(projectId, { assignee: next })
        }
        onTrashedChange={(next) =>
          draftStore.updateTaskView(projectId, { trashed: next })
        }
        onModeChange={(next) =>
          draftStore.editTaskView(projectId, { list_mode: next })
        }
        onLabelChange={(next) =>
          draftStore.updateTaskView(projectId, { labelId: next })
        }
        onTriageChange={(next) =>
          draftStore.updateTaskView(projectId, { triage: next })
        }
      />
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
          labelId={labelId}
          triage={triage}
          trashed={trashed}
          revision={`${revision}:${reload}`}
          onOpen={openTask}
          draftStore={draftStore}
          timezone={draft.timezone}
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
                    timezone={draft.timezone}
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
