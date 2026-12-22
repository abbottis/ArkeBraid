import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  answerListResponseSchema,
  projectQuestionCreateSchema,
  projectSchema,
  questionAnswerSchema,
  questionHistoryResponseSchema,
  questionListResponseSchema,
  questionRecipientListResponseSchema,
  questionSchema,
  questionWriteResponseSchema,
  taskQuestionCreateSchema,
  taskSchema,
  type AnswerRevision,
  type Question,
  type QuestionHistory,
  type QuestionRecipient,
  type Task,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { PromoteAnswerButton } from './Decisions.js';
import { Comments } from './Comments.js';
import {
  emptyQuestionDraft,
  newIdempotencyKey,
  useProjectDrafts,
  type DraftStore,
  type QuestionDraft,
  type QuestionIntent,
} from './drafts.js';
import {
  addQuestionChoice,
  questionChoiceValues,
  removeQuestionChoice,
  updateQuestionChoice,
} from './questionChoices.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

interface QuestionScope {
  api: ApiClient;
  projectId: string;
  projectStatus: ReturnType<typeof projectSchema.parse>['status'];
  actorId: string;
  draftStore: DraftStore;
}

const states = {
  open: 'statusOpen',
  answered: 'statusAnswered',
  withdrawn: 'statusWithdrawn',
} as const;

const readQuestions: ReadPage<Question> = async (api, path, signal) => {
  const result = await api.request(path, questionListResponseSchema, {
    signal,
  });
  return { items: result.questions, nextCursor: result.next_cursor };
};
const readRecipients: ReadPage<QuestionRecipient> = async (
  api,
  path,
  signal,
) => {
  const result = await api.request(path, questionRecipientListResponseSchema, {
    signal,
  });
  return { items: result.recipients, nextCursor: result.next_cursor };
};
const readAnswers: ReadPage<AnswerRevision> = async (api, path, signal) => {
  const result = await api.request(path, answerListResponseSchema, { signal });
  return { items: result.answers, nextCursor: result.next_cursor };
};
const readHistory: ReadPage<QuestionHistory> = async (api, path, signal) => {
  const result = await api.request(path, questionHistoryResponseSchema, {
    signal,
  });
  return { items: result.history, nextCursor: result.next_cursor };
};

