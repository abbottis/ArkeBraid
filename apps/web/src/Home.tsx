import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowUpRight, FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  projectListResponseSchema,
  questionListResponseSchema,
  readyTaskResponseSchema,
  reviewQueueSchema,
  taskListResponseSchema,
  type Question,
  type ReadyTask,
  type ReviewQueueItem,
  type Task,
} from '@arkebraid/contracts';
import { aborted, ApiFailure, type ApiClient } from './api.js';
import { errorCode, ErrorNotice, Notice, Spinner } from './components.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';

type Project = ReturnType<
  typeof projectListResponseSchema.parse
>['projects'][number];

type OptionalPage<T> =
  { items: T[]; nextCursor: string | null } | { error: string };

interface ProjectSummary extends Project {
  tasks: Task[];
  questions: Question[];
  readyTasks: ReadyTask[];
  answerableQuestions: Question[];
  moreTasks: boolean;
  moreQuestions: boolean;
  moreReady: boolean;
  moreAnswerable: boolean;
  readyError: string | null;
  answerableError: string | null;
}

const projectPageSize = '6';
const summarySize = '5';
const statusKey = {
  active: 'statusActive',
  paused: 'statusPaused',
  archived: 'statusArchived',
} as const;
const lifecycleKey = {
  open: 'lifecycleOpen',
  in_progress: 'lifecycleInProgress',
  done: 'lifecycleDone',
  cancelled: 'lifecycleCancelled',
} as const;

function optionalPage<T, R>(
  request: Promise<T>,
  pick: (page: T) => { items: R[]; nextCursor: string | null },
): Promise<OptionalPage<R>> {
  return request.then(
    (page) => pick(page),
    (error: unknown) => {
      if (aborted(error)) throw error;
      return { error: errorCode(error) };
    },
  );
}

async function projectSummary(
  api: ApiClient,
  project: Project,
  actorId: string,
  signal: AbortSignal,
): Promise<ProjectSummary | null> {
  const filters = new URLSearchParams({
    project_id: project.id,
    assignee_id: actorId,
    limit: summarySize,
  });
  try {
    const readyRequest = optionalPage(
      api.request(
        `/tasks/ready?project_id=${project.id}&limit=${summarySize}`,
        readyTaskResponseSchema,
        { signal },
      ),
      (page) => ({ items: page.tasks, nextCursor: page.next_cursor }),
    );
    const answerableRequest =
      project.status === 'archived'
        ? Promise.resolve({ items: [] as Question[], nextCursor: null })
        : optionalPage(
            api.request(
              `/projects/${project.id}/questions?state=open&addressee_id=me&limit=${summarySize}`,
              questionListResponseSchema,
              { signal },
            ),
            (page) => ({ items: page.questions, nextCursor: page.next_cursor }),
          );
    const [progress, open, questions, ready, answerable] = await Promise.all([
      api.request(
        `/tasks?${filters}&lifecycle=in_progress`,
        taskListResponseSchema,
        { signal },
      ),
      api.request(`/tasks?${filters}&lifecycle=open`, taskListResponseSchema, {
        signal,
      }),
      api.request(
        `/projects/${project.id}/questions?state=open&limit=${summarySize}`,
        questionListResponseSchema,
        { signal },
      ),
      readyRequest,
      answerableRequest,
    ]);
    const tasks = [...progress.tasks, ...open.tasks];
    const readyError = 'error' in ready ? ready.error : null;
    const answerableError = 'error' in answerable ? answerable.error : null;
    return {
      ...project,
      tasks: tasks.slice(0, Number(summarySize)),
      questions: questions.questions,
      readyTasks: 'error' in ready ? [] : ready.items,
      answerableQuestions: 'error' in answerable ? [] : answerable.items,
      moreTasks:
        tasks.length > Number(summarySize) ||
        progress.next_cursor !== null ||
        open.next_cursor !== null,
      moreQuestions: questions.next_cursor !== null,
      moreReady: 'error' in ready ? false : ready.nextCursor !== null,
      moreAnswerable:
        'error' in answerable ? false : answerable.nextCursor !== null,
      readyError,
      answerableError,
    };
  } catch (error) {
    // A project can become inaccessible between the listing and its reads.
    if (error instanceof ApiFailure && [403, 404].includes(error.status))
      return null;
    throw error;
  }
}

