import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateOnly } from '@arkebraid/i18n';
import { ArrowLeft, LoaderCircle, RotateCcw, Trash2 } from 'lucide-react';
import {
  projectSchema,
  taskClaimSchema,
  taskReleaseSchema,
  taskCompleteSchema,
  taskRecoverSchema,
  taskSchema,
  type ProjectLabel,
  type Task,
} from '@arkebraid/contracts';
import { ApiClient, ApiFailure, aborted } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import {
  DraftStore,
  editTaskPayload,
  emptyProjectDrafts,
  emptyTaskEditDraft,
  newIdempotencyKey,
  taskActionIntent,
  taskExecutionIntent,
  taskPatch,
  useProjectDrafts,
  type TaskEditDraft,
  type TaskExecutionBody,
  type TaskExecutionIntent,
  type TaskExecutionKind,
} from './drafts.js';
import type { PreferenceDraft } from './preferences.js';
import { QuestionSection } from './Questions.js';
import { Comments } from './Comments.js';
import {
  SubtaskForm,
  TaskChildren,
  blockingReasons,
  lifecycleKey,
  taskNumber,
} from './TaskHierarchy.js';
import { TaskPlanning } from './TaskPlanning.js';
import { TaskMilestoneSection } from './Milestones.js';
import { TaskTemplateCapture } from './Templates.js';
import { TaskLinks } from './TaskLinks.js';
import { TaskArtifactReferences } from './TaskArtifactReferences.js';
import { TaskEvidence } from './TaskEvidence.js';
import { TaskAssignee } from './TaskAssignee.js';
import { TaskLabelChips, TaskLabelPicker } from './TaskLabelPicker.js';
import { TaskExecutionPanel } from './TaskExecutionPanel.js';
import { TaskReadinessSummary } from './TaskReadinessSummary.js';
import {
  TaskReviewView,
  reviewSubmitMode,
  useTaskReviewStatus,
} from './TaskReview.js';
import { taskExecutionAvailability } from './taskExecutionAvailability.js';
import { formatTaskInstant } from './taskInstant.js';

const priorityKey = {
  low: 'priorityLow',
  normal: 'priorityNormal',
  high: 'priorityHigh',
  urgent: 'priorityUrgent',
} as const;

export type Project = ReturnType<typeof projectSchema.parse>;

/**
 * Scope for the evidence panel. The effective project writer role gates the
 * write forms, and both evidence actions additionally require a live project
 * and an untrashed task. Read-only roles and archived projects still see the
 * evidence history.
 */
export function evidenceScope(args: {
  canWrite: boolean;
  canVerify: boolean;
  liveProject: boolean;
  trashed: boolean;
}): { canWrite: boolean; canVerify: boolean } {
  const live = args.liveProject && !args.trashed;
  return {
    canWrite: args.canWrite && live,
    canVerify: args.canVerify && live,
  };
}

