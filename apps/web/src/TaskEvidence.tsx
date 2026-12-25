import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatInstant, type Locale } from '@arkebraid/i18n';
import {
  artifactReferenceListResponseSchema,
  evidenceProvenanceSchema,
  evidenceVerdictSchema,
  taskEvidenceCreateSchema,
  taskEvidenceListResponseSchema,
  taskEvidenceSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
  taskSubmissionListResponseSchema,
  taskSubmissionSchema,
  type ArtifactReference,
  type Task,
  type TaskEvidence,
  type TaskSubmission,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import { newIdempotencyKey, samePayload } from './drafts.js';

type EvidenceProvenance = (typeof evidenceProvenanceSchema.options)[number];
type EvidenceVerdict = (typeof evidenceVerdictSchema.options)[number];

const provenanceKeys: Record<EvidenceProvenance, string> = {
  self_report: 'evidenceProvenanceSelfReport',
  external_observation: 'evidenceProvenanceObservation',
  verified: 'evidenceProvenanceVerified',
  restored_verified: 'evidenceProvenanceRestored',
};

const verdictKeys: Record<EvidenceVerdict, string> = {
  satisfied: 'evidenceVerdictSatisfied',
  not_satisfied: 'evidenceVerdictNotSatisfied',
  unknown: 'evidenceVerdictUnknown',
};

function stateKey(value: string): string {
  switch (value) {
    case 'open':
      return 'evidenceStateOpen';
    case 'draft':
      return 'evidenceStateDraft';
    case 'merged':
      return 'evidenceStateMerged';
    default:
      return 'evidenceStateClosed';
  }
}

const shortId = (value: string) => value.slice(0, 8);

export type EvidenceWriteAction = 'submission' | 'report' | 'verification';

/**
 * One stable idempotency key per task, action and payload intent. An ambiguous
 * failure keeps the intent so a manual retry resends the exact same key instead
 * of risking a duplicate record; an accepted result clears it, and a changed
 * payload, action or task deliberately starts a new intent. The intent lives in
 * component memory only: nothing is persisted and there are no background
 * retries.
 */
export interface EvidenceWriteIntent {
  readonly key: string;
  readonly payload: {
    readonly task_id: string;
    readonly action: EvidenceWriteAction;
    readonly body: unknown;
  };
}

export function evidenceWriteIntent(
  current: EvidenceWriteIntent | null,
  taskId: string,
  action: EvidenceWriteAction,
  body: unknown,
): EvidenceWriteIntent {
  const payload = { task_id: taskId, action, body };
  if (current && samePayload(current.payload, payload)) return current;
  return { key: newIdempotencyKey(), payload };
}

/**
 * One evidence write attempt. The caller owns the intent, so the key is part of
 * the request and a retry after a lost response reuses it.
 */
export async function sendEvidenceWrite<T>(args: {
  api: ApiClient;
  path: string;
  schema: { parse(value: unknown): T };
  body: unknown;
  intent: EvidenceWriteIntent;
  signal: AbortSignal;
}): Promise<T> {
  return args.api.request(args.path, args.schema, {
    method: 'POST',
    body: args.body,
    csrf: true,
    idempotencyKey: args.intent.key,
    signal: args.signal,
  });
}

/**
 * Presentational evidence history: provenance, authored versus provider
 * revision, historical criteria and restored rows, plus the verification
 * affordance for another principal's valid local submission.
 */
export function TaskEvidenceList({
  evidence,
  submissions,
  submissionById,
  actorId,
  canVerify,
  locale,
  timezone,
  busy,
  onVerify,
}: {
  evidence: TaskEvidence[];
  submissions: TaskSubmission[];
  submissionById: Map<string, TaskSubmission>;
  actorId: string;
  canVerify: boolean;
  locale: Locale;
  timezone: string;
  busy: boolean;
  onVerify: (row: TaskEvidence, submission: TaskSubmission) => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'common']);
  function verifiable(row: TaskEvidence): TaskSubmission | null {
    if (!canVerify) return null;
    if (row.restored) return null;
    if (row.provenance !== 'self_report') return null;
    if (row.submission_id === null) return null;
    const submission = submissionById.get(row.submission_id);
    if (submission === undefined) return null;
    if (submission.restored) return null;
    if (submission.submitter_id === actorId) return null;
    return submission;
  }
  return (
    <>
      {evidence.length > 0 && (
        <ul className="task-evidence-list" role="list">
          {evidence.map((row) => {
            const submission = verifiable(row);
            const artifact = row.artifact;
            return (
              <li
                key={row.id}
                className="task-progress-entry"
                data-testid="task-evidence-item"
                data-provenance={row.provenance}
                data-submission-id={row.submission_id ?? ''}
              >
                <div className="task-row-meta">
                  <span className="badge badge-muted">
                    {t(provenanceKeys[row.provenance])}
                  </span>
                  {row.criteria_missing === true && (
                    <span className="badge badge-muted">
                      {t('evidenceCriteriaMissing')}
                    </span>
                  )}
                  {row.restored && (
                    <span className="badge badge-muted">
                      {t('evidenceRestored')}
                    </span>
                  )}
                </div>
                <p className="task-row-meta">
                  {t('evidenceVerdictLabel')}: {t(verdictKeys[row.verdict])}
                </p>
                {row.criterion_ref !== null && (
                  <p className="field-help">
                    {t('evidenceCriterion', {
                      ref: row.criterion_ref,
                      version: row.criterion_version ?? '',
                    })}
                  </p>
                )}
                {artifact !== null && (
                  <div className="task-row-meta">
                    <a
                      href={artifact.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {artifact.repo_owner !== null &&
                      artifact.repo_name !== null
                        ? `${artifact.repo_owner}/${artifact.repo_name}`
                        : artifact.url}
                    </a>
                    <span className="badge badge-muted">{artifact.kind}</span>
                    <span className="field-help">
                      {t('evidenceAuthoredRevision', {
                        revision: artifact.revision ?? t('evidenceUnknown'),
                        commit: artifact.commit ?? t('evidenceUnknown'),
                      })}
                    </span>
                    <span className="field-help">
                      {t('evidenceProviderRevision', {
                        commit:
                          artifact.observed_commit ?? t('evidenceUnknown'),
                        state:
                          artifact.observed_state === null
                            ? t('evidenceUnknown')
                            : t(stateKey(artifact.observed_state)),
                      })}
                    </span>
                  </div>
                )}
                <p className="field-help">
                  {formatInstant(row.created_at, locale, timezone)}
                </p>
                {submission !== null && (
                  <div className="form-actions">
                    <button
                      type="button"
                      className="button button-secondary"
                      data-testid="task-evidence-verify"
                      data-submission-id={submission.id}
                      disabled={busy}
                      onClick={() => onVerify(row, submission)}
                    >
                      {t('evidenceVerify')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {submissions.length > 0 && (
        <ul className="task-evidence-list" role="list">
          {submissions.map((submission) => (
            <li
              key={submission.id}
              className="task-progress-entry"
              data-testid="task-evidence-submission"
            >
              <p className="task-row-meta">
                {t('evidenceSubmissionLabel', {
                  id: shortId(submission.id),
                })}
              </p>
              <p className="user-content">{submission.result}</p>
              <p className="field-help">
                {formatInstant(submission.created_at, locale, timezone)}
              </p>
              {submission.restored && (
                <span className="badge badge-muted">
                  {t('evidenceRestored')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The evidence panel is strictly opt-in: nothing is fetched until the reader
 * opens it, so the released task-detail read path keeps its exact requests.
 */
export function TaskEvidence({
  api,
  task,
  locale,
  timezone,
  actorId,
  canWrite,
  canVerify,
  onTaskChanged,
}: {
  api: ApiClient;
  task: Task;
  locale: Locale;
  timezone: string;
  actorId: string;
  canWrite: boolean;
  canVerify: boolean;
  onTaskChanged: () => void;
}) {
  const { t } = useTranslation(['taskPlanning', 'common']);
  const [opened, setOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [evidence, setEvidence] = useState<TaskEvidence[]>([]);
  const [submissions, setSubmissions] = useState<TaskSubmission[]>([]);
  const [references, setReferences] = useState<ArtifactReference[]>([]);
  const [result, setResult] = useState('');
  const [referenceId, setReferenceId] = useState('');
  const [verdict, setVerdict] = useState<EvidenceVerdict>('satisfied');
  const request = useRef<AbortController | null>(null);
  const submissionIntent = useRef<EvidenceWriteIntent | null>(null);
  const reportIntent = useRef<EvidenceWriteIntent | null>(null);
  const verifyIntent = useRef<EvidenceWriteIntent | null>(null);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!opened) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    const taskPath = `/tasks/${encodeURIComponent(task.id)}`;
    void Promise.all([
      api.request(`${taskPath}/evidence`, taskEvidenceListResponseSchema, {
        signal: controller.signal,
      }),
      api.request(`${taskPath}/submissions`, taskSubmissionListResponseSchema, {
        signal: controller.signal,
      }),
      api.request(
        `${taskPath}/references`,
        artifactReferenceListResponseSchema,
        { signal: controller.signal },
      ),
    ])
      .then(([evidencePage, submissionPage, referencePage]) => {
        if (controller.signal.aborted) return;
        setEvidence(evidencePage.evidence);
        setSubmissions(submissionPage.submissions);
        setReferences(referencePage.references);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (aborted(failure) || controller.signal.aborted) return;
        setError(errorCode(failure));
        setLoading(false);
      });
    return () => controller.abort();
  }, [api, opened, task.id, task.version]);

  const submissionById = new Map(
    submissions.map((submission) => [submission.id, submission] as const),
  );

  async function recordSubmission(event: React.FormEvent) {
    event.preventDefault();
    const value = result.trim();
    if (busy || value === '') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const parsed = taskSubmissionCreateSchema.parse({ result: value });
      const intent = evidenceWriteIntent(
        submissionIntent.current,
        task.id,
        'submission',
        parsed,
      );
      submissionIntent.current = intent;
      await sendEvidenceWrite({
        api,
        path: `/tasks/${encodeURIComponent(task.id)}/submissions`,
        schema: taskSubmissionSchema,
        body: parsed,
        intent,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      submissionIntent.current = null;
      setResult('');
      setNotice('evidenceSubmissionSaved');
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function recordEvidence(event: React.FormEvent) {
    event.preventDefault();
    if (busy || referenceId === '') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const parsed = taskEvidenceCreateSchema.parse({
        artifact_id: referenceId,
        verdict,
      });
      const intent = evidenceWriteIntent(
        reportIntent.current,
        task.id,
        'report',
        parsed,
      );
      reportIntent.current = intent;
      await sendEvidenceWrite({
        api,
        path: `/tasks/${encodeURIComponent(task.id)}/evidence`,
        schema: taskEvidenceSchema,
        body: parsed,
        intent,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      reportIntent.current = null;
      setReferenceId('');
      setNotice('evidenceReportSaved');
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function verify(row: TaskEvidence, submission: TaskSubmission) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const parsed = taskEvidenceVerificationCreateSchema.parse({
        evidence_id: row.id,
        submission_id: submission.id,
        verdict: 'satisfied',
      });
      const intent = evidenceWriteIntent(
        verifyIntent.current,
        task.id,
        'verification',
        parsed,
      );
      verifyIntent.current = intent;
      await sendEvidenceWrite({
        api,
        path: `/tasks/${encodeURIComponent(task.id)}/evidence/verifications`,
        schema: taskEvidenceSchema,
        body: parsed,
        intent,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      verifyIntent.current = null;
      setNotice('evidenceVerified');
      onTaskChanged();
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <details
      className="task-evidence"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary data-testid="task-evidence-open">{t('evidenceTitle')}</summary>
      <div className="task-evidence-content">
        {error && <ErrorNotice code={error} testId="task-evidence-error" />}
        {notice !== null && (
          <p className="field-help" data-testid="task-evidence-notice">
            {t(notice)}
          </p>
        )}
        {loading ? (
          <p className="field-help">{t('common:loading')}</p>
        ) : evidence.length === 0 && submissions.length === 0 ? (
          <p className="field-help" data-testid="task-evidence-empty">
            {t('evidenceEmpty')}
          </p>
        ) : (
          <>
            <TaskEvidenceList
              evidence={evidence}
              submissions={submissions}
              submissionById={submissionById}
              actorId={actorId}
              canVerify={canVerify}
              locale={locale}
              timezone={timezone}
              busy={busy}
              onVerify={verify}
            />
          </>
        )}
        {canWrite && (
          <>
            <form
              className="task-form"
              onSubmit={(event) => void recordSubmission(event)}
              noValidate
              data-testid="task-evidence-submission-form"
            >
              <div className="form-field">
                <label htmlFor="task-evidence-result">
                  {t('evidenceResultLabel')}
                </label>
                <textarea
                  id="task-evidence-result"
                  data-testid="task-evidence-result"
                  value={result}
                  maxLength={20000}
                  rows={3}
                  onChange={(event) => setResult(event.target.value)}
                />
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button button-secondary"
                  data-testid="task-evidence-submission-submit"
                  disabled={busy || result.trim() === ''}
                >
                  {t('evidenceSubmitResult')}
                </button>
              </div>
            </form>
            <form
              className="task-form"
              onSubmit={(event) => void recordEvidence(event)}
              noValidate
              data-testid="task-evidence-report-form"
            >
              <div className="form-field">
                <label htmlFor="task-evidence-reference">
                  {t('evidenceReferenceLabel')}
                </label>
                <select
                  id="task-evidence-reference"
                  data-testid="task-evidence-reference"
                  value={referenceId}
                  onChange={(event) => setReferenceId(event.target.value)}
                >
                  <option value="">{t('evidenceReferencePlaceholder')}</option>
                  {references.map((reference) => (
                    <option key={reference.id} value={reference.id}>
                      {reference.label ??
                        reference.external_ref ??
                        reference.url}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="task-evidence-verdict">
                  {t('evidenceVerdictLabel')}
                </label>
                <select
                  id="task-evidence-verdict"
                  data-testid="task-evidence-verdict"
                  value={verdict}
                  onChange={(event) =>
                    setVerdict(evidenceVerdictSchema.parse(event.target.value))
                  }
                >
                  {evidenceVerdictSchema.options.map((option) => (
                    <option key={option} value={option}>
                      {t(verdictKeys[option])}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button button-secondary"
                  data-testid="task-evidence-report-submit"
                  disabled={busy || referenceId === ''}
                >
                  {t('evidenceReport')}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </details>
  );
}
