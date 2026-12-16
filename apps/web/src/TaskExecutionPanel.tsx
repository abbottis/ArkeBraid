import { useTranslation } from 'react-i18next';
import type { Task } from '@arkebraid/contracts';
import { ErrorNotice, Notice } from './components.js';
import type { TaskExecutionDraft, TaskExecutionIntent } from './drafts.js';
import type { PreferenceDraft } from './preferences.js';
import { blockingReasons } from './TaskHierarchy.js';
import { taskExecutionAvailability } from './taskExecutionAvailability.js';
import { formatTaskInstant } from './taskInstant.js';

export interface TaskExecutionPanelProps {
  task: Task;
  actorId: string;
  actorKind: 'human' | 'agent';
  projectStatus: 'active' | 'paused' | 'archived';
  draft: PreferenceDraft;
  execution: TaskExecutionDraft;
  executionIntent: TaskExecutionIntent | null;
  executionError: string | null;
  executionBusy: boolean;
  recoveryValidation: string | null;
  busy: boolean;
  onUpdateExecution: (patch: Partial<TaskExecutionDraft>) => void;
  onClearRecoveryValidation: () => void;
  onRetryExecution: () => void;
  onClaim: () => void;
  onRelease: () => void;
  onComplete: () => void;
  onRecover: () => void;
}