function useQuestionForm(
  {
    api,
    projectId,
    draftStore,
  }: Pick<QuestionScope, 'api' | 'projectId' | 'draftStore'>,
  key: string,
  refresh: (questionId?: string) => void,
) {
  const form =
    useProjectDrafts(draftStore)[projectId]?.questions[key] ??
    emptyQuestionDraft;
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  const patch = (changes: Partial<QuestionDraft>) =>
    draftStore.updateQuestion(projectId, key, changes);
  async function run(intent: QuestionIntent) {
    if (request.current) return;
    const controller = new AbortController();
    const epoch = api.epoch;
    request.current = controller;
    setBusy(true);
    patch({ pending: intent, error: null });
    try {
      const response = await api.request(
        intent.path,
        questionWriteResponseSchema,
        {
          method: 'POST',
          csrf: true,
          body: intent.body,
          ...(intent.version !== undefined ? { version: intent.version } : {}),
          idempotencyKey: intent.key,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted || api.epoch !== epoch) return;
      draftStore.clearQuestion(projectId, key, intent);
      // The saved response can represent a historical replay. Use only its
      // identity for navigation and read the current server state separately.
      refresh(response.question.id);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted || api.epoch !== epoch)
        return;
      const definitive =
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 408 &&
        failure.status !== 429;
      patch({
        error: errorCode(failure),
        ...(definitive ? { pending: null } : {}),
      });
      if (definitive) refresh();
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return {
    form,
    busy,
    patch,
    submit(path: string, body: QuestionIntent['body'], version?: number) {
      if (draftStore.get(projectId).questions[key]?.pending) return;
      void run({
        key: newIdempotencyKey(),
        path,
        body,
        ...(version !== undefined ? { version } : {}),
      });
    },
    retry() {
      const pending = draftStore.get(projectId).questions[key]?.pending;
      if (pending) void run(pending);
    },
  };
}

function PendingQuestion({
  retry,
  busy,
}: {
  retry: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation(['questions', 'common']);
  return (
    <div className="notice-actions">
      <p className="field-help">{t('pending')}</p>
      <button
        className="button button-secondary"
        type="button"
        data-testid="question-mutation-retry"
        disabled={busy}
        onClick={retry}
      >
        {t('retry', { ns: 'common' })}
      </button>
    </div>
  );
}

function QuestionsCreateForm({
  scope,
  task,
  path,
  onChanged,
}: {
  scope: QuestionScope;
  task?: Task;
  path: string;
  onChanged: (questionId?: string) => void;
}) {
  const { t } = useTranslation(['questions', 'common']);
  const id = useId();
  const { api, projectId } = scope;
  const key = task ? `create:${task.id}` : 'create:project';
  const { form, patch, busy, submit, retry } = useQuestionForm(
    scope,
    key,
    onChanged,
  );
  const recipients = useCollection(
    api,
    `/projects/${projectId}/question-recipients`,
    readRecipients,
  );
  const mayBlock =
    task !== undefined &&
    task.trashed_at === null &&
    (task.lifecycle === 'open' || task.lifecycle === 'in_progress');
  const canCreate =
    scope.projectStatus !== 'archived' && (!task || task.trashed_at === null);
  const waiting = busy || form.pending !== null;
  const choiceFields = useRef(new Map<string, HTMLTextAreaElement>());
  const addChoiceButton = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<{ id: string | null } | null>(null);

  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    if (pending.id === null) addChoiceButton.current?.focus();
    else choiceFields.current.get(pending.id)?.focus();
  }, [form.choices]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waiting || !canCreate) return;
    if (form.blocking && !mayBlock) {
      patch({ error: 'invalid_transition' });
      return;
    }
    const checked = (
      task ? taskQuestionCreateSchema : projectQuestionCreateSchema
    ).safeParse({
      text: form.text,
      addressee_id: form.recipient,
      choices: questionChoiceValues(form.choices),
      blocking: mayBlock && form.blocking,
    });
    if (!checked.success) {
      patch({ error: 'validation_failed' });
      return;
    }
    submit(path, checked.data, task?.version);
  }

  return (
    <form className="question-form" onSubmit={onSubmit}>
      {form.error && <ErrorNotice code={form.error} />}
      {recipients.error && (
        <ErrorNotice code={recipients.error} onRetry={recipients.retry} />
      )}
      <fieldset className="question-fields" disabled={waiting || !canCreate}>
        <div className="form-field">
          <label htmlFor={`${id}-recipient`}>{t('recipient')}</label>
          <select
            id={`${id}-recipient`}
            data-testid="question-recipient"
            required
            value={form.recipient}
            onChange={(event) =>
              patch({
                recipient: event.target.value,
                recipientName: event.target.selectedOptions[0]?.text ?? '',
              })
            }
          >
            <option value="">{t('chooseRecipient')}</option>
            {form.recipient &&
              !recipients.items.some((item) => item.id === form.recipient) && (
                <option value={form.recipient}>{form.recipientName}</option>
              )}
            {recipients.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.display_name}
              </option>
            ))}
          </select>
          {recipients.loading && <Spinner />}
          {recipients.nextCursor && (
            <button
              className="button button-secondary"
              type="button"
              disabled={recipients.busy}
              onClick={recipients.more}
            >
              {t('moreRecipients')}
            </button>
          )}
        </div>
        <div className="form-field">
          <label htmlFor={`${id}-text`}>{t('questionText')}</label>
          <textarea
            id={`${id}-text`}
            data-testid="question-text"
            required
            rows={4}
            maxLength={40_000}
            value={form.text}
            onChange={(event) => patch({ text: event.target.value })}
          />
        </div>
        {(mayBlock || form.blocking) && (
          <label className="question-checkbox">
            <input
              type="checkbox"
              data-testid="question-blocking"
              checked={form.blocking}
              onChange={(event) => patch({ blocking: event.target.checked })}
            />
            {t('blocking')}
          </label>
        )}
        <fieldset className="question-fields">
          <legend>{t('choices')}</legend>
          {form.choices.map((choice, index) => (
            <div className="form-field" key={choice.id}>
              <label htmlFor={`${id}-choice-${choice.id}`}>
                {t('choiceLabel', { number: choice.number })}
              </label>
              <textarea
                id={`${id}-choice-${choice.id}`}
                ref={(element) => {
                  if (element) {
                    choiceFields.current.set(choice.id, element);
                  } else {
                    choiceFields.current.delete(choice.id);
                  }
                }}
                data-testid={`question-create-choice-${index}`}
                rows={1}
                maxLength={400}
                required
                value={choice.value}
                onChange={(event) =>
                  patch({
                    choices: updateQuestionChoice(
                      form.choices,
                      choice.id,
                      event.target.value,
                    ),
                  })
                }
              />
              <button
                className="text-button"
                type="button"
                onClick={() => {
                  const next = removeQuestionChoice(form.choices, choice.id);
                  pendingFocus.current = { id: next.focusId };
                  patch({ choices: next.choices });
                }}
              >
                {t('removeChoice', { number: choice.number })}
              </button>
            </div>
          ))}
          {form.choices.length < 20 && (
            <button
              ref={addChoiceButton}
              type="button"
              className="button button-secondary"
              data-testid="question-add-choice"
              onClick={() =>
                patch({ choices: addQuestionChoice(form.choices) })
              }
            >
              {t('addChoice')}
            </button>
          )}
        </fieldset>
      </fieldset>
      {form.pending ? (
        <PendingQuestion retry={retry} busy={busy} />
      ) : (
        <div className="notice-actions">
          <button
            type="submit"
            className="button button-primary"
            data-testid="question-create-submit"
            disabled={busy || !canCreate}
          >
            {t('ask')}
          </button>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => patch({ open: false, error: null })}
          >
            {t('cancel', { ns: 'common' })}
          </button>
        </div>
      )}
    </form>
  );
}

