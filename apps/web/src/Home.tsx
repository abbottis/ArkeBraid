import { useCallback } from 'react';
import { ArrowUpRight, FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  projectListResponseSchema,
  questionListResponseSchema,
  taskListResponseSchema,
  type Question,
  type Task,
} from '@arkebraid/contracts';
import { ApiFailure, type ApiClient } from './api.js';
import { ErrorNotice, Spinner } from './components.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';

type Project = ReturnType<
  typeof projectListResponseSchema.parse
>['projects'][number];
interface ProjectSummary extends Project {
  tasks: Task[];
  questions: Question[];
  moreTasks: boolean;
  moreQuestions: boolean;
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
    const [progress, open, questions] = await Promise.all([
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
    ]);
    const tasks = [...progress.tasks, ...open.tasks];
    return {
      ...project,
      tasks: tasks.slice(0, Number(summarySize)),
      questions: questions.questions,
      moreTasks:
        tasks.length > Number(summarySize) ||
        progress.next_cursor !== null ||
        open.next_cursor !== null,
      moreQuestions: questions.next_cursor !== null,
    };
  } catch (error) {
    // A project can become inaccessible between the listing and its reads.
    if (error instanceof ApiFailure && [403, 404].includes(error.status))
      return null;
    throw error;
  }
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
  const { t, i18n } = useTranslation(['p41Home', 'projects', 'tasks']);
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
  const taskGroups = projects.items.filter(
    (project) => project.tasks.length > 0,
  );
  const questionGroups = projects.items.filter(
    (project) => project.questions.length > 0,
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
      {showSections && (
        <>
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
                      className="task-row"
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