export function TaskExecutionPanel({
  task,
  actorId,
  actorKind,
  projectStatus,
  draft,
  execution,
  executionIntent,
  executionError,
  executionBusy,
  recoveryValidation,
  busy,
  onUpdateExecution,
  onClearRecoveryValidation,
  onRetryExecution,
  onClaim,
  onRelease,
  onComplete,
  onRecover,
}: TaskExecutionPanelProps) {
  const { t } = useTranslation(['tasks', 'taskPlanning']);
  const claim = task.active_claim;
  const ownClaim = claim !== null && claim.principal_id === actorId;
  const foreignClaim = claim !== null && claim.principal_id !== actorId;
  const foreignAssignee =
    task.assignee_id !== null && task.assignee_id !== actorId;
  const isTrashed = task.trashed_at !== null;
  const archived = projectStatus === 'archived';
  const paused = projectStatus === 'paused';
  const blockers = blockingReasons(task);
  const grouping = task.child_count > 0;
  const terminal = task.lifecycle === 'done' || task.lifecycle === 'cancelled';
  const mayTakeOver = !paused && blockers.length === 0;
  const recoveryAction = mayTakeOver ? execution.recoveryAction : 'release';
  const executionDisabled = busy || executionBusy || executionIntent !== null;
  const { canStart, canUnclaimedDone, canClaimDone } =
    taskExecutionAvailability(task, actorId, actorKind, projectStatus);
  const canRelease = !isTrashed && !archived && ownClaim;
  // Owner recovery is the only deliberate foreign takeover and always needs a
  // reason. Normal Start/Done never see a foreign assignment or claim.
  const recoveryVisible =
    !grouping &&
    actorKind === 'human' &&
    !isTrashed &&
    !archived &&
    !terminal &&
    (mayTakeOver || claim !== null) &&
    (foreignClaim || (claim === null && foreignAssignee));

  return (
    <section
      className="task-execution"
      aria-label={t('executionTitle')}
      data-testid="task-execution"
    >
      <h3>{t('executionTitle')}</h3>
      {paused && <p className="field-help">{t('pausedExecution')}</p>}
      {claim !== null && (
        <>
          <p className="claim-holder" data-testid="task-claim-holder">
            {ownClaim
              ? t('claimHeldByYou')
              : t('claimHeldByName', { name: claim.principal.display_name })}
          </p>
          <p
            className="claim-timestamps field-help"
            data-testid="task-claim-started"
          >
            {t('claimStartedAt', {
              time: formatTaskInstant(claim.acquired_at, draft),
            })}
          </p>
          {claim.acknowledged_handoff_id !== null && (
            <p
              className="claim-timestamps field-help"
              data-testid="task-claim-acknowledged"
            >
              {t('taskPlanning:acknowledgedHandoff')}
            </p>
          )}
          <p
            className="claim-timestamps field-help"
            data-testid="task-claim-last-saved"
          >
            {claim.last_progress_at !== null
              ? t('lastSavedAt', {
                  time: formatTaskInstant(claim.last_progress_at, draft),
                })
              : t('noSavedProgress')}
          </p>
        </>
      )}
      {executionError && (
        <ErrorNotice code={executionError} testId="task-execution-error" />
      )}
      {executionIntent && (
        <div className="execution-actions">
          <p className="field-help" data-testid="task-execution-pending">
            {t('pendingExecution')}
          </p>
          <button
            type="button"
            className="button button-secondary"
            data-testid="task-execution-retry"
            disabled={executionBusy || busy}
            onClick={onRetryExecution}
          >
            {t('retry', { ns: 'common' })}
          </button>
        </div>
      )}
      {(canClaimDone || canUnclaimedDone) && (
        <div className="form-field">
          <label htmlFor="task-result">{t('resultLabel')}</label>
          <textarea
            id="task-result"
            data-testid="task-result"
            value={execution.result}
            maxLength={40_000}
            rows={3}
            onChange={(event) =>
              onUpdateExecution({ result: event.target.value })
            }
          />
          <p className="field-help">{t('resultHint')}</p>
        </div>
      )}
      {canStart && (
        <div className="execution-actions">
          <button
            type="button"
            className="button button-primary"
            data-testid="task-start"
            disabled={executionDisabled}
            onClick={onClaim}
          >
            {t('start')}
          </button>
        </div>
      )}
      {canRelease && (
        <div className="execution-actions">
          <button
            type="button"
            className="button button-secondary"
            data-testid="task-release"
            disabled={executionDisabled}
            onClick={onRelease}
          >
            {t('release')}
          </button>
          {canClaimDone && (
            <button
              type="button"
              className="button button-primary"
              data-testid="task-done"
              disabled={executionDisabled}
              onClick={onComplete}
            >
              {t('done')}
            </button>
          )}
        </div>
      )}
      {canUnclaimedDone && (
        <div className="execution-actions">
          <button
            type="button"
            className="button button-primary"
            data-testid="task-done"
            disabled={executionDisabled}
            onClick={onComplete}
          >
            {t('done')}
          </button>
        </div>
      )}
      {recoveryVisible && (
        <div className="recovery-panel">
          <h4>{t('recoveryTitle')}</h4>
          <p className="field-help">{t('recoveryDescription')}</p>
          {recoveryValidation && (
            <Notice
              tone="error"
              testId="recovery-validation"
              id="recovery-validation"
            >
              {t(recoveryValidation)}
            </Notice>
          )}
          <div className="form-field">
            <label htmlFor="recovery-action">{t('recoveryAction')}</label>
            <div className="select-wrap">
              <select
                id="recovery-action"
                data-testid="recovery-action"
                value={recoveryAction}
                onChange={(event) =>
                  onUpdateExecution({
                    recoveryAction: event.target.value as
                      'release' | 'start' | 'complete',
                  })
                }
              >
                <option value="release" disabled={claim === null}>
                  {t('recoveryRelease')}
                </option>
                {mayTakeOver && (
                  <option value="start">{t('recoveryStart')}</option>
                )}
                {mayTakeOver && (
                  <option value="complete">{t('recoveryComplete')}</option>
                )}
              </select>
            </div>
          </div>
          {recoveryAction === 'release' && claim === null && (
            <p className="field-help">{t('releaseUnavailable')}</p>
          )}
          <div className="form-field">
            <label htmlFor="recovery-reason">{t('recoveryReason')}</label>
            <textarea
              id="recovery-reason"
              data-testid="recovery-reason"
              value={execution.recoveryReason}
              maxLength={2_000}
              rows={3}
              required
              aria-invalid={recoveryValidation !== null}
              aria-describedby={
                recoveryValidation ? 'recovery-validation' : undefined
              }
              onChange={(event) => {
                onClearRecoveryValidation();
                onUpdateExecution({ recoveryReason: event.target.value });
              }}
            />
            <p className="field-help">{t('recoveryReasonHint')}</p>
          </div>
          {recoveryAction === 'complete' && (
            <div className="form-field">
              <label htmlFor="recovery-result">{t('resultLabel')}</label>
              <textarea
                id="recovery-result"
                data-testid="recovery-result"
                value={execution.result}
                maxLength={40_000}
                rows={3}
                onChange={(event) =>
                  onUpdateExecution({ result: event.target.value })
                }
              />
            </div>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="button button-primary"
              data-testid="recovery-submit"
              disabled={
                executionDisabled ||
                (recoveryAction === 'release' && claim === null)
              }
              onClick={onRecover}
            >
              {t('recoverySubmit')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