export function QuestionSection({
  task,
  onTaskChanged,
  ...scope
}: QuestionScope & { task?: Task; onTaskChanged?: () => void }) {
  const { t } = useTranslation('questions');
  const { api, draftStore, projectId, projectStatus } = scope;
  const key = task ? `create:${task.id}` : 'create:project';
  const form = useProjectDrafts(draftStore)[projectId]?.questions[key];
  const projectPath = `#projects/${projectId}/questions`;
  const path = task
    ? `/tasks/${task.id}/questions`
    : `/projects/${projectId}/questions`;
  const questions = useCollection(api, path, readQuestions);
  const mayAsk =
    projectStatus !== 'archived' && (!task || task.trashed_at === null);

  return (
    <section
      className={task ? 'question-section' : 'content-card question-section'}
      aria-label={t('title')}
      data-testid="questions-panel"
    >
      <div className="section-heading">
        <h2>{t('title')}</h2>
      </div>
      {form?.open && (mayAsk || form.pending) ? (
        <QuestionsCreateForm
          scope={scope}
          {...(task ? { task } : {})}
          path={path}
          onChanged={(id) => {
            if (id) location.hash = `${projectPath}/${id}`;
            else {
              questions.refresh();
              onTaskChanged?.();
            }
          }}
        />
      ) : (
        mayAsk && (
          <button
            type="button"
            className="button button-secondary"
            data-testid="question-create-open"
            onClick={() =>
              draftStore.updateQuestion(projectId, key, { open: true })
            }
          >
            {t('ask')}
          </button>
        )
      )}
      <Collection
        collection={questions}
        more={t('moreQuestions')}
        empty={t('empty')}
        render={(item) => (
          <a
            className="task-row"
            href={`${projectPath}/${item.id}`}
            data-testid={`question-row-${item.id}`}
          >
            <span className="task-row-main">
              <span className="task-row-title">{item.text}</span>
              <span className="task-row-meta">
                {t(states[item.state])}
                {item.state === 'open' && item.blocking && (
                  <span className="task-trashed-tag">{t('blockedTask')}</span>
                )}
              </span>
            </span>
          </a>
        )}
      />
    </section>
  );
}

