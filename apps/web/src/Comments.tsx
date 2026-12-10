import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  commentCreateSchema,
  commentListResponseSchema,
  commentSchema,
  type Comment,
  type CommentTarget,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import type { ApiClient } from './api.js';
import { ErrorNotice } from './components.js';
import { useContentForm } from './ContentDrafts.js';
import { newIdempotencyKey } from './drafts.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

const readComments: ReadPage<Comment> = async (api, path, signal) => {
  const result = await api.request(path, commentListResponseSchema, { signal });
  return { items: result.comments, nextCursor: result.next_cursor };
};

export function Comments(props: {
  api: ApiClient;
  projectId: string;
  target: CommentTarget;
  canWrite: boolean;
  draft: PreferenceDraft;
}) {
  return (
    <CommentThread
      key={`${props.projectId}:${props.target.kind}:${props.target.id}`}
      {...props}
    />
  );
}

function CommentThread({
  api,
  projectId,
  target,
  canWrite,
  draft,
}: Parameters<typeof Comments>[0]) {
  const { t } = useTranslation('collaboration');
  const field = useId();
  const path = `/${target.kind === 'task' ? 'tasks' : 'questions'}/${target.id}/comments`;
  const [revision, setRevision] = useState(0);
  const form = useContentForm(api, `${projectId}:${path}`);
  const { pending, text, error } = form.value;
  const idPrefix = `${target.kind}-comment`;

  function write(intent: {
    action: 'comment';
    key: string;
    body: { text: string };
  }) {
    void form.send(
      intent,
      (signal) =>
        api.request(path, commentSchema, {
          method: 'POST',
          body: intent.body,
          idempotencyKey: intent.key,
          csrf: true,
          signal,
        }),
      () => setRevision((value) => value + 1),
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || form.busy || pending) return;
    const body = commentCreateSchema.safeParse({ text });
    if (!body.success) {
      form.patch({ error: 'validation_failed' });
      return;
    }
    write({ action: 'comment', key: newIdempotencyKey(), body: body.data });
  }

  return (
    <div data-testid={`${target.kind}-comments`}>
      <CommentList
        key={revision}
        api={api}
        path={path}
        idPrefix={idPrefix}
        draft={draft}
      />
      {(canWrite || pending) && (
        <form className="question-form mt-3" onSubmit={submit}>
          {error && <ErrorNotice code={error} />}
          <div className="form-field">
            <label htmlFor={field}>{t('commentLabel')}</label>
            <textarea
              id={field}
              data-testid={`${idPrefix}-text`}
              value={text}
              rows={3}
              maxLength={40_000}
              disabled={!canWrite || form.busy || pending !== null}
              onChange={(event) =>
                form.patch({ text: event.target.value, error: null })
              }
            />
          </div>
          {pending?.action === 'comment' ? (
            <button
              className="button button-secondary"
              type="button"
              data-testid={`${idPrefix}-retry`}
              disabled={form.busy}
              onClick={() => write(pending)}
            >
              {t(form.busy ? 'saving' : 'retryWrite')}
            </button>
          ) : (
            <button
              className="button button-primary"
              type="submit"
              data-testid={`${idPrefix}-submit`}
              disabled={!canWrite || form.busy || !text.trim()}
            >
              {t('commentSubmit')}
            </button>
          )}
        </form>
      )}
    </div>
  );
}

function CommentList({
  api,
  path,
  idPrefix,
  draft,
}: {
  api: ApiClient;
  path: string;
  idPrefix: string;
  draft: PreferenceDraft;
}) {
  const { t } = useTranslation('collaboration');
  const collection = useCollection(api, path, readComments);
  const timezone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <Collection
      title={t('comments')}
      empty={t('commentsEmpty')}
      more={t('commentsMore')}
      collection={collection}
      render={(item) => (
        <article
          className="content-card question-record"
          data-testid={`${idPrefix}-${item.id}`}
        >
          <strong className="user-content">{item.author.display_name}</strong>
          <p className="task-subtitle">
            <time dateTime={item.created_at}>
              {formatInstant(item.created_at, draft.locale, timezone)}
            </time>
          </p>
          <p className="user-content mt-2">{item.text}</p>
        </article>
      )}
    />
  );
}