function NextGroup<T>({
  title,
  empty,
  items,
  testId,
  keyOf,
  renderItem,
}: {
  title: string;
  empty: string;
  items: T[];
  testId: string;
  keyOf: (item: T) => string;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <div className="home-next-group" data-testid={testId}>
      <h3 className="home-next-label">{title}</h3>
      {items.length === 0 ? (
        <p className="empty-copy" data-testid={`${testId}-empty`}>
          {empty}
        </p>
      ) : (
        <ul className="task-list" role="list">
          {items.map((item) => (
            <li key={keyOf(item)}>{renderItem(item)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Home({
  api,
  actorId,
  onTaskOpen,
}: {
  api: ApiClient;
  actorId: string;
  onTaskOpen: (projectId: string, taskId: string) => void;
}) {
  const { t, i18n } = useTranslation([
    'workspace',
    'projects',
    'tasks',
    'errors',
  ]);
  const readPage = useCallback<ReadPage<ProjectSummary>>(
    async (client, path, signal) => {
      const params = new URL(path, location.origin).searchParams;
      params.set('limit', projectPageSize);
      const page = await client.request(
        `/projects?${params}`,
        projectListResponseSchema,
        { signal },
      );
      const items = await Promise.all(
        page.projects.map((project) =>
          projectSummary(client, project, actorId, signal),
        ),
      );
      return {
        items: items.filter((item) => item !== null),
        nextCursor: page.next_cursor,
      };
    },
    [actorId],
  );
  const projects = useCollection(api, '/projects', readPage);
  // The queue items are not `id`-addressable, so this projection gets its own
  // bounded read instead of the collection helper.
  const [reviews, setReviews] = useState<ReviewQueueItem[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    api
      .request('/review-queue?limit=5&order=newest', reviewQueueSchema, {
        signal: controller.signal,
      })
      .then((page) => {
        if (!controller.signal.aborted) setReviews(page.items);
      })
      .catch((error) => {
        if (!aborted(error) && !controller.signal.aborted) setReviews([]);
      });
    return () => controller.abort();
  }, [api]);
  const taskGroups = projects.items.filter(
    (project) => project.tasks.length > 0,
  );
  const questionGroups = projects.items.filter(
    (project) => project.questions.length > 0,
  );
  const answerItems = projects.items.flatMap((project) =>
    project.answerableQuestions
      .slice(0, Number(summarySize))
      .map((question) => ({ project, question })),
  );
  const resumeItems = projects.items.flatMap((project) =>
    project.readyTasks
      .filter((task) => task.selection_reason === 'assigned_resume')
      .slice(0, Number(summarySize))
      .map((task) => ({ project, task })),
  );
  const readyItems = projects.items.flatMap((project) =>
    project.readyTasks
      .filter((task) => task.selection_reason !== 'assigned_resume')
      .slice(0, Number(summarySize))
      .map((task) => ({ project, task })),
  );
  const readyErrors = projects.items.flatMap((project) =>
    project.readyError === null
      ? []
      : [{ id: project.id, name: project.name, code: project.readyError }],
  );
  const answerableErrors = projects.items.flatMap((project) =>
    project.answerableError === null
      ? []
      : [{ id: project.id, name: project.name, code: project.answerableError }],
  );
  const truncated = projects.items.some(
    (project) => project.moreReady || project.moreAnswerable,
  );
  const number = new Intl.NumberFormat(i18n.language);
  const showSections =
    projects.items.length > 0 || (!projects.loading && !projects.error);
  return (
    <div data-testid="home-view">
      <div className="page-heading">
        <h1 id="page-title" tabIndex={-1}>
          {t('home')}
        </h1>
      </div>
      {projects.error && (
        <ErrorNotice code={projects.error} onRetry={projects.retry} />
      )}
      {projects.loading && <Spinner />}
      {reviews.length > 0 && (
        <section
          className="content-card home-reviews mb-4"
          aria-labelledby="home-reviews-title"
          data-testid="home-reviews"
        >
          <div className="section-heading mb-3">
            <h2 id="home-reviews-title">{t('tasks:reviewTitle')}</h2>
          </div>
          <ul className="task-list" role="list">
            {reviews.map((item) => (
              <li key={item.request_id}>
                <button
                  type="button"
                  className="task-row"
                  data-testid={`home-review-${item.request_id}`}
                  onClick={() => onTaskOpen(item.project_id, item.task_id)}
                >
                  <span className="task-row-main">
                    <span className="task-row-title">{item.project_name}</span>
                    <span className="task-row-meta">{item.mode}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {showSections && (
        <>
          <section
            className="content-card home-next mb-4"
            aria-labelledby="home-next-title"
            data-testid="home-next"
          >
            <div className="section-heading mb-3">
              <h2 id="home-next-title">{t('homeView.nextTitle')}</h2>
            </div>
            {(readyErrors.length > 0 || answerableErrors.length > 0) && (
              <Notice tone="error" testId="home-next-partial">
                <p className="mb-2">{t('homeView.nextPartial')}</p>
                <ul className="list-none">
                  {readyErrors.map((entry) => (
                    <li key={`ready-${entry.id}`}>
                      {entry.name}: {t(entry.code, { ns: 'errors' })}
                    </li>
                  ))}
                  {answerableErrors.map((entry) => (
                    <li key={`answer-${entry.id}`}>
                      {entry.name}: {t(entry.code, { ns: 'errors' })}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            <div className="home-next-grid">
              <NextGroup
                testId="home-next-answer"
                title={t('homeView.nextAnswer')}
                empty={t('homeView.nextAnswerEmpty')}
                items={answerItems}
                keyOf={(entry) => entry.question.id}
                renderItem={(entry) => (
                  <a
                    className="task-row"
                    href={`#projects/${entry.project.id}/questions/${entry.question.id}`}
                    data-testid={`home-next-question-${entry.question.id}`}
                  >
                    <span className="task-row-main">
                      <span className="task-row-title line-clamp-3 whitespace-pre-wrap">
                        {entry.question.text}
                      </span>
                      <span className="task-row-meta">
                        <span className="task-project">
                          {entry.project.name}
                        </span>
                        <span>{entry.question.requester.display_name}</span>
                      </span>
                    </span>
                  </a>
                )}
              />
              <NextGroup
                testId="home-next-resume"
                title={t('homeView.nextResume')}
                empty={t('homeView.nextResumeEmpty')}
                items={resumeItems}
                keyOf={(entry) => entry.task.id}
                renderItem={(entry) => (
                  <button
                    type="button"
                    className="task-row"
                    data-testid={`home-next-task-${entry.task.id}`}
                    onClick={() => onTaskOpen(entry.project.id, entry.task.id)}
                  >
                    <span className="task-number">
                      {number.format(entry.task.number)}
                    </span>
                    <span className="task-row-main">
                      <span className="task-row-title">{entry.task.title}</span>
                      <span className="task-row-meta">
                        <span className="task-project">
                          {entry.project.name}
                        </span>
                        <span
                          className={`status-pill status-${entry.task.lifecycle}`}
                        >
                          {t(lifecycleKey[entry.task.lifecycle], {
                            ns: 'tasks',
                          })}
                        </span>
                      </span>
                    </span>
                  </button>
                )}
              />
              <NextGroup
                testId="home-next-ready"
                title={t('homeView.nextReady')}
                empty={t('homeView.nextReadyEmpty')}
                items={readyItems}
                keyOf={(entry) => entry.task.id}
                renderItem={(entry) => (
                  <button
                    type="button"
                    className="task-row"
                    data-testid={`home-next-task-${entry.task.id}`}
                    onClick={() => onTaskOpen(entry.project.id, entry.task.id)}
                  >
                    <span className="task-number">
                      {number.format(entry.task.number)}
                    </span>
                    <span className="task-row-main">
                      <span className="task-row-title">{entry.task.title}</span>
                      <span className="task-row-meta">
                        <span className="task-project">
                          {entry.project.name}
                        </span>
                        <span
                          className={`status-pill status-${entry.task.lifecycle}`}
                        >
                          {t(lifecycleKey[entry.task.lifecycle], {
                            ns: 'tasks',
                          })}
                        </span>
                      </span>
                    </span>
                  </button>
                )}
              />
            </div>
            {truncated && (
              <p className="task-row-meta mt-2">
                {t('homeView.nextTruncated', { count: Number(summarySize) })}
              </p>
            )}
          </section>
          <section
            className="content-card mb-4"
            aria-labelledby="home-project-title"
            data-testid="home-projects"
          >
            <div className="section-heading mb-3">
              <FolderOpen size={20} aria-hidden="true" />
              <h2 id="home-project-title">{t('homeView.projects')}</h2>
            </div>
            {projects.items.length === 0 ? (
              <p className="empty-copy">{t('homeView.noProjects')}</p>
            ) : (
              <ul
                className="grid list-none gap-2 sm:grid-cols-2 lg:grid-cols-3"
                role="list"
              >
                {projects.items.map((project) => (
                  <li key={project.id} className="min-w-0">
                    <a
                      href={`#projects/${project.id}`}
                      className="task-row home-project-link"
                      data-testid={`home-project-${project.id}`}
                    >
                      <span className="task-row-main">
                        <span className="task-row-title">{project.name}</span>
                        <span className="task-row-meta">
                          <span
                            className={`status-pill status-${project.status}`}
                          >
                            {t(statusKey[project.status], { ns: 'projects' })}
                          </span>
                        </span>
                      </span>
                      <ArrowUpRight
                        size={16}
                        aria-hidden="true"
                        className="shrink-0"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <div className="grid items-start gap-4 xl:grid-cols-2">
            <section
              className="content-card min-w-0"
              aria-labelledby="home-assigned-title"
              data-testid="home-assigned"
            >
              <div className="section-heading mb-3">
                <h2 id="home-assigned-title">{t('homeView.assigned')}</h2>
              </div>
              {taskGroups.length === 0 && (
                <p className="empty-copy">{t('homeView.noAssigned')}</p>
              )}
              {taskGroups.map((project) => (
                <div key={project.id} className="mb-4 last:mb-0">
                  <h3 className="task-subtitle mb-2 break-words">
                    {project.name}
                  </h3>
                  <ul className="task-list" role="list">
                    {project.tasks.map((task) => (
                      <li key={task.id}>
                        <button
                          type="button"
                          className="task-row"
                          data-testid={`home-task-${task.id}`}
                          onClick={() => onTaskOpen(project.id, task.id)}
                        >
                          <span className="task-number">
                            {number.format(task.number)}
                          </span>
                          <span className="task-row-main">
                            <span className="task-row-title">{task.title}</span>
                            <span className="task-row-meta">
                              <span
                                className={`status-pill status-${task.lifecycle}`}
                              >
                                {t(lifecycleKey[task.lifecycle], {
                                  ns: 'tasks',
                                })}
                              </span>
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {project.moreTasks && (
                    <a
                      className="text-button"
                      href={`#projects/${project.id}/assigned`}
                    >
                      {t('homeView.moreAssigned')}
                    </a>
                  )}
                </div>
              ))}
            </section>
            <section
              className="content-card min-w-0"
              aria-labelledby="home-questions-title"
              data-testid="home-questions"
            >
              <div className="section-heading mb-3">
                <h2 id="home-questions-title">{t('homeView.openQuestions')}</h2>
              </div>
              {questionGroups.length === 0 && (
                <p className="empty-copy">{t('homeView.noQuestions')}</p>
              )}
              {questionGroups.map((project) => (
                <div key={project.id} className="mb-4 last:mb-0">
                  <h3 className="task-subtitle mb-2 break-words">
                    {project.name}
                  </h3>
                  <ul className="task-list" role="list">
                    {project.questions.map((question) => (
                      <li key={question.id}>
                        <a
                          className="task-row"
                          href={`#projects/${project.id}/questions/${question.id}`}
                          data-testid={`home-question-${question.id}`}
                        >
                          <span className="task-row-main">
                            <span className="task-row-title line-clamp-3 whitespace-pre-wrap">
                              {question.text}
                            </span>
                            <span className="task-row-meta">
                              {question.addressee.display_name}
                            </span>
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                  {project.moreQuestions && (
                    <a
                      className="text-button"
                      href={`#projects/${project.id}/questions`}
                    >
                      {t('homeView.moreQuestions')}
                    </a>
                  )}
                </div>
              ))}
            </section>
          </div>
        </>
      )}
      {projects.nextCursor && (
        <div className="load-more">
          <button
            type="button"
            className="button button-secondary"
            onClick={projects.more}
            disabled={projects.busy}
            data-testid="home-load-more"
          >
            {projects.busy
              ? t('loadingMore', { ns: 'projects' })
              : t('homeView.moreProjects')}
          </button>
        </div>
      )}
    </div>
  );
}
