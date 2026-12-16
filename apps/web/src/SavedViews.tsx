import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { BookmarkPlus, X } from 'lucide-react';
import {
  questionListResponseSchema,
  readyTaskResponseSchema,
  savedViewCreateSchema,
  savedViewListResponseSchema,
  savedViewNameSchema,
  savedViewResponseSchema,
  type Question,
  type SavedView,
  type SavedViewCreate,
  type Task,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import {
  emptyProjectDrafts,
  intentFor,
  newIdempotencyKey,
  useProjectDrafts,
  type DraftStore,
  type SubmittedIntent,
} from './drafts.js';
import { lifecycleKey, taskNumber } from './TaskHierarchy.js';

/**
 * Resolves the exact request to send. An unchanged payload keeps the stored
 * idempotency key and body (uncertain retry), while any edit starts a new one.
 */
export function savedViewSubmission(
  current: SubmittedIntent | null,
  body: SavedViewCreate,
): { intent: SubmittedIntent; body: SavedViewCreate } {
  const intent = intentFor(current, body);
  return { intent, body: intent.payload as SavedViewCreate };
}

type ActiveView =
  | { kind: 'custom' }
  | { kind: 'ready' }
  | { kind: 'questions' }
  | { kind: 'saved'; id: string };

export interface SavedViewsController {
  active: ActiveView;
  selectedChip: ActiveView | null;
  views: SavedView[];
  loading: boolean;
  loadError: string | null;
  saveOpen: boolean;
  saving: boolean;
  saveError: string | null;
  /** True while a submitted view still has an unresolved outcome. */
  savePending: boolean;
  removeError: string | null;
  name: string;
  setName: (value: string) => void;
  openSave: () => void;
  cancelSave: () => void;
  save: (event: FormEvent) => void;
  activateAll: () => void;
  activateBuiltIn: (kind: 'ready' | 'questions') => void;
  activateSaved: (view: SavedView) => void;
  remove: (view: SavedView) => void;
  refresh: () => void;
}

/**
 * Personal named views store only the supported filter fields and presentation
 * choices. They never persist task contents or a snapshot of results.
 */
export function useSavedViews(
  api: ApiClient,
  projectId: string,
  draftStore: DraftStore,
): SavedViewsController {
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const taskView = projectDrafts.taskView;
  const [active, setActive] = useState<ActiveView>({ kind: 'custom' });
  const [views, setViews] = useState<SavedView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A pending intent from an earlier navigation/remount reopens the form with
  // its authored name so the exact submitted request can be retried.
  const [saveOpen, setSaveOpen] = useState(
    () => projectDrafts.savedView.intent !== null,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [name, setName] = useState(() => projectDrafts.savedView.name);
  const listRequest = useRef<AbortController | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const removeRequest = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      listRequest.current?.abort();
      saveRequest.current?.abort();
      removeRequest.current?.abort();
    },
    [],
  );

  async function refresh() {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await api.request(
        `/projects/${projectId}/saved-views`,
        savedViewListResponseSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setViews(response.views);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setLoadError(errorCode(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // The controller tracks the latest request; reload only on project change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, projectId]);

  function activateAll() {
    draftStore.updateTaskView(projectId, {
      lifecycle: '',
      assignee: '',
      labelId: '',
      triage: '',
      trashed: false,
    });
    setActive({ kind: 'custom' });
  }

  function activateBuiltIn(kind: 'ready' | 'questions') {
    draftStore.updateTaskView(projectId, {
      lifecycle: '',
      assignee: '',
      labelId: '',
      triage: '',
      trashed: false,
    });
    setActive({ kind });
  }

  function activateSaved(view: SavedView) {
    draftStore.updateTaskView(projectId, {
      lifecycle: view.filters.lifecycle ?? '',
      assignee: view.filters.assignee ?? '',
      labelId: view.filters.label_ids[0] ?? '',
      triage: view.filters.triage_bucket ?? '',
      trashed: view.filters.trashed ?? false,
    });
    draftStore.editTaskView(projectId, {
      surface: view.presentation.surface ?? 'list',
      list_mode: view.presentation.list_mode ?? 'tree',
      board_order: view.presentation.board_order ?? 'manual',
    });
    setActive({ kind: 'saved', id: view.id });
  }

  function openSave() {
    setName('');
    setSaveError(null);
    setSaveOpen(true);
  }

  function cancelSave() {
    setSaveOpen(false);
    setSaveError(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const parsed = savedViewNameSchema.safeParse(name.trim());
    if (!parsed.success) {
      setSaveError('viewNameInvalid');
      return;
    }
    const filters: SavedViewCreate['filters'] = {};
    if (taskView.lifecycle !== '') filters.lifecycle = taskView.lifecycle;
    if (taskView.assignee !== '') filters.assignee = taskView.assignee;
    if (taskView.trashed) filters.trashed = true;
    filters.label_ids = taskView.labelId ? [taskView.labelId] : [];
    filters.triage_bucket = taskView.triage || null;
    let body;
    try {
      body = savedViewCreateSchema.parse({
        name: parsed.data,
        filters,
        presentation: {
          surface: taskView.surface,
          list_mode: taskView.mode,
          board_order: taskView.boardSort,
        },
      });
    } catch {
      setSaveError('validation_failed');
      return;
    }
    // Reuse the stored intent when the payload is unchanged. An uncertain
    // outcome therefore replays the same idempotency key and exact body;
    // edited fields intentionally produce a fresh intent and key.
    const { intent, body: requestBody } = savedViewSubmission(
      projectDrafts.savedView.intent,
      body,
    );
    draftStore.updateSavedView(projectId, {
      name: parsed.data,
      intent,
    });
    const controller = new AbortController();
    saveRequest.current = controller;
    setSaving(true);
    setSaveError(null);
    try {
      const value = await api.request(
        `/projects/${projectId}/saved-views`,
        savedViewResponseSchema,
        {
          method: 'POST',
          body: requestBody,
          csrf: true,
          idempotencyKey: intent.key,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      draftStore.updateSavedView(projectId, { name: '', intent: null });
      setSaveOpen(false);
      activateSaved(value.view);
      await refresh();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      if (failure instanceof ApiFailure && failure.code === 'validation_failed')
        setSaveError('viewNameInvalid');
      else setSaveError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      ) {
        // Definitive rejection: retire the intent so a new Save is a new
        // request, while the authored name stays available for correction.
        draftStore.clearSavedViewIntent(projectId, intent);
      }
      // Network and server failures keep the exact intent for retry.
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function remove(view: SavedView) {
    const controller = new AbortController();
    removeRequest.current = controller;
    setRemoveError(null);
    try {
      await api.request(
        `/projects/${projectId}/saved-views/${view.id}`,
        { parse: () => undefined },
        {
          method: 'DELETE',
          body: {},
          version: view.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      if (active.kind === 'saved' && active.id === view.id)
        setActive({ kind: 'custom' });
      await refresh();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setRemoveError(errorCode(failure));
      await refresh();
    }
  }

  let selectedChip: ActiveView | null = active;
  if (active.kind === 'saved') {
    const saved = views.find((view) => view.id === active.id);
    if (
      !saved ||
      taskView.lifecycle !== (saved.filters.lifecycle ?? '') ||
      taskView.assignee !== (saved.filters.assignee ?? '') ||
      taskView.trashed !== (saved.filters.trashed ?? false) ||
      (saved.filters.label_ids[0] ?? '') !== taskView.labelId ||
      (saved.filters.triage_bucket ?? '') !== taskView.triage ||
      taskView.surface !== (saved.presentation.surface ?? 'list') ||
      taskView.mode !== (saved.presentation.list_mode ?? 'tree') ||
      taskView.boardSort !== (saved.presentation.board_order ?? 'manual')
    ) {
      selectedChip = null;
    }
  } else if (
    active.kind === 'custom' &&
    (taskView.lifecycle !== '' || taskView.assignee !== '' || taskView.trashed)
  ) {
    selectedChip = null;
  }

  return {
    active,
    selectedChip,
    views,
    loading,
    loadError,
    saveOpen,
    saving,
    saveError,
    removeError,
    name,
    setName,
    openSave,
    cancelSave,
    save,
    activateAll,
    activateBuiltIn,
    activateSaved,
    remove,
    refresh,
    savePending: projectDrafts.savedView.intent !== null,
  };
}

export function SavedViewBar({
  controller,
}: {
  controller: SavedViewsController;
}) {
  const { t } = useTranslation(['tasks', 'errors']);
  const {
    selectedChip,
    views,
    loading,
    loadError,
    saveOpen,
    saving,
    saveError,
    savePending,
    removeError,
    name,
    setName,
    openSave,
    cancelSave,
    save,
    activateAll,
    activateBuiltIn,
    activateSaved,
    remove,
    refresh,
  } = controller;

  return (
    <div className="saved-view-bar" data-testid="saved-view-bar">
      <span className="saved-view-label">{t('savedViewsTitle')}</span>
      <div
        className="saved-view-chips"
        role="group"
        aria-label={t('savedViewsTitle')}
      >
        <button
          type="button"
          className="saved-view-chip"
          aria-pressed={selectedChip?.kind === 'custom'}
          data-testid="saved-view-all"
          onClick={activateAll}
        >
          {t('allTasks')}
        </button>
        <button
          type="button"
          className="saved-view-chip"
          aria-pressed={selectedChip?.kind === 'ready'}
          data-testid="saved-view-ready"
          onClick={() => activateBuiltIn('ready')}
        >
          {t('readyToStart')}
        </button>
        <button
          type="button"
          className="saved-view-chip"
          aria-pressed={selectedChip?.kind === 'questions'}
          data-testid="saved-view-questions"
          onClick={() => activateBuiltIn('questions')}
        >
          {t('questionsForYou')}
        </button>
        {loading ? (
          <Spinner />
        ) : (
          views.map((view) => (
            <span className="saved-view-chip-group" key={view.id}>
              <button
                type="button"
                className="saved-view-chip"
                aria-pressed={
                  selectedChip?.kind === 'saved' && selectedChip.id === view.id
                }
                data-testid={`saved-view-${view.id}`}
                onClick={() => activateSaved(view)}
              >
                {view.name}
              </button>
              <button
                type="button"
                className="saved-view-remove"
                aria-label={t('removeView', { name: view.name })}
                data-testid={`saved-view-remove-${view.id}`}
                onClick={() => remove(view)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          ))
        )}
        <button
          type="button"
          className="saved-view-chip saved-view-save"
          data-testid="saved-view-open"
          onClick={openSave}
        >
          <BookmarkPlus size={15} aria-hidden="true" />
          {t('saveView')}
        </button>
      </div>
      {loadError && (
        <ErrorNotice
          code={loadError}
          onRetry={() => void refresh()}
          testId="saved-views-retry"
        />
      )}
      {removeError && (
        <ErrorNotice code={removeError} id="saved-view-remove-error" />
      )}
      {saveOpen && (
        <form
          className="saved-view-form"
          onSubmit={(event) => void save(event)}
          noValidate
          data-testid="saved-view-form"
        >
          <label htmlFor="saved-view-name">{t('viewName')}</label>
          <input
            id="saved-view-name"
            data-testid="saved-view-name"
            value={name}
            maxLength={80}
            required
            aria-invalid={saveError === 'viewNameInvalid'}
            onChange={(event) => setName(event.target.value)}
          />
          <p className="field-help">{t('viewNameHint')}</p>
          {savePending && (
            <p className="field-help" data-testid="saved-view-pending">
              {t('saveViewRetryHint')}
            </p>
          )}
          {saveError && (
            <Notice tone="error" testId="saved-view-error">
              {saveError === 'viewNameInvalid'
                ? t(saveError)
                : t(saveError, { ns: 'errors' })}
            </Notice>
          )}
          <div className="notice-actions">
            <button
              type="submit"
              className="button button-primary"
              data-testid="saved-view-submit"
              disabled={saving}
            >
              {saving ? t('savingView') : t('save')}
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-testid="saved-view-cancel"
              onClick={cancelSave}
              disabled={saving}
            >
              {t('cancel', { ns: 'common' })}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function ReadyTasks({
  api,
  projectId,
  locale,
  onOpen,
}: {
  api: ApiClient;
  projectId: string;
  locale: string;
  onOpen: (taskId: string) => void;
}) {
  const { t } = useTranslation('tasks');
  const [state, setState] = useState<{
    loading: boolean;
    error: string | null;
    tasks: Task[] | null;
  }>({ loading: true, error: null, tasks: null });

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, error: null, tasks: null });
    void api
      .request(
        `/tasks/ready?${new URLSearchParams({
          project_id: projectId,
          limit: '25',
        }).toString()}`,
        readyTaskResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setState({ loading: false, error: null, tasks: response.tasks });
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setState({
            loading: false,
            error: errorCode(failure),
            tasks: null,
          });
      });
    return () => controller.abort();
  }, [api, projectId]);

  if (state.loading)
    return (
      <div className="content-loading">
        <Spinner />
      </div>
    );
  if (state.error)
    return <ErrorNotice code={state.error} testId="ready-tasks-error" />;
  return (
    <>
      <p className="field-help" data-testid="ready-description">
        {t('readyDescription')}
      </p>
      {state.tasks && state.tasks.length > 0 ? (
        <ul className="task-list" role="list" aria-label={t('readyTitle')}>
          {state.tasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                className="task-row saved-view-task"
                data-testid={`ready-task-${task.id}`}
                onClick={() => onOpen(task.id)}
              >
                <span className="task-row-main">
                  <span className="task-row-title">{task.title}</span>
                  <span className="task-row-meta">
                    {t('taskNumber', {
                      number: taskNumber(locale, task.number),
                    })}
                    {t(lifecycleKey[task.lifecycle])}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-help" data-testid="ready-tasks-empty">
          {t('readyEmpty')}
        </p>
      )}
    </>
  );
}

function QuestionsForYou({
  api,
  projectId,
}: {
  api: ApiClient;
  projectId: string;
}) {
  const { t } = useTranslation(['tasks', 'questions']);
  const [state, setState] = useState<{
    loading: boolean;
    error: string | null;
    questions: Question[] | null;
  }>({ loading: true, error: null, questions: null });

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, error: null, questions: null });
    void api
      .request(
        `/projects/${projectId}/questions?${new URLSearchParams({
          state: 'open',
          addressee_id: 'me',
          limit: '25',
        }).toString()}`,
        questionListResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setState({
          loading: false,
          error: null,
          questions: response.questions,
        });
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setState({
            loading: false,
            error: errorCode(failure),
            questions: null,
          });
      });
    return () => controller.abort();
  }, [api, projectId]);

  if (state.loading)
    return (
      <div className="content-loading">
        <Spinner />
      </div>
    );
  if (state.error)
    return <ErrorNotice code={state.error} testId="questions-for-you-error" />;
  return (
    <>
      <p className="field-help">{t('questionsForYouDescription')}</p>
      {state.questions && state.questions.length > 0 ? (
        <ul
          className="task-list"
          role="list"
          aria-label={t('questionsForYouTitle')}
        >
          {state.questions.map((question) => (
            <li key={question.id}>
              <a
                className="task-row saved-view-task"
                href={`#projects/${projectId}/questions/${question.id}`}
                data-testid={`question-for-you-${question.id}`}
              >
                <span className="task-row-main">
                  <span className="task-row-title">{question.text}</span>
                  <span className="task-row-meta">
                    {t(
                      `status${question.state === 'open' ? 'Open' : 'Answered'}`,
                      {
                        ns: 'questions',
                      },
                    )}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-help" data-testid="questions-for-you-empty">
          {t('questionsForYouEmpty')}
        </p>
      )}
    </>
  );
}

export function SavedViewPanel({
  controller,
  api,
  projectId,
  locale,
  openTask,
}: {
  controller: SavedViewsController;
  api: ApiClient;
  projectId: string;
  locale: string;
  openTask: (taskId: string) => void;
}) {
  const { active } = controller;
  if (active.kind === 'ready')
    return (
      <ReadyTasks
        api={api}
        projectId={projectId}
        locale={locale}
        onOpen={openTask}
      />
    );
  if (active.kind === 'questions')
    return <QuestionsForYou api={api} projectId={projectId} />;
  return null;
}
