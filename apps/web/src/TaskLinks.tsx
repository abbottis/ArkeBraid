import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  taskExternalLinkListResponseSchema,
  taskExternalLinkSchema,
  type Task,
  type TaskExternalLink,
  type TaskExternalLinkState,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

const stateKey: Record<TaskExternalLinkState, string> = {
  open: 'githubLinkStateOpen',
  draft: 'githubLinkStateDraft',
  merged: 'githubLinkStateMerged',
  closed: 'githubLinkStateClosed',
};

const linkLabel = (link: TaskExternalLink) =>
  link.kind === 'pull_request'
    ? `${link.repo_owner}/${link.repo_name}#${link.external_ref}`
    : link.external_ref.slice(0, 7);

export function TaskLinks({
  api,
  task,
  canWrite,
  onTaskChanged,
}: {
  api: ApiClient;
  task: Task;
  canWrite: boolean;
  onTaskChanged: () => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks', 'common']);
  const inputId = useId();
  const [links, setLinks] = useState<TaskExternalLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void api
      .request(
        `/tasks/${encodeURIComponent(task.id)}/links`,
        taskExternalLinkListResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setLinks(response.links);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (aborted(failure) || controller.signal.aborted) return;
        setError(errorCode(failure));
        setLoading(false);
      });
    return () => controller.abort();
  }, [api, task.id, task.version]);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  async function addLink(event: FormEvent) {
    event.preventDefault();
    const value = ref.trim();
    if (busy || value === '') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(task.id)}/links`,
        taskExternalLinkSchema,
        {
          method: 'POST',
          body: { ref: value },
          version: task.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setRef('');
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.code === 'conflict_stale_version'
      )
        onTaskChanged();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function removeLink(link: TaskExternalLink) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(task.id)}/links/${encodeURIComponent(link.id)}`,
        taskExternalLinkSchema,
        {
          method: 'DELETE',
          body: {},
          version: task.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.code === 'conflict_stale_version'
      )
        onTaskChanged();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function syncLink(link: TaskExternalLink) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(task.id)}/links/${encodeURIComponent(link.id)}/sync`,
        taskExternalLinkSchema,
        {
          method: 'POST',
          body: {},
          version: task.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.code === 'conflict_stale_version'
      )
        onTaskChanged();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <details className="task-planning">
      <summary data-testid="task-links-open">{t('githubLinks')}</summary>
      <div className="task-planning-content">
        {error && <ErrorNotice code={error} testId="task-links-error" />}
        {loading ? (
          <p className="field-help">{t('common:loading')}</p>
        ) : links.length === 0 ? (
          <p className="field-help">{t('githubLinksEmpty')}</p>
        ) : (
          <ul className="task-link-list" role="list">
            {links.map((link) => (
              <li key={link.id} className="task-progress-entry">
                <div className="task-row-meta">
                  <a href={link.url} target="_blank" rel="noopener noreferrer">
                    {linkLabel(link)}
                  </a>
                  <span className="badge badge-muted">
                    {t(
                      link.kind === 'pull_request'
                        ? 'githubLinkPullRequest'
                        : 'githubLinkCommit',
                    )}
                  </span>
                  {link.cached_state !== null && (
                    <span className="badge badge-muted">
                      {t(stateKey[link.cached_state])}
                    </span>
                  )}
                </div>
                {link.title !== '' && (
                  <p className="user-content">{link.title}</p>
                )}
                {canWrite && (
                  <div className="form-actions">
                    <button
                      type="button"
                      className="button button-secondary"
                      data-testid="task-link-sync"
                      disabled={busy}
                      onClick={() => void syncLink(link)}
                    >
                      {t('githubLinkSync')}
                    </button>
                    <button
                      type="button"
                      className="button button-secondary"
                      data-testid="task-link-remove"
                      disabled={busy}
                      onClick={() => void removeLink(link)}
                    >
                      {t('githubLinkRemove')}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {canWrite && (
          <form
            className="task-form"
            onSubmit={(event) => void addLink(event)}
            noValidate
            data-testid="task-link-form"
          >
            <div className="form-field">
              <label htmlFor={inputId}>{t('githubLinkInput')}</label>
              <input
                id={inputId}
                data-testid="task-link-input"
                value={ref}
                maxLength={2048}
                onChange={(event) => setRef(event.target.value)}
              />
            </div>
            <div className="form-actions">
              <button
                type="submit"
                className="button button-secondary"
                data-testid="task-link-submit"
                disabled={busy || ref.trim() === ''}
              >
                {t('githubLinkAdd')}
              </button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}
