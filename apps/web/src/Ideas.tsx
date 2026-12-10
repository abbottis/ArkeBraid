import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ideaCreateSchema,
  ideaListResponseSchema,
  ideaPatchSchema,
  ideaSchema,
  taskSchema,
  type Idea,
} from '@arkebraid/contracts';
import { ArrowLeft, ArrowRight, Lightbulb } from 'lucide-react';
import { formatInstant } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import { useContentForm } from './ContentDrafts.js';
import { newIdempotencyKey } from './drafts.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

type State = 'open' | 'converted' | 'trashed';
type Form = ReturnType<typeof useContentForm>;
type Intent = NonNullable<Form['value']['pending']>;
type DetailIntent = Extract<Intent, { version: number }>;

interface IdeasProps {
  api: ApiClient;
  projectId: string;
  projectStatus: 'active' | 'paused' | 'archived';
  draft: PreferenceDraft;
  ideaId?: string;
  onTaskOpen: (id: string) => void;
}

const readIdeas: ReadPage<Idea> = async (api, path, signal) => {
  const result = await api.request(path, ideaListResponseSchema, { signal });
  return { items: result.ideas, nextCursor: result.next_cursor };
};

const stateOf = ({ trashed_at, converted_at }: Idea): State =>
  trashed_at ? 'trashed' : converted_at ? 'converted' : 'open';

function IdeaFields({
  prefix,
  form,
  disabled,
}: {
  prefix: string;
  form: Form;
  disabled: boolean;
}) {
  const { t } = useTranslation('collaboration');
  const id = useId();
  return (
    <fieldset className="question-fields" disabled={disabled}>
      <div className="form-field">
        <label htmlFor={`${id}-title`}>{t('ideaTitle')}</label>
        <input
          id={`${id}-title`}
          data-testid={`${prefix}-title`}
          required
          maxLength={400}
          value={form.value.title}
          onChange={(event) =>
            form.patch({ title: event.target.value, error: null })
          }
        />
      </div>
      <div className="form-field">
        <label htmlFor={`${id}-description`}>{t('ideaDescription')}</label>
        <textarea
          id={`${id}-description`}
          data-testid={`${prefix}-description`}
          rows={4}
          maxLength={40_000}
          value={form.value.text}
          onChange={(event) =>
            form.patch({ text: event.target.value, error: null })
          }
        />
      </div>
    </fieldset>
  );
}

function IdeaCreate({
  api,
  projectId,
  writable,
  saved,
}: {
  api: ApiClient;
  projectId: string;
  writable: boolean;
  saved: () => void;
}) {
  const { t } = useTranslation('collaboration');
  const form = useContentForm(api, `${projectId}:idea:create`);
  const pending = form.value.pending;
  function write(intent: Extract<Intent, { action: 'createIdea' }>) {
    void form.send(
      intent,
      (signal) =>
        api.request(`/projects/${projectId}/ideas`, ideaSchema, {
          method: 'POST',
          body: intent.body,
          idempotencyKey: intent.key,
          csrf: true,
          signal,
        }),
      saved,
    );
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!writable || form.busy || pending) return;
    const body = ideaCreateSchema.safeParse({
      title: form.value.title,
      description: form.value.text,
    });
    if (!body.success) {
      form.patch({ error: 'validation_failed' });
      return;
    }
    write({ action: 'createIdea', key: newIdempotencyKey(), body: body.data });
  }
  if (!writable && !pending) return null;
  return (
    <form className="content-card question-form mt-3" onSubmit={submit}>
      <h3>{t('addIdea')}</h3>
      {form.value.error && <ErrorNotice code={form.value.error} />}
      <IdeaFields
        prefix="idea-create"
        form={form}
        disabled={!writable || form.busy || pending !== null}
      />
      {pending?.action === 'createIdea' ? (
        <button
          className="button button-secondary"
          data-testid="idea-create-retry"
          type="button"
          disabled={form.busy}
          onClick={() => write(pending)}
        >
          {t(form.busy ? 'saving' : 'retryWrite')}
        </button>
      ) : (
        <button
          className="button button-primary"
          data-testid="idea-create-submit"
          type="submit"
          disabled={!writable || form.busy || !form.value.title.trim()}
        >
          {t('saveIdea')}
        </button>
      )}
    </form>
  );
}