function AnswerBody({ item }: { item: AnswerRevision }) {
  return (
    <>
      {item.choice_text !== null && (
        <p className="user-content">
          <strong>{item.choice_text}</strong>
        </p>
      )}
      {item.answer !== '' && <p className="user-content">{item.answer}</p>}
    </>
  );
}

function QuestionRecords({
  api,
  questionId,
  draft,
}: {
  api: ApiClient;
  questionId: string;
  draft: PreferenceDraft;
}) {
  const { t } = useTranslation('questions');
  const base = `/questions/${questionId}`;
  const answers = useCollection(api, `${base}/answers`, readAnswers);
  const history = useCollection(api, `${base}/history`, readHistory);
  const date = (value: string) =>
    formatInstant(
      value,
      draft.locale,
      validTimezone(draft.timezone) ? draft.timezone : 'UTC',
    );
  return (
    <>
      <Collection
        title={t('earlierAnswers')}
        collection={answers}
        more={t('moreAnswers')}
        empty={t('noAnswer')}
        render={(item) => (
          <div className="question-record">
            <time dateTime={item.created_at}>{date(item.created_at)}</time>
            <AnswerBody item={item} />
          </div>
        )}
      />
      <Collection
        title={t('history')}
        collection={history}
        more={t('moreHistory')}
        empty={t('noHistory')}
        render={(item) => (
          <div className="question-record">
            <time dateTime={item.created_at}>{date(item.created_at)}</time>
            <p>{t(item.event)}</p>
            {item.reason !== '' && (
              <p className="user-content">{item.reason}</p>
            )}
          </div>
        )}
      />
    </>
  );
}

function QuestionComments({
  api,
  item,
  writable,
  draft,
}: {
  api: ApiClient;
  item: Question;
  writable: boolean;
  draft: PreferenceDraft;
}) {
  const [liveTask, setLiveTask] = useState<string | null>(null);
  const { task_id: taskId, project_id: projectId } = item;
  useEffect(() => {
    if (!writable || taskId === null) return;
    const controller = new AbortController();
    void api
      .request(`/tasks/${taskId}`, taskSchema, { signal: controller.signal })
      .then((task) => {
        if (
          task.project_id === projectId &&
          task.trashed_at === null &&
          !controller.signal.aborted
        )
          setLiveTask(taskId);
      })
      .catch(() => {
        /* Keep comment history readable when the origin is unavailable. */
      });
    return () => controller.abort();
  }, [api, projectId, taskId, writable]);
  return (
    <Comments
      api={api}
      projectId={projectId}
      target={{ kind: 'question', id: item.id }}
      canWrite={writable && (taskId === null || liveTask === taskId)}
      draft={draft}
    />
  );
}

