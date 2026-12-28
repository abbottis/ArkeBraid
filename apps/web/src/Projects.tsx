import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowUpRight,
  FileText,
  Folder,
  FolderOpen,
  LoaderCircle,
  Plus,
  Target,
} from 'lucide-react';
import { projectListResponseSchema, projectSchema } from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import { ApiClient, aborted } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import {
  DraftStore,
  createProjectPayload,
  emptyProjectDrafts,
  intentFor,
  newProjectKey,
  useProjectDrafts,
} from './drafts.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';
import { TaskSection } from './Tasks.js';
import { QuestionDetail, QuestionSection } from './Questions.js';
import { DecisionsSection } from './Decisions.js';
import { AssignedView, InboxPreview } from './ProjectCollaboration.js';
import { IdeasView } from './Ideas.js';
import { ActivityView } from './Activity.js';
import { RecurrenceSection } from './Recurrence.js';
import { TemplatesSection } from './Templates.js';
import { MilestonesSection } from './Milestones.js';
import { CalendarSection } from './Calendar.js';
import { TimelineSection } from './Timeline.js';
import { ProjectSettings } from './ProjectSettings.js';

type Project = ReturnType<typeof projectSchema.parse>;
export type ProjectView =
  | {
      kind:
        | 'tasks'
        | 'questions'
        | 'decisions'
        | 'assigned'
        | 'inbox'
        | 'ideas'
        | 'activity'
        | 'recurrence'
        | 'templates'
        | 'milestones'
        | 'calendar'
        | 'timeline'
        | 'manage';
    }
  | { kind: 'question'; questionId: string }
  | { kind: 'task'; taskId: string }
  | { kind: 'idea'; ideaId: string }
  | { kind: 'milestone'; milestoneId: string };
const statusKey = {
  active: 'statusActive',
  paused: 'statusPaused',
  archived: 'statusArchived',
} as const;

function Updated({ item, draft }: { item: Project; draft: PreferenceDraft }) {
  const { t } = useTranslation('projects');
  const date = formatInstant(
    item.updated_at,
    draft.locale,
    validTimezone(draft.timezone) ? draft.timezone : 'UTC',
  );
  return <time dateTime={item.updated_at}>{t('updatedAt', { date })}</time>;
}

