import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  taskReviewHistorySchema,
  taskReviewSchema,
  taskReviewStatusViewSchema,
  type Task,
  type TaskReview,
  type TaskReviewStatusView,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

/**
 * The completion mode a review submission reuses. It mirrors the kernel rule:
 * the actor's own active claim wins, a grouping task submits its finished
 * children, and everything else is the claim-free human path.
 */
export type TaskReviewSubmitMode =
  | { mode: 'claimed'; generation: string }
  | { mode: 'quick' }
  | { mode: 'grouping' };

export function reviewSubmitMode(
  task: Task,
  actorId: string,
): TaskReviewSubmitMode {
  const claim = task.active_claim;
  if (claim !== null && claim.principal_id === actorId)
    return { mode: 'claimed', generation: claim.generation };
  if (task.child_count > 0) return { mode: 'grouping' };
  return { mode: 'quick' };
}

function submitBody(
  mode: TaskReviewSubmitMode,
  result: string,
): Record<string, unknown> {
  if (mode.mode === 'claimed')
    return { mode: 'claimed', generation: mode.generation, result };
  if (mode.mode === 'grouping') return { mode: 'grouping', result };
  return { mode: 'quick', result };
}

export interface TaskReviewStatus {
  status: TaskReviewStatusView | null;
  history: TaskReview[];
  reload: () => void;
  busy: boolean;
  error: string | null;
  notice: string | null;
  submit: (mode: TaskReviewSubmitMode, result: string) => Promise<boolean>;
  accept: (reason: string) => Promise<boolean>;
  changes: (reason: string) => Promise<boolean>;
}

/**
 * Task-scoped review state. One fetch of `/review/status` gives TaskDetail the
 * binding, and the same hook performs the three mutations so the panel and the
 * detail view never keep two copies of the pending request.
 */
