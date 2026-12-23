import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  artifactReferenceKindSchema,
  artifactReferenceListResponseSchema,
  artifactReferenceSchema,
  type ArtifactReference,
  type ArtifactReferenceKind,
  type Task,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

const kindKeys: Record<ArtifactReferenceKind, string> = {
  pull_request: 'artifactReferenceKindPullRequest',
  commit: 'artifactReferenceKindCommit',
  ci_run: 'artifactReferenceKindCiRun',
  document_url: 'artifactReferenceKindDocumentUrl',
  report_url: 'artifactReferenceKindReportUrl',
  generic_reference: 'artifactReferenceKindGeneric',
};

const artifactReferenceLabel = (reference: ArtifactReference) =>
  reference.label ??
  (reference.kind === 'pull_request'
    ? `${reference.repo_owner ?? ''}/${reference.repo_name ?? ''}#${reference.external_ref ?? ''}`
    : (reference.external_ref ?? reference.url));

export function ArtifactReferenceList({
  references,
  canWrite,
  busy,
  onRemove,
}: {
  references: ArtifactReference[];
  canWrite: boolean;
  busy: boolean;
  onRemove: (reference: ArtifactReference) => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'tasks', 'common']);
  if (references.length === 0) {
    return <p className="field-help">{t('artifactReferencesEmpty')}</p>;
  }
  return (
    <ul className="task-link-list" role="list">
      {references.map((reference) => (
        <li key={reference.id} className="task-progress-entry">
          <div className="task-row-meta">
            <a href={reference.url} target="_blank" rel="noopener noreferrer">
              {artifactReferenceLabel(reference)}
            </a>
            <span className="badge badge-muted">
              {t(kindKeys[reference.kind])}
            </span>
          </div>
          {reference.title !== '' && (
            <p className="user-content">{reference.title}</p>
          )}
          {canWrite && (
            <div className="form-actions">
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-artifact-reference-remove"
                disabled={busy}
                onClick={() => onRemove(reference)}
              >
                {t('artifactReferenceRemove')}
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function TaskArtifactReferences({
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
  const [references, setReferences] = useState<ArtifactReference[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<ArtifactReferenceKind>('document_url');
  const [value, setValue] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    // A task/version reload supersedes any in-flight continuation or mutation.
    request.current?.abort();
    request.current = null;
    const controller = new AbortController();
    setLoading(true);
    setLoadingMore(false);
    setBusy(false);
    setError(null);
    void api
      .request(
        `/tasks/${encodeURIComponent(task.id)}/references`,
        artifactReferenceListResponseSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setReferences(response.references);
        setNextCursor(response.next_cursor);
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

  const githubKind =
    kind === 'pull_request' || kind === 'commit' || kind === 'ci_run';

  async function addReference(event: FormEvent) {
    event.preventDefault();
    const target = value.trim();
    if (busy || loadingMore || target === '') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(task.id)}/references`,
        artifactReferenceSchema,
        {
          method: 'POST',
          body: {
            kind,
            ...(githubKind ? { ref: target } : { url: target }),
            progress_id: null,
            title: '',
            label: label.trim() === '' ? null : label.trim(),
            source: 'user',
            revision: null,
            commit: null,
            version: null,
          },
          version: task.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setValue('');
      setLabel('');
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
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function loadOlderReferences() {
    if (busy || loadingMore || nextCursor === null) return;
    const controller = new AbortController();
    request.current = controller;
    setLoadingMore(true);
    setError(null);
    try {
      const parameters = new URLSearchParams({ cursor: nextCursor });
      const response = await api.request(
        `/tasks/${encodeURIComponent(task.id)}/references?${parameters}`,
        artifactReferenceListResponseSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setReferences((current) => [...current, ...response.references]);
      setNextCursor(response.next_cursor);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  async function removeReference(reference: ArtifactReference) {
    if (busy || loadingMore) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(task.id)}/references/${encodeURIComponent(reference.id)}`,
        artifactReferenceSchema,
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
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <details className="task-planning">
      <summary data-testid="task-artifact-references-open">
        {t('artifactReferences')}
      </summary>
      <div className="task-planning-content">
        {error && (
          <ErrorNotice code={error} testId="task-artifact-references-error" />
        )}
        {loading ? (
          <p className="field-help">{t('common:loading')}</p>
        ) : references.length === 0 ? (
          <p className="field-help">{t('artifactReferencesEmpty')}</p>
        ) : (
          <>
            <ArtifactReferenceList
              references={references}
              canWrite={canWrite}
              busy={busy}
              onRemove={(reference) => void removeReference(reference)}
            />
            {nextCursor !== null && (
              <div className="form-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  data-testid="task-artifact-references-load-more"
                  disabled={loadingMore || busy}
                  onClick={() => void loadOlderReferences()}
                >
                  {t('artifactReferencesLoadMore')}
                </button>
              </div>
            )}
          </>
        )}
        {canWrite && (
          <form
            className="task-form"
            onSubmit={(event) => void addReference(event)}
            noValidate
            data-testid="task-artifact-reference-form"
          >
            <div className="form-field">
              <label htmlFor={`${inputId}-kind`}>
                {t('artifactReferenceKind')}
              </label>
              <select
                id={`${inputId}-kind`}
                data-testid="task-artifact-reference-kind"
                value={kind}
                onChange={(event) =>
                  setKind(
                    artifactReferenceKindSchema.parse(
                      event.target.value,
                    ) as ArtifactReferenceKind,
                  )
                }
              >
                {artifactReferenceKindSchema.options.map((option) => (
                  <option key={option} value={option}>
                    {t(kindKeys[option])}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor={inputId}>{t('artifactReferenceValue')}</label>
              <input
                id={inputId}
                data-testid="task-artifact-reference-input"
                value={value}
                maxLength={2048}
                placeholder={t('artifactReferenceValuePlaceholder')}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor={`${inputId}-label`}>
                {t('artifactReferenceLabel')}
              </label>
              <input
                id={`${inputId}-label`}
                data-testid="task-artifact-reference-label"
                value={label}
                maxLength={120}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div className="form-actions">
              <button
                type="submit"
                className="button button-secondary"
                data-testid="task-artifact-reference-submit"
                disabled={busy || loadingMore || value.trim() === ''}
              >
                {t('artifactReferenceAdd')}
              </button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}