export function ProjectList({
  api,
  workspaceRole = 'owner',
  draft,
  revision,
  draftStore,
}: {
  api: ApiClient;
  workspaceRole?: 'owner' | 'member';
  draft: PreferenceDraft;
  revision: number;
  draftStore: DraftStore;
}) {
  const { t } = useTranslation('projects');
  const [items, setItems] = useState<Project[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const projectDrafts =
    useProjectDrafts(draftStore)[newProjectKey] ?? emptyProjectDrafts();
  const creating = projectDrafts.createOpen;
  const moreController = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    void api
      .request('/projects?limit=25', projectListResponseSchema, {
        signal: controller.signal,
      })
      .then((response) => {
        if (controller.signal.aborted) return;
        setItems(response.projects);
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
      moreController.current?.abort();
    };
  }, [api, reload, revision]);
  async function more() {
    if (!cursor || busy) return;
    const controller = new AbortController();
    moreController.current = controller;
    setBusy(true);
    setError(null);
    try {
      const response = await api.request(
        `/projects?limit=25&cursor=${encodeURIComponent(cursor)}`,
        projectListResponseSchema,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setItems((current) => [
          ...current,
          ...response.projects.filter(
            (item) => !current.some((existing) => existing.id === item.id),
          ),
        ]);
        setCursor(response.next_cursor);
      }
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1 id="page-title" tabIndex={-1}>
            {t('title')}
          </h1>
          <p className="page-description">{t('subtitle')}</p>
        </div>
        {!busy && items.length > 0 && (
          <span className="count-pill">
            {t('projectCount', { count: items.length })}
          </span>
        )}
      </div>
      {error && (
        <ErrorNotice
          code={error}
          onRetry={() => setReload((value) => value + 1)}
          testId="projects-retry"
        />
      )}
      {workspaceRole === 'owner' && (
        <div className="project-create">
          {!creating ? (
            <button
              type="button"
              className="button button-primary"
              data-testid="new-project-button"
              onClick={() => draftStore.setCreateOpen(newProjectKey, true)}
            >
              <Plus size={18} aria-hidden="true" />
              {t('createProject')}
            </button>
          ) : (
            <ProjectCreateForm
              api={api}
              draftStore={draftStore}
              onCancel={() => draftStore.setCreateOpen(newProjectKey, false)}
              onCreated={(keptOpen) => {
                // Preserve a draft the user typed while the request was pending.
                if (!keptOpen) draftStore.setCreateOpen(newProjectKey, false);
                setReload((value) => value + 1);
              }}
            />
          )}
        </div>
      )}
      {busy && items.length === 0 ? (
        <div className="content-loading">
          <Spinner />
        </div>
      ) : items.length === 0 && !error ? (
        <div className="empty-state">
          <span className="empty-icon">
            <FolderOpen size={31} aria-hidden="true" />
          </span>
          <h2>{t('emptyTitle')}</h2>
          <p>{t('emptyDescription')}</p>
        </div>
      ) : null}
      {items.length > 0 && (
        <div className="project-grid" aria-label={t('listLabel')}>
          {items.map((item) => (
            <a
              className="project-card"
              key={item.id}
              href={`#projects/${item.id}`}
              data-testid={`project-card-${item.id}`}
              aria-label={t('openProject', { name: item.name })}
            >
              <div className="project-card-top">
                <span className="project-icon">
                  <Folder size={22} aria-hidden="true" />
                </span>
                <span className={`status-pill status-${item.status}`}>
                  {t(statusKey[item.status])}
                </span>
              </div>
              <h2>{item.name}</h2>
              <p
                className={`project-summary ${item.description ? '' : 'empty-copy'}`}
              >
                {item.description || t('noDescription')}
              </p>
              <div className="project-card-bottom">
                <Updated item={item} draft={draft} />
                <ArrowUpRight size={18} aria-hidden="true" />
              </div>
            </a>
          ))}
        </div>
      )}
      {cursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            onClick={() => void more()}
            disabled={busy}
            data-testid="project-load-more"
          >
            {t(busy ? 'loadingMore' : 'loadMore')}
          </button>
        </div>
      )}
    </>
  );
}