export function QuestionDetail({
  questionId,
  draft,
  ...scope
}: QuestionScope & { questionId: string; draft: PreferenceDraft }) {
  const { t } = useTranslation('questions');
  const field = useId();
  const { api, projectId, projectStatus, draftStore } = scope;
  const [item, setItem] = useState<Question | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [showRecords, setShowRecords] = useState(false);
  const reload = () => {
    setLoading(true);
    setRefresh((count) => count + 1);
  };
  const { form, busy, patch, submit, retry } = useQuestionForm(
    scope,
    `answer:${questionId}`,
    reload,
  );

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request(`/questions/${questionId}`, questionSchema, {
        signal: controller.signal,
      })
      .then((question) => {
        if (controller.signal.aborted) return;
        if (question.project_id !== projectId) {
          setItem(null);
          setError('not_found');
          return;
        }
        setItem(question);
        setError(null);
      })
      .catch((failure: unknown) => {
        if (aborted(failure) || controller.signal.aborted) return;
        setItem(null);
        setError(errorCode(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, projectId, questionId, refresh]);

  const base = `#projects/${projectId}`;
  const taskId = item?.task_id ?? null;
  const canAnswer = projectStatus !== 'archived' && item?.state !== 'withdrawn';
  const waiting = busy || loading || form.pending !== null;

  function answer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || waiting || !canAnswer) return;
    const checked = questionAnswerSchema.safeParse({
      answer: form.text,
      choice: form.choice,
    });
    if (!checked.success) {
      patch({ error: 'validation_failed' });
      return;
    }
    submit(`/questions/${item.id}/answers`, checked.data, item.version);
  }

  return (
    <section
      className="content-card question-section"
      aria-label={t('questionText')}
      data-testid="question-detail"
    >
      <div className="question-back">
        <a className="back-link" href={`${base}/questions`}>
          {t('backToQuestions')}
        </a>
        {taskId && (
          <a
            className="back-link"
            href={base}
            onClick={() => draftStore.setSelectedTask(projectId, taskId)}
          >
            {t('backToTask')}
          </a>
        )}
      </div>
      {loading && !item && <Spinner />}
      {error && <ErrorNotice code={error} onRetry={reload} />}
      {item && (
        <>
          <div className="question-heading">
            <h2 className="user-content">{item.text}</h2>
            <span className="status-pill">{t(states[item.state])}</span>
            {item.state === 'open' && item.blocking && (
              <span className="task-trashed-tag">{t('blockedTask')}</span>
            )}
          </div>
          <dl className="task-facts">
            <div>
              <dt>{t('requester')}</dt>
              <dd>{item.requester.display_name}</dd>
            </div>
            <div>
              <dt>{t('addressee')}</dt>
              <dd>{item.addressee.display_name}</dd>
            </div>
          </dl>
          {item.current_answer && (
            <div
              className="question-record"
              data-testid="question-current-answer"
            >
              <h3>{t('latestAnswer')}</h3>
              <AnswerBody item={item.current_answer} />
            </div>
          )}
          {item.current_answer && projectStatus !== 'archived' && (
            <PromoteAnswerButton
              api={api}
              projectId={projectId}
              questionId={item.id}
              answerRevision={item.current_answer.revision}
              title={`${item.text.slice(0, 200)}`}
              body={item.current_answer.answer}
              onDone={reload}
            />
          )}
          {form.error && <ErrorNotice code={form.error} />}
          {(canAnswer || form.pending) && (
            <form className="question-form" onSubmit={answer}>
              <fieldset
                className="question-fields"
                disabled={waiting || !canAnswer}
              >
                {item.choices.length > 0 && (
                  <div className="form-field">
                    <label htmlFor={`${field}-choice`}>
                      {t('answerChoice')}
                    </label>
                    <select
                      id={`${field}-choice`}
                      data-testid="question-answer-choice"
                      value={form.choice ?? ''}
                      onChange={(event) =>
                        patch({
                          choice: event.target.value
                            ? Number(event.target.value)
                            : null,
                        })
                      }
                    >
                      <option value="">{t('noChoice')}</option>
                      {item.choices.map((choice, index) => (
                        <option key={choice} value={index}>
                          {choice}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="form-field">
                  <label htmlFor={`${field}-answer`}>{t('answer')}</label>
                  <textarea
                    id={`${field}-answer`}
                    data-testid="question-answer-text"
                    rows={4}
                    maxLength={40_000}
                    value={form.text}
                    onChange={(event) => patch({ text: event.target.value })}
                  />
                </div>
              </fieldset>
              {form.pending ? (
                <PendingQuestion retry={retry} busy={busy || loading} />
              ) : (
                <button
                  className="button button-primary"
                  type="submit"
                  data-testid="question-answer-submit"
                  disabled={waiting}
                >
                  {t(item.state === 'answered' ? 'sendRevision' : 'sendAnswer')}
                </button>
              )}
            </form>
          )}
          <details
            data-testid="question-history"
            onToggle={(event) => setShowRecords(event.currentTarget.open)}
          >
            <summary>{t('history')}</summary>
            {showRecords && !loading && (
              <QuestionRecords
                key={refresh}
                api={api}
                questionId={questionId}
                draft={draft}
              />
            )}
          </details>
          <QuestionComments
            key={item.id}
            api={api}
            item={item}
            writable={projectStatus !== 'archived'}
            draft={draft}
          />
        </>
      )}
    </section>
  );
}