export function useTaskReviewStatus(
  api: ApiClient,
  taskId: string,
  taskVersion: number,
): TaskReviewStatus {
  const [status, setStatus] = useState<TaskReviewStatusView | null>(null);
  const [history, setHistory] = useState<TaskReview[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    api
      .request(
        `/tasks/${encodeURIComponent(taskId)}/review/status`,
        taskReviewStatusViewSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (!controller.signal.aborted) setStatus(response);
      })
      .catch((failure) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setError(errorCode(failure));
      });
    return () => controller.abort();
  }, [api, taskId, taskVersion, reloadKey]);

  // History is additive and only meaningful once a request exists. It is
  // loaded lazily so an ordinary direct task pays for one status read only.
  const requestId = status?.request?.id ?? null;
  useEffect(() => {
    if (requestId === null) {
      setHistory([]);
      return;
    }
    const controller = new AbortController();
    api
      .request(
        `/tasks/${encodeURIComponent(taskId)}/review/history?limit=20&order=newest`,
        taskReviewHistorySchema,
        { signal: controller.signal },
      )
      .then((page) => {
        if (!controller.signal.aborted) setHistory(page.items);
      })
      .catch((failure) => {
        if (!aborted(failure) && !controller.signal.aborted) setHistory([]);
      });
    return () => controller.abort();
  }, [api, taskId, requestId, reloadKey]);

  useEffect(() => () => request.current?.abort(), []);

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);

  const mutate = useCallback(
    async (
      action: 'submit' | 'accept' | 'changes',
      body: Record<string, unknown>,
      version: number,
      success: string,
    ): Promise<boolean> => {
      const controller = new AbortController();
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await api.request(
          `/tasks/${encodeURIComponent(taskId)}/review/${action}`,
          taskReviewSchema,
          {
            method: 'POST',
            body,
            version,
            csrf: true,
            idempotencyKey: newIdempotencyKey(),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return false;
        setNotice(success);
        setReloadKey((value) => value + 1);
        return true;
      } catch (failure) {
        if (!aborted(failure) && !controller.signal.aborted)
          setError(errorCode(failure));
        return false;
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [api, taskId],
  );

  const submit = useCallback(
    (mode: TaskReviewSubmitMode, result: string) =>
      mutate(
        'submit',
        submitBody(mode, result),
        // A submission binds the task version the actor saw.
        taskVersion,
        'reviewSubmitted',
      ),
    [mutate, taskVersion],
  );

  const accept = useCallback(
    (reason: string) => {
      const current = status;
      if (current === null || current.request === null)
        return Promise.resolve(false);
      const body: Record<string, unknown> = { request_id: current.request.id };
      if (reason.trim() !== '') body.reason = reason;
      return mutate('accept', body, current.task_version, 'reviewDecided');
    },
    [mutate, status],
  );

  const changes = useCallback(
    (reason: string) => {
      const current = status;
      if (current === null || current.request === null)
        return Promise.resolve(false);
      // The kernel refuses a blank reason; the UI keeps the same contract.
      if (reason.trim() === '') return Promise.resolve(false);
      return mutate(
        'changes',
        { request_id: current.request.id, reason },
        current.task_version,
        'reviewDecided',
      );
    },
    [mutate, status],
  );

  return {
    status,
    history,
    reload,
    busy,
    error,
    notice,
    submit,
    accept,
    changes,
  };
}

export function TaskReviewView({
  status,
  history = [],
  actorId,
  actorKind,
  canVerify,
  busy,
  error,
  notice,
  onSubmit,
  onAccept,
  onChanges,
  onReload,
}: {
  status: TaskReviewStatusView | null;
  history?: readonly TaskReview[];
  actorId: string;
  actorKind: 'human' | 'agent';
  canVerify: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  onSubmit: (result: string) => void;
  onAccept: (reason: string) => void;
  onChanges: (reason: string) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation(['tasks', 'projectSettings']);
  const [result, setResult] = useState('');
  const [reason, setReason] = useState('');

  const bound = status !== null && status.eligibility.binding === 'review';
  // Ordinary direct completion stays exactly as it was: no review surface.
  // A finished, archived or reopened task with recorded history still shows
  // that history read-only, even when the current binding is direct again.
  if (status === null && error === null) return null;
  if (
    status !== null &&
    !bound &&
    status.request === null &&
    status.decision === null
  )
    return null;

  const items: readonly TaskReview[] =
    history.length > 0
      ? history
      : status?.request
        ? [
            {
              request: status.request,
              decision: status.decision,
              status: status.status ?? 'pending',
            },
          ]
        : [];

  return (
    <section
      className="task-review"
      aria-label={t('reviewTitle')}
      data-testid="task-review"
    >
      <h3>{t('reviewTitle')}</h3>
      {error !== null && (
        <ErrorNotice
          code={error}
          onRetry={onReload}
          testId="task-review-error"
        />
      )}
      {notice !== null && (
        <Notice tone="info" testId="task-review-notice">
          {t(notice)}
        </Notice>
      )}
      {status === null && (
        <p className="field-help" data-testid="task-review-load-error">
          {t('reviewLoadError')}
        </p>
      )}
      {status !== null && (
        <TaskReviewBody
          view={status}
          items={items}
          result={result}
          reason={reason}
          busy={busy}
          canVerify={canVerify}
          actorId={actorId}
          actorKind={actorKind}
          setResult={setResult}
          setReason={setReason}
          onSubmit={onSubmit}
          onAccept={onAccept}
          onChanges={onChanges}
        />
      )}
    </section>
  );
}

function TaskReviewBody({
  view,
  items,
  result,
  reason,
  busy,
  canVerify,
  actorId,
  actorKind,
  setResult,
  setReason,
  onSubmit,
  onAccept,
  onChanges,
}: {
  view: TaskReviewStatusView;
  items: readonly TaskReview[];
  result: string;
  reason: string;
  busy: boolean;
  canVerify: boolean;
  actorId: string;
  actorKind: 'human' | 'agent';
  setResult: (value: string) => void;
  setReason: (value: string) => void;
  onSubmit: (result: string) => void;
  onAccept: (reason: string) => void;
  onChanges: (reason: string) => void;
}) {
  const { t } = useTranslation(['tasks', 'projectSettings']);
  const bound = view.eligibility.binding === 'review';
  // Mutation controls exist only while the server still binds this task to a
  // review. History is always rendered read-only.
  const canSubmit =
    bound && view.eligibility.can_submit && view.status !== 'pending';
  // A decision belongs only to a different, current, active human reviewer.
  const submitter = view.request?.requested_by_id === actorId;
  const canDecide =
    bound &&
    canVerify &&
    actorKind === 'human' &&
    view.eligibility.can_decide === true &&
    !submitter;
  const role = view.eligibility.project_role;
  const pending = view.status === 'pending';
  const blocked = view.eligibility.decision_blocked_reason;

  return (
    <>
      {bound && (
        <p className="field-help" data-testid="task-review-role">
          {t('reviewRole', {
            role:
              role === 'owner'
                ? t('roles.owner', { ns: 'projectSettings' })
                : role === 'maintainer'
                  ? t('roles.maintainer', { ns: 'projectSettings' })
                  : t('reviewRoleNone'),
            version: view.task_version,
          })}
        </p>
      )}

      {view.request !== null && (
        <>
          <div className="form-field">
            <p className="field-help">{t('reviewCriterion')}</p>
            <p className="user-content" data-testid="task-review-criterion">
              {view.request.criterion_text !== ''
                ? view.request.criterion_text
                : view.request.criterion_ref}
            </p>
          </div>
          <div className="form-field">
            <p className="field-help">{t('reviewResult')}</p>
            <p className="user-content" data-testid="task-review-result-text">
              {view.request.result}
            </p>
          </div>
        </>
      )}

      {pending && (
        <p className="field-help" data-testid="task-review-waiting">
          {t('reviewWaiting')}
        </p>
      )}
      {pending && !canDecide && blocked !== null && (
        <p className="field-help" data-testid="task-review-not-allowed">
          {t(`reviewBlocked_${blocked}`)}
        </p>
      )}

      {canSubmit && (
        <form
          className="form-field"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(result);
          }}
        >
          <label htmlFor="task-review-result">{t('reviewResult')}</label>
          <textarea
            id="task-review-result"
            data-testid="task-review-result"
            rows={4}
            maxLength={20000}
            value={result}
            onChange={(event) => setResult(event.target.value)}
          />
          <button
            className="button button-primary"
            type="submit"
            data-testid="task-review-submit"
            disabled={busy || result.trim() === ''}
          >
            {t(busy ? 'reviewSubmitting' : 'reviewSubmit')}
          </button>
        </form>
      )}

      {pending && canDecide && view.request !== null && (
        <div
          className="task-review-decision"
          data-testid="task-review-decision"
        >
          <h4>{t('reviewDecisionTitle')}</h4>
          <div className="form-field">
            <label htmlFor="task-review-reason">{t('reviewReason')}</label>
            <textarea
              id="task-review-reason"
              data-testid="task-review-reason"
              rows={3}
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <p className="field-help" data-testid="task-review-reason-required">
              {t('reviewReasonRequired')}
            </p>
          </div>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="button"
              data-testid="task-review-accept"
              disabled={busy}
              onClick={() => onAccept(reason)}
            >
              {t(busy ? 'reviewAccepting' : 'reviewAccept')}
            </button>
            <button
              className="button button-secondary"
              type="button"
              data-testid="task-review-changes"
              disabled={busy || reason.trim() === ''}
              onClick={() => onChanges(reason)}
            >
              {t(busy ? 'reviewRequestingChanges' : 'reviewChanges')}
            </button>
          </div>
        </div>
      )}

      {view.request !== null && (
        <div className="task-review-history" data-testid="task-review-history">
          <h4>{t('reviewHistoryTitle')}</h4>
          {items.length === 0 ? (
            <p className="field-help">{t('reviewHistoryEmpty')}</p>
          ) : (
            <ul>
              {items.map((item) => (
                <li
                  key={item.request.id}
                  data-testid="task-review-history-item"
                >
                  <span>
                    {t(
                      item.request.restored && item.decision === null
                        ? 'reviewStatusRestored'
                        : item.status === 'accepted'
                          ? 'reviewStatusAccepted'
                          : item.status === 'changes_requested'
                            ? 'reviewStatusChangesRequested'
                            : 'reviewStatusPending',
                    )}
                  </span>
                  {item.decision !== null && item.decision.reason !== '' && (
                    <p
                      className="user-content"
                      data-testid="task-review-history-reason"
                    >
                      {item.decision.reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Container: fetches the status and history itself and renders the
 * presentational view. TaskDetail uses the hook directly so it can learn the
 * binding without a second request.
 */
export function TaskReviewPanel({
  api,
  task,
  actorId,
  actorKind,
  canVerify,
  onChanged,
}: {
  api: ApiClient;
  task: Task;
  actorId: string;
  actorKind: 'human' | 'agent';
  canVerify: boolean;
  onChanged?: () => void;
}) {
  const review = useTaskReviewStatus(api, task.id, task.version);
  const mode = reviewSubmitMode(task, actorId);
  const done = () => {
    onChanged?.();
    review.reload();
  };
  return (
    <TaskReviewView
      status={review.status}
      history={review.history}
      actorId={actorId}
      actorKind={actorKind}
      canVerify={canVerify}
      busy={review.busy}
      error={review.error}
      notice={review.notice}
      onReload={review.reload}
      onSubmit={(result) => {
        void review.submit(mode, result).then((ok) => {
          if (ok) done();
        });
      }}
      onAccept={(reason) => {
        void review.accept(reason).then((ok) => {
          if (ok) done();
        });
      }}
      onChanges={(reason) => {
        void review.changes(reason).then((ok) => {
          if (ok) done();
        });
      }}
    />
  );
}