export function ProjectDetail({
  api,
  id,
  view,
  draft,
  revision,
  actorId,
  actorKind,
  draftStore,
  workspaceRole = 'owner',
}: {
  api: ApiClient;
  id: string;
  view: ProjectView;
  draft: PreferenceDraft;
  revision: number;
  actorId: string;
  actorKind: 'human' | 'agent';
  draftStore: DraftStore;
  workspaceRole?: 'owner' | 'member';
}) {
  const { t } = useTranslation('projects');
  const [item, setItem] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const projectPath = `#projects/${id}`;
  const taskView = view.kind === 'tasks' || view.kind === 'task';
  const milestoneView = view.kind === 'milestones' || view.kind === 'milestone';
  const effectiveRole =
    item?.current_role ?? (workspaceRole === 'owner' ? 'owner' : 'viewer');
  const canMaintain =
    effectiveRole === 'owner' || effectiveRole === 'maintainer';
  const canWrite = effectiveRole !== 'viewer';
  const openTask = (taskId: string) => {
    draftStore.setSelectedTask(id, taskId);
    location.hash = projectPath;
  };
  const tabs = [
    {
      kind: 'tasks',
      href: projectPath,
      label: t('title', { ns: 'tasks' }),
      testId: 'project-tasks-open',
    },
    {
      kind: 'questions',
      href: `${projectPath}/questions`,
      label: t('projectQuestions'),
      testId: 'project-questions-open',
    },
    {
      kind: 'decisions',
      href: `${projectPath}/decisions`,
      label: t('projectDecisions'),
      testId: 'project-decisions-open',
    },
    {
      kind: 'assigned',
      href: `${projectPath}/assigned`,
      label: t('assignedToMe'),
      testId: 'assigned-view-open',
    },
    {
      kind: 'ideas',
      href: `${projectPath}/ideas`,
      label: t('ideas', { ns: 'projectSettings' }),
      testId: 'project-ideas-open',
    },
    {
      kind: 'activity',
      href: `${projectPath}/activity`,
      label: t('activity', { ns: 'projectSettings' }),
      testId: 'project-activity-open',
    },
    {
      kind: 'recurrence',
      href: `${projectPath}/recurrence`,
      label: t('projectRecurrence'),
      testId: 'project-recurrence-open',
    },
    {
      kind: 'templates',
      href: `${projectPath}/templates`,
      label: t('projectTemplates'),
      testId: 'project-templates-open',
    },
    {
      kind: 'milestones',
      href: `${projectPath}/milestones`,
      label: t('projectMilestones'),
      testId: 'project-milestones-open',
    },
    {
      kind: 'calendar',
      href: `${projectPath}/calendar`,
      label: t('projectCalendar'),
      testId: 'project-calendar-open',
    },
    {
      kind: 'timeline',
      href: `${projectPath}/timeline`,
      label: t('projectTimeline'),
      testId: 'project-timeline-open',
    },
    ...(canMaintain
      ? [
          {
            kind: 'manage',
            href: `${projectPath}/manage`,
            label: t('manage', { ns: 'projectSettings' }),
            testId: 'project-manage-open',
          },
        ]
      : []),
    ...(actorKind === 'human'
      ? [
          {
            kind: 'inbox',
            href: `${projectPath}/inbox`,
            label: t('inboxPreview'),
            testId: 'inbox-preview-open',
          },
        ]
      : []),
  ];
  useEffect(() => {
    const controller = new AbortController();
    setItem(null);
    setError(null);
    void api
      .request(`/projects/${encodeURIComponent(id)}`, projectSchema, {
        signal: controller.signal,
      })
      .then((response) => {
        if (!controller.signal.aborted) setItem(response);
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setError(errorCode(failure));
      });
    return () => controller.abort();
  }, [api, id, reload, revision]);
  return (
    <div data-testid="project-detail">
      <a className="back-link" href="#projects">
        <ArrowLeft size={17} aria-hidden="true" />
        {t('backToProjects')}
      </a>
      <div className="page-heading detail-heading project-heading">
        <div>
          <h1 id="page-title" tabIndex={-1}>
            {item?.name ?? t('title')}
          </h1>
          {item && (
            <p className="page-description">
              <Updated item={item} draft={draft} />
            </p>
          )}
        </div>
        {item && (
          <span className={`status-pill status-${item.status}`}>
            {t(statusKey[item.status])}
          </span>
        )}
      </div>
      {error ? (
        <ErrorNotice
          code={error}
          onRetry={() => setReload((value) => value + 1)}
          testId="project-retry"
        />
      ) : !item ? (
        <div className="content-loading">
          <Spinner />
        </div>
      ) : null}
      {item && !canWrite && (
        <Notice tone="info" testId="project-viewer-notice">
          {t('readOnlyNotice', { ns: 'projectSettings' })}
        </Notice>
      )}
      {item && (
        <nav className="project-view-nav" aria-label={t('title')}>
          {tabs.map((tab) => (
            <a
              key={tab.kind}
              className="button button-secondary"
              href={tab.href}
              aria-current={
                tab.kind === view.kind ||
                (tab.kind === 'tasks' && taskView) ||
                (tab.kind === 'questions' && view.kind === 'question') ||
                (tab.kind === 'ideas' && view.kind === 'idea') ||
                (tab.kind === 'milestones' && milestoneView)
                  ? 'page'
                  : undefined
              }
              data-testid={tab.testId}
            >
              {tab.label}
            </a>
          ))}
        </nav>
      )}
      {item && taskView && (
        <details className="project-context">
          <summary>{t('projectContext')}</summary>
          <div className="project-detail-grid">
            <section className="project-context-item">
              <div className="section-heading">
                <FileText size={20} aria-hidden="true" />
                <h2>{t('description')}</h2>
              </div>
              <p
                className={`user-content ${item.description ? '' : 'empty-copy'}`}
              >
                {item.description || t('noDescription')}
              </p>
            </section>
            <section className="project-context-item">
              <div className="section-heading">
                <Target size={20} aria-hidden="true" />
                <h2>{t('objective')}</h2>
              </div>
              <p
                className={`user-content ${item.objective ? '' : 'empty-copy'}`}
              >
                {item.objective || t('noObjective')}
              </p>
            </section>
            <section className="project-context-item">
              <div className="section-heading">
                <FileText size={20} aria-hidden="true" />
                <h2>{t('workingRules')}</h2>
              </div>
              <p
                className={`user-content ${item.working_rules ? '' : 'empty-copy'}`}
              >
                {item.working_rules || t('noWorkingRules')}
              </p>
            </section>
          </div>
        </details>
      )}
      {item && taskView && (
        <TaskSection
          api={api}
          projectId={item.id}
          actorId={actorId}
          actorKind={actorKind}
          status={item.status}
          canWrite={canWrite}
          canVerify={canMaintain && actorKind === 'human'}
          draft={draft}
          draftStore={draftStore}
          revision={revision}
          linkedTaskId={view.kind === 'task' ? view.taskId : undefined}
        />
      )}
      {item && view.kind === 'questions' && (
        <QuestionSection
          api={api}
          projectId={item.id}
          projectStatus={item.status}
          actorId={actorId}
          draftStore={draftStore}
        />
      )}
      {item && view.kind === 'decisions' && (
        <DecisionsSection
          api={api}
          projectId={item.id}
          actorId={actorId}
          actorKind={actorKind}
          projectStatus={item.status}
          draft={draft}
        />
      )}
      {item && view.kind === 'question' && (
        <QuestionDetail
          api={api}
          projectId={item.id}
          projectStatus={item.status}
          questionId={view.questionId}
          actorId={actorId}
          draftStore={draftStore}
          draft={draft}
        />
      )}
      {item && view.kind === 'assigned' && (
        <AssignedView
          api={api}
          projectId={item.id}
          actorId={actorId}
          draft={draft}
          onTaskOpen={openTask}
        />
      )}
      {item && view.kind === 'inbox' && actorKind === 'human' && (
        <InboxPreview api={api} projectId={item.id} draft={draft} />
      )}
      {item && (view.kind === 'ideas' || view.kind === 'idea') && (
        <IdeasView
          api={api}
          projectId={item.id}
          projectStatus={item.status}
          draft={draft}
          {...(view.kind === 'idea' ? { ideaId: view.ideaId } : {})}
          onTaskOpen={openTask}
        />
      )}
      {item && view.kind === 'activity' && (
        <ActivityView
          api={api}
          projectId={item.id}
          draft={draft}
          onTaskOpen={openTask}
        />
      )}
      {item && view.kind === 'recurrence' && (
        <RecurrenceSection
          api={api}
          projectId={item.id}
          actorId={actorId}
          actorKind={actorKind}
          projectStatus={item.status}
          canWrite={canWrite}
          draft={draft}
        />
      )}
      {item && view.kind === 'templates' && (
        <TemplatesSection
          api={api}
          projectId={item.id}
          projectStatus={item.status}
          canWrite={canWrite && item.status !== 'archived'}
          workspaceRole={workspaceRole}
          onOpenTask={openTask}
          onOpenProject={(projectId) => {
            location.hash = `#projects/${projectId}`;
          }}
        />
      )}
      {item && milestoneView && (
        <MilestonesSection
          key={item.id}
          api={api}
          projectId={item.id}
          projectStatus={item.status}
          canWrite={canWrite && actorKind === 'human'}
          draft={draft}
          initialMilestoneId={
            view.kind === 'milestone' ? view.milestoneId : undefined
          }
          onOpenTask={openTask}
        />
      )}
      {item && view.kind === 'calendar' && (
        <CalendarSection
          api={api}
          projectId={item.id}
          draft={draft}
          onOpenTask={openTask}
        />
      )}
      {item && view.kind === 'timeline' && (
        <TimelineSection
          api={api}
          projectId={item.id}
          draft={draft}
          onOpenTask={openTask}
        />
      )}
      {item && view.kind === 'manage' && (
        <ProjectSettings
          api={api}
          item={item}
          onChange={setItem}
          workspaceRole={workspaceRole}
        />
      )}
    </div>
  );
}