export function TaskDetail({
  api,
  projectId,
  taskId,
  actorId,
  actorKind,
  status,
  draft,
  draftStore,
  revision,
  projectLabels,
  writing,
  canWrite,
  canVerify,
  onBack,
  onTaskOpen,
  onSaved,
  onTrashed,
  onRestored,
  decisions,
}: {
  api: ApiClient;
  projectId: string;
  taskId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  status: Project['status'];
  draft: PreferenceDraft;
  draftStore: DraftStore;
  revision: number;
  projectLabels: readonly ProjectLabel[];
  writing: boolean;
  /**
   * Effective project writer role. Distinct from `writing`, which only gates on
   * the archived state; viewers are offered read-only evidence history.
   */
  canWrite: boolean;
  /**
   * Effective human project role may verify another principal's submission.
   * Agents and non-maintainer roles never receive the affordance.
   */
  canVerify: boolean;
  onBack: () => void;
  onTaskOpen: (id: string) => void;
  onSaved: () => void;
  onTrashed: () => void;
  onRestored: () => void;
  decisions?: ReactNode;
}) {
  const { t } = useTranslation(['tasks', 'taskPlanning']);
  const [task, setTask] = useState<Task | null>(null);
  const [latest, setLatest] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [labelsBusy, setLabelsBusy] = useState(false);
  const [labelsError, setLabelsError] = useState<string | null>(null);
  const [labelsNotice, setLabelsNotice] = useState<string | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [executionBusy, setExecutionBusy] = useState(false);
  const [recoveryValidation, setRecoveryValidation] = useState<string | null>(
    null,
  );
  const initialized = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const relationRequest = useRef<AbortController | null>(null);
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const stored = projectDrafts.edit[taskId];
  const [edit, setEdit] = useState<TaskEditDraft | null>(stored ?? null);
  // One status read both exposes the binding to TaskExecutionPanel and drives
  // the review surface. It skips the request until the task is known.
  const review = useTaskReviewStatus(api, taskId, task?.version ?? 0);

  useEffect(
    () => () => {
      controller.current?.abort();
      relationRequest.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setTask(null);
    setError(null);
    setConflict(false);
    if (!initialized.current?.startsWith(`${taskId}:`)) setNotice(null);
    void api
      .request(`/tasks/${encodeURIComponent(taskId)}`, taskSchema, {
        signal: request.signal,
      })
      .then((response) => {
        if (request.signal.aborted) return;
        if (response.project_id !== projectId) setError('not_found');
        else setTask(response);
      })
      .catch((failure: unknown) => {
        if (!aborted(failure) && !request.signal.aborted)
          setError(errorCode(failure));
      });
    return () => request.abort();
  }, [api, projectId, taskId, reload, revision]);

  useEffect(() => {
    if (!task) return;
    const key = `${task.id}:${task.version}`;
    if (initialized.current === key) return;
    initialized.current = key;
    setSelectedLabelIds(task.labels.map((label) => label.id));
    setEdit(stored ?? emptyTaskEditDraft(task, actorId));
    if (stored?.base && stored.base.version !== task.version) {
      setLatest(task);
      setConflict(true);
    }
  }, [task, stored, actorId]);

  function renderDetail(content: ReactNode) {
    return (
      <section className="content-card task-detail" aria-label={t('title')}>
        <button type="button" className="back-link" onClick={onBack}>
          <ArrowLeft size={17} aria-hidden="true" />
          {t('backToTasks')}
        </button>
        <div className="task-detail-content">{content}</div>
      </section>
    );
  }

  if (error && !task) {
    return renderDetail(
      <ErrorNotice
        code={error}
        onRetry={() => setReload((value) => value + 1)}
        testId="task-retry"
      />,
    );
  }
  if (!task) {
    return renderDetail(
      <div className="content-loading">
        <Spinner />
      </div>,
    );
  }

  const item = task;
  const parentId = item.parent_id;
  const current = edit ?? stored ?? emptyTaskEditDraft(item, actorId);
  const isTrashed = item.trashed_at !== null;
  const evidence = evidenceScope({
    canWrite,
    canVerify,
    liveProject: writing,
    trashed: isTrashed,
  });
  const claim = item.active_claim;
  const ownClaim = claim !== null && claim.principal_id === actorId;
  const reviewMode = reviewSubmitMode(item, actorId);
  const reviewBound = review.status?.eligibility.binding === 'review';
  const foreignClaim = claim !== null && claim.principal_id !== actorId;
  const foreignAssignee =
    item.assignee_id !== null && item.assignee_id !== actorId;
  const execution = projectDrafts.execution[taskId] ?? {
    result: '',
    recoveryReason: '',
    recoveryAction: 'start' as const,
  };
  const executionIntent = projectDrafts.executionIntents[taskId] ?? null;
  const archived = status === 'archived';
  const paused = status === 'paused';
  const blockers = blockingReasons(item);
  const grouping = item.child_count > 0;
  const terminal = item.lifecycle === 'done' || item.lifecycle === 'cancelled';
  const mayTakeOver = !paused && blockers.length === 0;
  const recoveryAction = mayTakeOver ? execution.recoveryAction : 'release';
  const executionDisabled = busy || executionBusy || executionIntent !== null;
  const { canUnclaimedDone, canClaimDone } = taskExecutionAvailability(
    item,
    actorId,
    actorKind,
    status,
  );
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
  const keptResult =
    execution.result !== '' &&
    execution.result !== item.completion?.result &&
    !canClaimDone &&
    !canUnclaimedDone &&
    !(recoveryVisible && recoveryAction === 'complete');
  const keptReason = !recoveryVisible && execution.recoveryReason !== '';

  function discardNote(
    field: 'result' | 'recoveryReason',
    button: HTMLButtonElement,
  ) {
    button
      .closest('section.task-detail')
      ?.querySelector<HTMLButtonElement>('.back-link')
      ?.focus();
    draftStore.updateExecution(projectId, taskId, { [field]: '' });
  }

  function update(patch: Partial<TaskEditDraft>) {
    const next = { ...current, ...patch, base: current.base ?? item };
    setEdit(next);
    draftStore.setEdit(projectId, taskId, next);
  }

  async function refreshRelations() {
    relationRequest.current?.abort();
    const request = new AbortController();
    relationRequest.current = request;
    try {
      const fresh = await api.request(
        `/tasks/${encodeURIComponent(item.id)}`,
        taskSchema,
        { signal: request.signal },
      );
      if (request.signal.aborted) return;
      if (fresh.project_id !== projectId)
        throw new ApiFailure('not_found', 404);
      setTask((previous) =>
        previous && previous.version > fresh.version ? previous : fresh,
      );
      onSaved();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        [401, 403, 404].includes(failure.status)
      )
        setTask(null);
      setError(errorCode(failure));
    }
  }

  async function mutationFailure(failure: unknown, signal: AbortSignal) {
    if (
      failure instanceof ApiFailure &&
      failure.code === 'conflict_stale_version'
    ) {
      setConflict(true);
      setLatest(null);
      try {
        const fresh = await api.request(
          `/tasks/${encodeURIComponent(item.id)}`,
          taskSchema,
          { signal },
        );
        if (!signal.aborted) setLatest(fresh);
      } catch (refreshFailure) {
        if (!aborted(refreshFailure) && !signal.aborted)
          setError(errorCode(refreshFailure));
      }
    } else setError(errorCode(failure));
  }

  async function saveLabels() {
    if (labelsBusy) return;
    const request = new AbortController();
    controller.current = request;
    setLabelsBusy(true);
    setLabelsError(null);
    setLabelsNotice(null);
    try {
      const updated = await api.request(
        `/tasks/${encodeURIComponent(item.id)}/labels`,
        taskSchema,
        {
          method: 'PUT',
          body: { label_ids: selectedLabelIds },
          version: item.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      setTask(updated);
      setSelectedLabelIds(updated.labels.map((label) => label.id));
      const remaining = draftStore.get(projectId).edit[item.id];
      if (remaining) {
        const next = { ...remaining, base: updated };
        draftStore.setEdit(projectId, item.id, next);
        setEdit(next);
      }
      initialized.current = `${updated.id}:${updated.version}`;
      setLabelsNotice('labelsSaved');
      onSaved();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        failure.code === 'conflict_stale_version'
      ) {
        await mutationFailure(failure, request.signal);
      } else setLabelsError(errorCode(failure));
    } finally {
      if (!request.signal.aborted) setLabelsBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (
      busy ||
      executionBusy ||
      isTrashed ||
      conflict ||
      (current.base && current.base.version !== item.version)
    )
      return;
    let patch;
    try {
      patch = taskPatch(editTaskPayload(current, item, actorId));
    } catch {
      setValidation('titleRequired');
      return;
    }
    if (Object.keys(patch).length === 0) {
      setValidation(null);
      setNotice(null);
      return;
    }
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setValidation(null);
    setConflict(false);
    setNotice(null);
    try {
      const updated = await api.request(
        `/tasks/${encodeURIComponent(item.id)}`,
        taskSchema,
        {
          method: 'PATCH',
          body: patch,
          version: item.version,
          csrf: true,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmEdit(projectId, item.id, patch, item, actorId);
      setTask(updated);
      // Keep any text typed while the save was in flight; otherwise seed the
      // local draft from the new server version.
      const remaining = draftStore.get(projectId).edit[item.id];
      const next = remaining
        ? { ...remaining, base: updated }
        : emptyTaskEditDraft(updated, actorId);
      if (remaining) draftStore.setEdit(projectId, item.id, next);
      setEdit(next);
      initialized.current = `${updated.id}:${updated.version}`;
      setNotice('taskUpdated');
      onSaved();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function trash() {
    if (busy || executionBusy) return;
    const intent = taskActionIntent(
      projectDrafts.trashIntents[item.id] ?? null,
      item,
    );
    draftStore.setTrashIntent(projectId, item.id, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.request(`/tasks/${encodeURIComponent(item.id)}`, taskSchema, {
        method: 'DELETE',
        body: {},
        version: intent.payload.expected_version,
        csrf: true,
        idempotencyKey: intent.key,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      draftStore.confirmTrash(projectId, item.id, intent);
      onTrashed();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      )
        draftStore.confirmTrash(projectId, item.id, intent);
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function restore() {
    if (busy || executionBusy) return;
    const intent = taskActionIntent(
      projectDrafts.restoreIntents[item.id] ?? null,
      item,
    );
    draftStore.setRestoreIntent(projectId, item.id, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const restored = await api.request(
        `/tasks/${encodeURIComponent(item.id)}/restore`,
        taskSchema,
        {
          method: 'POST',
          body: {},
          version: intent.payload.expected_version,
          csrf: true,
          idempotencyKey: intent.key,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmRestore(projectId, item.id, intent);
      draftStore.clearEdit(projectId, item.id);
      setTask(restored);
      setEdit(emptyTaskEditDraft(restored, actorId));
      initialized.current = `${restored.id}:${restored.version}`;
      setNotice('taskRestored');
      onRestored();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      )
        draftStore.confirmRestore(projectId, item.id, intent);
      await mutationFailure(failure, request.signal);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function runExecution(
    kind: TaskExecutionKind,
    body: TaskExecutionBody,
    intent: TaskExecutionIntent,
  ) {
    const request = new AbortController();
    controller.current = request;
    setExecutionBusy(true);
    setExecutionError(null);
    setNotice(null);
    try {
      await api.request(
        `/tasks/${encodeURIComponent(item.id)}/${kind}`,
        taskSchema,
        {
          method: 'POST',
          body,
          version: intent.payload.expected_version,
          csrf: true,
          idempotencyKey: intent.key,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      draftStore.confirmExecution(projectId, item.id, intent, body);
      setNotice(
        kind === 'claim'
          ? 'taskClaimed'
          : kind === 'release'
            ? 'taskReleased'
            : kind === 'recover'
              ? 'taskRecovered'
              : 'taskCompleted',
      );
      onSaved();
      // A historical idempotency replay can return a stale task; resync the
      // current detail so the UI does not revive an invalidated run.
      setReload((value) => value + 1);
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      setExecutionError(errorCode(failure));
      if (
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500
      ) {
        // Definitive: retire the intent; the user must form a new one after
        // seeing the reloaded current state.
        draftStore.retireExecutionIntent(projectId, item.id, intent);
        setReload((value) => value + 1);
      }
      // Uncertain (network/5xx): keep the original intent for an exact retry.
    } finally {
      if (!request.signal.aborted) setExecutionBusy(false);
    }
  }

  async function sendExecution(
    kind: TaskExecutionKind,
    body: TaskExecutionBody,
  ) {
    if (
      executionBusy ||
      busy ||
      draftStore.get(projectId).executionIntents[item.id]
    )
      return;
    const checked = {
      claim: taskClaimSchema,
      release: taskReleaseSchema,
      complete: taskCompleteSchema,
      recover: taskRecoverSchema,
    }[kind].safeParse(body);
    if (!checked.success) {
      setExecutionError('validation_failed');
      return;
    }
    body = checked.data;
    const intent = taskExecutionIntent(null, item, kind, body);
    draftStore.setExecutionIntent(projectId, item.id, intent);
    await runExecution(kind, body, intent);
  }

  async function retryExecution() {
    if (executionBusy || !executionIntent) return;
    // Resend the stored payload exactly: same key, version and generation.
    await runExecution(
      executionIntent.payload.kind,
      executionIntent.payload.body,
      executionIntent,
    );
  }

  function submitClaim() {
    void sendExecution('claim', {});
  }

  function submitRelease() {
    if (!claim) return;
    void sendExecution('release', { generation: claim.generation });
  }

  function submitComplete() {
    if (ownClaim && claim) {
      void sendExecution('complete', {
        mode: 'claimed',
        generation: claim.generation,
        result: execution.result,
      });
      return;
    }
    void sendExecution('complete', {
      mode: grouping ? 'grouping' : 'quick',
      result: execution.result,
    });
  }

  function submitRecovery() {
    if (execution.recoveryReason.trim() === '') {
      setRecoveryValidation('recoveryReasonRequired');
      return;
    }
    setRecoveryValidation(null);
    if (paused && recoveryAction !== 'release') {
      setRecoveryValidation('pausedExecution');
      return;
    }
    if (recoveryAction === 'release') {
      if (!claim) {
        setRecoveryValidation('releaseUnavailable');
        return;
      }
      void sendExecution('recover', {
        action: 'release',
        generation: claim.generation,
        reason: execution.recoveryReason,
      });
      return;
    }
    if (recoveryAction === 'start') {
      void sendExecution('recover', {
        action: 'start',
        generation: claim?.generation ?? null,
        reason: execution.recoveryReason,
      });
      return;
    }
    void sendExecution('recover', {
      action: 'complete',
      generation: claim?.generation ?? null,
      reason: execution.recoveryReason,
      result: execution.result,
    });
  }

  return renderDetail(
    <>
      <div className="task-detail-heading">
        <div>
          <p className="task-number task-number-large">
            {t('taskNumber', {
              number: taskNumber(draft.locale, item.number),
            })}
          </p>
          <h2 className="task-detail-title">{item.title}</h2>
          <TaskLabelChips labels={item.labels} />
        </div>
        <span className={`status-pill status-${item.lifecycle}`}>
          {t(lifecycleKey[item.lifecycle])}
        </span>
      </div>
      {notice && (
        <Notice tone="success" testId="task-detail-notice">
          {t(notice)}
        </Notice>
      )}
      {error && <ErrorNotice code={error} testId="task-detail-error" />}
      {isTrashed && (
        <Notice tone="info" testId="task-trashed-notice">
          {t('taskTrashed')}
        </Notice>
      )}
      {conflict && (
        <Notice tone="error" testId="task-conflict">
          <p>
            <strong>{t('conflictTitle')}</strong>
          </p>
          <p>{t('conflictDescription')}</p>
          <div className="notice-actions">
            <button
              type="button"
              className="text-button"
              data-testid="task-conflict-latest"
              disabled={!latest}
              onClick={() => {
                if (!latest) return;
                const next = emptyTaskEditDraft(latest, actorId);
                draftStore.setEdit(projectId, taskId, next);
                setTask(latest);
                setEdit(next);
                initialized.current = `${latest.id}:${latest.version}`;
                setLatest(null);
                setConflict(false);
                setNotice(null);
              }}
            >
              {t('useLatest')}
            </button>
            <button
              type="button"
              className="text-button"
              data-testid="task-conflict-keep"
              disabled={!latest}
              onClick={() => {
                if (!latest) return;
                // Rebase only the caller's changed fields; preserve unrelated concurrent edits.
                const changed = editTaskPayload(
                  current,
                  current.base ?? item,
                  actorId,
                );
                const next = emptyTaskEditDraft(
                  Object.assign({}, latest, changed),
                  actorId,
                );
                if (
                  current.assigneeMode === 'participant' &&
                  changed.assignee_id
                ) {
                  next.assigneeMode = current.assigneeMode;
                  next.assigneeId = changed.assignee_id;
                  if (current.assigneeLabel !== undefined) {
                    next.assigneeLabel = current.assigneeLabel;
                  }
                }
                next.base = latest;
                draftStore.setEdit(projectId, taskId, next);
                setTask(latest);
                setEdit(next);
                initialized.current = `${latest.id}:${latest.version}`;
                setLatest(null);
                setConflict(false);
                setNotice(null);
              }}
            >
              {t('keepEditing')}
            </button>
          </div>
        </Notice>
      )}
      <dl className="task-facts">
        <div>
          <dt>{t('assignee')}</dt>
          <dd data-testid="task-detail-assignee">
            {item.assignee?.display_name ?? t('unassigned')}
          </dd>
        </div>
        <div>
          <dt>{t('priority')}</dt>
          <dd>{t(priorityKey[item.priority])}</dd>
        </div>
        <div>
          <dt>{t('position')}</dt>
          <dd>{taskNumber(draft.locale, item.position)}</dd>
        </div>
        <div>
          <dt>{t('dueDate')}</dt>
          <dd data-testid="task-detail-due">
            {item.due_date
              ? formatDateOnly(item.due_date, draft.locale)
              : t('unassigned')}
          </dd>
        </div>
        {item.trashed_at && (
          <div>
            <dt>{t('trashed')}</dt>
            <dd>
              <time dateTime={item.trashed_at}>
                {formatTaskInstant(item.trashed_at, draft)}
              </time>
            </dd>
          </div>
        )}
      </dl>
      {writing && !isTrashed && projectLabels.length > 0 && (
        <TaskLabelPicker
          labels={projectLabels}
          selectedIds={selectedLabelIds}
          disabled={!writing || isTrashed || conflict || busy || executionBusy}
          busy={labelsBusy}
          notice={labelsNotice}
          error={labelsError}
          onToggle={(id) => {
            setLabelsNotice(null);
            setSelectedLabelIds((prev) =>
              prev.includes(id)
                ? prev.filter((itemId) => itemId !== id)
                : [...prev, id],
            );
          }}
          onSave={() => void saveLabels()}
        />
      )}
      {item.completion && (
        <div className="completion-result">
          <p className="field-help">{t('completionResult')}</p>
          <p className="user-content" data-testid="task-completion-result">
            {item.completion.result}
          </p>
        </div>
      )}
      {blockers.map(([code, testId]) => (
        <Notice key={code} tone="info" testId={testId}>
          {t(code, { ns: 'errors' })}
          {code === 'blocked_manual' && item.manual_blocker && (
            <p className="user-content">{item.manual_blocker.reason}</p>
          )}
        </Notice>
      ))}
      <TaskReadinessSummary
        readiness={item.readiness}
        pendingReview={review.status?.status === 'pending'}
      />
      {/* The review record stays readable for archived projects and read-only
          roles; only the forms inside it are gated by the server eligibility. */}
      {!isTrashed && (
        <>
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
              void review.submit(reviewMode, result).then((ok) => {
                if (ok) {
                  onSaved();
                  setReload((value) => value + 1);
                }
              });
            }}
            onAccept={(reason) => {
              void review.accept(reason).then((ok) => {
                if (ok) {
                  onSaved();
                  setReload((value) => value + 1);
                }
              });
            }}
            onChanges={(reason) => {
              void review.changes(reason).then((ok) => {
                if (ok) {
                  onSaved();
                  setReload((value) => value + 1);
                }
              });
            }}
          />
          {writing && (
            <TaskExecutionPanel
              task={item}
              actorId={actorId}
              actorKind={actorKind}
              projectStatus={status}
              draft={draft}
              execution={execution}
              executionIntent={executionIntent}
              executionError={executionError}
              executionBusy={executionBusy}
              recoveryValidation={recoveryValidation}
              busy={busy}
              reviewBound={reviewBound}
              onUpdateExecution={(patch) =>
                draftStore.updateExecution(projectId, taskId, patch)
              }
              onClearRecoveryValidation={() => setRecoveryValidation(null)}
              onRetryExecution={() => void retryExecution()}
              onClaim={submitClaim}
              onRelease={submitRelease}
              onComplete={submitComplete}
              onRecover={submitRecovery}
            />
          )}
        </>
      )}
      {(keptResult || keptReason) && (
        <section
          className="task-local-drafts"
          aria-label={t('retainedDraftTitle')}
        >
          <h3>{t('retainedDraftTitle')}</h3>
          <p className="field-help" id="task-retained-notes-help">
            {t('retainedDraftHint')}
          </p>
          {keptResult && (
            <div className="form-field">
              <label htmlFor="task-result-draft">{t('resultDraftLabel')}</label>
              <textarea
                id="task-result-draft"
                data-testid="task-result-draft"
                value={execution.result}
                readOnly
                rows={3}
                aria-describedby="task-retained-notes-help"
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={executionDisabled}
                onClick={(event) => discardNote('result', event.currentTarget)}
              >
                {t('discardDraft')}
              </button>
            </div>
          )}
          {keptReason && (
            <div className="form-field">
              <label htmlFor="task-recovery-reason-draft">
                {t('reasonDraftLabel')}
              </label>
              <textarea
                id="task-recovery-reason-draft"
                data-testid="task-recovery-reason-draft"
                value={execution.recoveryReason}
                readOnly
                rows={3}
                aria-describedby="task-retained-notes-help"
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={executionDisabled}
                onClick={(event) =>
                  discardNote('recoveryReason', event.currentTarget)
                }
              >
                {t('discardDraft')}
              </button>
            </div>
          )}
        </section>
      )}
      {writing && !isTrashed && (
        <form
          className="task-form"
          onSubmit={(event) => void save(event)}
          noValidate
          data-testid="task-edit-form"
        >
          <h3>{t('editTask')}</h3>
          {validation && (
            <Notice
              tone="error"
              testId="task-edit-validation"
              id="task-edit-validation"
            >
              {t(validation)}
            </Notice>
          )}
          <div className="form-field">
            <label htmlFor="task-edit-title">{t('taskTitle')}</label>
            <input
              id="task-edit-title"
              data-testid="task-edit-title"
              value={current.title}
              maxLength={200}
              required
              aria-invalid={validation !== null}
              onChange={(event) => update({ title: event.target.value })}
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-description">
              {t('taskDescription')}
            </label>
            <textarea
              id="task-edit-description"
              data-testid="task-edit-description"
              value={current.description}
              maxLength={20_000}
              rows={4}
              onChange={(event) => update({ description: event.target.value })}
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-acceptance">
              {t('acceptanceCriteria')}
            </label>
            <textarea
              id="task-edit-acceptance"
              data-testid="task-edit-acceptance"
              value={current.acceptanceCriteria}
              maxLength={20_000}
              rows={3}
              onChange={(event) =>
                update({ acceptanceCriteria: event.target.value })
              }
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-priority">{t('priority')}</label>
            <div className="select-wrap">
              <select
                id="task-edit-priority"
                data-testid="task-edit-priority"
                value={current.priority}
                onChange={(event) =>
                  update({
                    priority: event.target.value as Task['priority'],
                  })
                }
              >
                {Object.entries(priorityKey).map(([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-field">
            <label htmlFor="task-edit-due">{t('dueDate')}</label>
            <input
              id="task-edit-due"
              data-testid="task-edit-due"
              type="date"
              value={current.dueDate}
              onChange={(event) => update({ dueDate: event.target.value })}
            />
          </div>
          <TaskAssignee
            api={api}
            task={item}
            actorId={actorId}
            value={
              claim !== null || terminal
                ? emptyTaskEditDraft(item, actorId)
                : current
            }
            disabled={claim !== null || terminal}
            onChange={update}
          />
          <div className="form-field checkbox-field">
            <label htmlFor="task-edit-pull">
              <input
                id="task-edit-pull"
                data-testid="task-edit-pull"
                type="checkbox"
                checked={
                  claim !== null || terminal
                    ? item.pull_enabled
                    : current.pullEnabled
                }
                disabled={claim !== null || terminal}
                onChange={(event) =>
                  update({ pullEnabled: event.target.checked })
                }
              />
              {t('pullEnabled')}
            </label>
          </div>
          {item.active_claim !== null && (
            <p className="field-help">{t('claimLocked')}</p>
          )}
          <div className="form-actions">
            <button
              type="submit"
              className="button button-primary"
              data-testid="task-save"
              disabled={busy || executionBusy || conflict}
            >
              {busy ? (
                <LoaderCircle size={18} className="spin" aria-hidden="true" />
              ) : null}
              {t(busy ? 'saving' : 'saveChanges')}
            </button>
          </div>
        </form>
      )}
      {writing &&
        (isTrashed || (claim === null && item.lifecycle !== 'in_progress')) && (
          <div className="task-detail-actions">
            {isTrashed ? (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-restore"
                onClick={() => void restore()}
                disabled={busy || executionBusy}
              >
                <RotateCcw size={18} aria-hidden="true" />
                {t('restore')}
              </button>
            ) : (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-trash"
                onClick={() => void trash()}
                disabled={busy || executionBusy}
              >
                <Trash2 size={18} aria-hidden="true" />
                {t('trash')}
              </button>
            )}
          </div>
        )}
      {(!writing || isTrashed) && (
        <div className="task-readonly">
          {item.description !== '' && (
            <div>
              <p className="field-help">{t('taskDescription')}</p>
              <p className="user-content">{item.description}</p>
            </div>
          )}
          {item.acceptance_criteria !== '' && (
            <div>
              <p className="field-help">{t('acceptanceCriteria')}</p>
              <p className="user-content">{item.acceptance_criteria}</p>
            </div>
          )}
        </div>
      )}
      {(parentId ||
        grouping ||
        (writing && !isTrashed && !terminal && !claim)) && (
        <section
          className="task-related"
          aria-labelledby="task-hierarchy-title"
        >
          <h3 id="task-hierarchy-title">{t('taskPlanning:hierarchy')}</h3>
          {parentId && (
            <button
              type="button"
              className="button button-secondary"
              data-testid="task-open-parent"
              onClick={() => onTaskOpen(parentId)}
            >
              {t('taskPlanning:openParent')}
            </button>
          )}
          {grouping && (
            <TaskChildren
              key={item.version}
              parent={item}
              api={api}
              locale={draft.locale}
              expanded={projectDrafts.taskView.expanded}
              onOpen={onTaskOpen}
              onExpand={(id, open) =>
                draftStore.setTaskExpanded(projectId, id, open)
              }
              timezone={draft.timezone}
            />
          )}
          {writing && !isTrashed && !terminal && !claim && (
            <SubtaskForm
              api={api}
              parent={item}
              draftStore={draftStore}
              onChanged={() => void refreshRelations()}
            />
          )}
        </section>
      )}
      {decisions !== undefined && (
        <section
          className="task-related"
          aria-labelledby="task-decisions-title"
        >
          <h3 id="task-decisions-title">{t('tasks:decisionLinkLabel')}</h3>
          {decisions}
        </section>
      )}
      <TaskTemplateCapture
        api={api}
        projectId={projectId}
        taskId={taskId}
        title={item.title}
        canCapture={
          actorKind === 'human' &&
          writing &&
          status !== 'archived' &&
          !isTrashed
        }
      />
      <TaskPlanning
        api={api}
        task={item}
        draft={draft}
        draftStore={draftStore}
        canWrite={writing && !isTrashed && !terminal}
        canEditEstimate={canWrite && writing && !isTrashed}
        busy={executionDisabled || conflict}
        onTaskOpen={onTaskOpen}
        onChanged={() => void refreshRelations()}
      />
      {/* Membership is optional and local. Only an effective human project
          writer on a live, untrashed task may change it; reads stay available
          to every role and the server remains the authority. */}
      <TaskMilestoneSection
        api={api}
        task={item}
        canWrite={canWrite && actorKind === 'human' && writing && !isTrashed}
        onChanged={() => void refreshRelations()}
      />
      <TaskLinks
        api={api}
        task={item}
        canWrite={writing && !isTrashed}
        onTaskChanged={() => void refreshRelations()}
      />
      <TaskArtifactReferences
        api={api}
        task={item}
        canWrite={writing && !isTrashed}
        onTaskChanged={() => void refreshRelations()}
      />
      <TaskEvidence
        api={api}
        task={item}
        locale={draft.locale}
        timezone={draft.timezone}
        actorId={actorId}
        canWrite={evidence.canWrite}
        canVerify={evidence.canVerify}
        onTaskChanged={() => void refreshRelations()}
      />
      <Comments
        api={api}
        projectId={projectId}
        target={{ kind: 'task', id: taskId }}
        canWrite={writing && !isTrashed}
        draft={draft}
      />
      <QuestionSection
        api={api}
        projectId={projectId}
        projectStatus={status}
        task={item}
        actorId={actorId}
        draftStore={draftStore}
        onTaskChanged={() => {
          setReload((value) => value + 1);
        }}
      />
    </>,
  );
}