function IdeaList({
  api,
  projectId,
  state,
}: {
  api: ApiClient;
  projectId: string;
  state: State;
}) {
  const { t } = useTranslation('collaboration');
  const collection = useCollection(
    api,
    `/projects/${projectId}/ideas?state=${state}`,
    readIdeas,
  );
  return (
    <Collection
      empty={t('ideasEmpty')}
      more={t('ideasMore')}
      collection={collection}
      render={(idea) => (
        <a
          className="task-row"
          href={`#projects/${projectId}/ideas/${idea.id}`}
          data-testid={`idea-row-${idea.id}`}
        >
          <Lightbulb size={17} aria-hidden="true" />
          <span className="task-row-main">
            <span className="task-row-title">{idea.title}</span>
            <span className="task-row-meta">
              <span className="status-pill">
                {t(`ideaStates.${stateOf(idea)}`)}
              </span>
            </span>
          </span>
        </a>
      )}
    />
  );
}

export function IdeasView(props: IdeasProps) {
  return props.ideaId ? (
    <IdeaDetail
      key={`${props.projectId}:${props.ideaId}`}
      {...props}
      ideaId={props.ideaId}
    />
  ) : (
    <IdeaInbox key={props.projectId} {...props} />
  );
}

function IdeaInbox({ api, projectId, projectStatus }: IdeasProps) {
  const { t } = useTranslation('collaboration');
  const field = useId();
  const [state, setState] = useState<State>('open');
  const [refresh, setRefresh] = useState(0);
  return (
    <section
      className="task-section"
      data-testid="ideas-view"
      aria-labelledby={`${field}-heading`}
    >
      <h2 id={`${field}-heading`}>{t('ideas')}</h2>
      {state === 'open' && (
        <IdeaCreate
          api={api}
          projectId={projectId}
          writable={projectStatus !== 'archived'}
          saved={() => setRefresh((value) => value + 1)}
        />
      )}
      <div className="task-filters">
        <div className="control-field">
          <label htmlFor={field}>{t('ideaState')}</label>
          <select
            id={field}
            data-testid="idea-state"
            value={state}
            onChange={(event) => setState(event.target.value as State)}
          >
            {(['open', 'converted', 'trashed'] as const).map((option) => (
              <option key={option} value={option}>
                {t(`ideaStates.${option}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <IdeaList
        key={`${state}:${refresh}`}
        api={api}
        projectId={projectId}
        state={state}
      />
    </section>
  );
}

function IdeaDetail({
  api,
  projectId,
  projectStatus,
  ideaId,
  draft,
  onTaskOpen,
}: IdeasProps & { ideaId: string }) {
  const { t } = useTranslation('collaboration');
  const heading = useId();
  const [idea, setIdea] = useState<Idea | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const form = useContentForm(api, `${projectId}:idea:${ideaId}`);
  const { pending, base, title, text } = form.value;
  const detailPath = `/ideas/${ideaId}`;
  const editable =
    projectStatus !== 'archived' && idea !== null && stateOf(idea) === 'open';
  const editing = base !== null;
  const stale = idea !== null && editing && base.version !== idea.version;
  const dirty = editing && (title !== base.title || text !== base.text);
  const convertedTaskId = idea?.converted_task_id;
  const timezone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request(detailPath, ideaSchema, { signal: controller.signal })
      .then((record) => {
        if (controller.signal.aborted) return;
        if (record.project_id !== projectId)
          throw new ApiFailure('not_found', 404);
        setIdea(record);
        setError(null);
      })
      .catch((failure: unknown) => {
        if (aborted(failure) || controller.signal.aborted) return;
        setIdea(null);
        setError(errorCode(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, detailPath, projectId, revision]);

  const reload = () => {
    setLoading(true);
    setRevision((value) => value + 1);
  };

  function write(intent: DetailIntent) {
    const { action, version } = intent;
    const rejected = (failure: ApiFailure) => {
      if (failure.status === 409 || failure.status === 404) reload();
    };
    if (action === 'editIdea') {
      void form.send(
        intent,
        (signal) =>
          api.request(detailPath, ideaSchema, {
            method: 'PATCH',
            body: intent.body,
            version,
            csrf: true,
            signal,
          }),
        reload,
        rejected,
      );
    } else if (action === 'convertIdea') {
      void form.send(
        intent,
        (signal) =>
          api.request(`${detailPath}/convert`, taskSchema, {
            method: 'POST',
            body: {},
            version,
            idempotencyKey: intent.key,
            csrf: true,
            signal,
          }),
        (task) => onTaskOpen(task.id),
        rejected,
      );
    } else {
      const restore = action === 'restoreIdea';
      void form.send(
        intent,
        (signal) =>
          api.request(
            restore ? `${detailPath}/restore` : detailPath,
            ideaSchema,
            {
              method: restore ? 'POST' : 'DELETE',
              version,
              idempotencyKey: intent.key,
              csrf: true,
              signal,
            },
          ),
        reload,
        rejected,
      );
    }
  }

  function edit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !editable ||
      !editing ||
      !dirty ||
      stale ||
      form.busy ||
      pending ||
      loading
    )
      return;
    const checked = ideaPatchSchema.safeParse({
      ...(title !== base.title ? { title } : {}),
      ...(text !== base.text ? { description: text } : {}),
    });
    if (!checked.success) {
      form.patch({ error: 'validation_failed' });
      return;
    }
    write({ action: 'editIdea', body: checked.data, version: base.version });
  }

  function command(action: 'convertIdea' | 'trashIdea' | 'restoreIdea') {
    if (
      projectStatus === 'archived' ||
      !idea ||
      loading ||
      pending ||
      form.busy
    )
      return;
    write({ action, version: idea.version, key: newIdempotencyKey() });
  }

  return (
    <section
      className="content-card question-section mt-5"
      aria-labelledby={idea ? heading : undefined}
      aria-label={idea ? undefined : t('openIdea')}
      data-testid="idea-detail"
    >
      <a className="back-link" href={`#projects/${projectId}/ideas`}>
        <ArrowLeft size={17} aria-hidden="true" />
        {t('backToIdeas')}
      </a>
      {loading && !idea && <Spinner />}
      {error && <ErrorNotice code={error} onRetry={reload} />}
      {idea && (
        <>
          <div className="question-heading">
            <h2 id={heading} className="user-content">
              {idea.title}
            </h2>
            <span className="status-pill">
              {t(`ideaStates.${stateOf(idea)}`)}
            </span>
          </div>
          <p className="task-subtitle">
            <time dateTime={idea.updated_at}>
              {formatInstant(idea.updated_at, draft.locale, timezone)}
            </time>
          </p>
          {idea.description && (
            <p className="user-content">{idea.description}</p>
          )}
          {form.value.error && <ErrorNotice code={form.value.error} />}
          {convertedTaskId && (
            <button
              className="button button-secondary"
              type="button"
              data-testid="idea-task-open"
              onClick={() => onTaskOpen(convertedTaskId)}
            >
              {t('openConvertedTask')}
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          )}
          {editing && (
            <form className="question-form" onSubmit={edit}>
              {stale && (
                <Notice tone="info">
                  <p>{t('ideaStale')}</p>
                  <button
                    className="button button-secondary mt-2"
                    type="button"
                    data-testid="idea-edit-rebase"
                    disabled={!editable || !!pending || loading}
                    onClick={() =>
                      form.patch({
                        base: {
                          title: idea.title,
                          text: idea.description,
                          version: idea.version,
                        },
                        title: title === base.title ? idea.title : title,
                        text: text === base.text ? idea.description : text,
                        error: null,
                      })
                    }
                  >
                    {t('ideaRebase')}
                  </button>
                </Notice>
              )}
              <IdeaFields
                prefix="idea-edit"
                form={form}
                disabled={!editable || form.busy || pending !== null}
              />
              {!pending && (
                <div className="task-actions">
                  <button
                    className="button button-primary"
                    type="submit"
                    data-testid="idea-edit-submit"
                    disabled={
                      !editable || !dirty || stale || loading || form.busy
                    }
                  >
                    {t('saveIdea')}
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    disabled={form.busy}
                    onClick={form.clear}
                  >
                    {t('cancel')}
                  </button>
                </div>
              )}
            </form>
          )}
          {pending && 'version' in pending ? (
            <button
              className="button button-secondary"
              type="button"
              disabled={form.busy || loading}
              data-testid="idea-action-retry"
              onClick={() => write(pending)}
            >
              {t(form.busy ? 'saving' : 'retryWrite')}
            </button>
          ) : (
            !editing &&
            projectStatus !== 'archived' && (
              <div className="task-actions">
                {editable && (
                  <>
                    <button
                      className="button button-secondary"
                      type="button"
                      data-testid="idea-edit-open"
                      disabled={loading}
                      onClick={() =>
                        form.patch({
                          title: idea.title,
                          text: idea.description,
                          base: {
                            title: idea.title,
                            text: idea.description,
                            version: idea.version,
                          },
                          error: null,
                        })
                      }
                    >
                      {t('editIdea')}
                    </button>
                    <button
                      className="button button-primary"
                      type="button"
                      data-testid="idea-convert"
                      disabled={loading}
                      onClick={() => command('convertIdea')}
                    >
                      {t('convertIdea')}
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      data-testid="idea-trash"
                      disabled={loading}
                      onClick={() => command('trashIdea')}
                    >
                      {t('trashIdea')}
                    </button>
                  </>
                )}
                {stateOf(idea) === 'trashed' && (
                  <button
                    className="button button-primary"
                    type="button"
                    data-testid="idea-restore"
                    disabled={loading}
                    onClick={() => command('restoreIdea')}
                  >
                    {t('restoreIdea')}
                  </button>
                )}
              </div>
            )
          )}
        </>
      )}
    </section>
  );
}