function ProjectCreateForm({
  api,
  draftStore,
  onCreated,
  onCancel,
}: {
  api: ApiClient;
  draftStore: DraftStore;
  onCreated: (keptOpen: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('projects');
  const projectDrafts =
    useProjectDrafts(draftStore)[newProjectKey] ?? emptyProjectDrafts();
  const create = projectDrafts.project;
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
      payload = createProjectPayload(create);
    } catch {
      setValidation('nameRequired');
      return;
    }
    const intent = intentFor(projectDrafts.projectIntent, payload);
    draftStore.setProjectCreateIntent(intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setValidation(null);
    try {
      await api.request('/projects', projectSchema, {
        method: 'POST',
        body: payload,
        csrf: true,
        idempotencyKey: intent.key,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      const keptOpen = draftStore.confirmProjectCreate(intent);
      onCreated(keptOpen);
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      const code = errorCode(failure);
      if (code === 'validation_failed') setValidation('nameRequired');
      else setError(code);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="content-card project-create-form"
      onSubmit={(event) => void submit(event)}
      noValidate
      data-testid="project-create-form"
    >
      <div className="section-heading">
        <Folder size={20} aria-hidden="true" />
        <h2>{t('createProjectTitle')}</h2>
      </div>
      <p className="field-help">{t('createProjectDescription')}</p>
      {error && <ErrorNotice code={error} testId="project-create-error" />}
      {validation && (
        <Notice
          tone="error"
          testId="project-create-validation"
          id="project-create-validation"
        >
          {t(validation)}
        </Notice>
      )}
      <div className="form-field">
        <label htmlFor="project-name">{t('projectName')}</label>
        <input
          id="project-name"
          aria-describedby={
            validation ? 'project-create-validation' : undefined
          }
          data-testid="project-name"
          value={create.name}
          maxLength={200}
          required
          autoFocus
          aria-invalid={validation !== null}
          onChange={(event) =>
            draftStore.updateProjectCreate({ name: event.target.value })
          }
        />
        <p className="field-help">{t('projectNameHint')}</p>
      </div>
      <div className="form-field">
        <label htmlFor="project-description">{t('description')}</label>
        <textarea
          id="project-description"
          data-testid="project-description"
          value={create.description}
          maxLength={20_000}
          rows={3}
          onChange={(event) =>
            draftStore.updateProjectCreate({ description: event.target.value })
          }
        />
      </div>
      <div className="form-field">
        <label htmlFor="project-objective">{t('objective')}</label>
        <textarea
          id="project-objective"
          data-testid="project-objective"
          value={create.objective}
          maxLength={20_000}
          rows={3}
          onChange={(event) =>
            draftStore.updateProjectCreate({ objective: event.target.value })
          }
        />
      </div>
      <div className="form-field">
        <label htmlFor="project-working-rules">{t('workingRules')}</label>
        <textarea
          id="project-working-rules"
          data-testid="project-working-rules"
          value={create.workingRules}
          maxLength={20_000}
          rows={3}
          onChange={(event) =>
            draftStore.updateProjectCreate({ workingRules: event.target.value })
          }
        />
      </div>
      <div className="form-actions">
        <button
          type="submit"
          className="button button-primary"
          data-testid="project-create-submit"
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
          data-testid="project-create-cancel"
          onClick={onCancel}
          disabled={busy}
        >
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
