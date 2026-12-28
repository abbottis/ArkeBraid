import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ESTIMATE_MINUTES_MAX,
  estimateMinutesSchema,
  taskPlanningSchema,
  type Task,
  type TaskPlanning,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import {
  emptyEstimate,
  newIdempotencyKey,
  samePayload,
  useProjectDrafts,
  type DraftStore,
  type EstimateDraft,
} from './drafts.js';

/**
 * WP15: the task-detail estimate control.
 *
 * The estimate is an opt-in planning projection, never a task field, so the
 * panel reads `GET /tasks/:id/planning` only while its own disclosure is open
 * and writes through `PATCH /tasks/:id/planning` with the ordinary session
 * CSRF header, the strong task `If-Match` version and a scoped idempotency key.
 * The value is authored effort in whole minutes: `null` is unknown and `0` is a
 * real zero, and the control never infers elapsed time, scheduling or
 * readiness.
 */

const MAX_DIGITS = String(ESTIMATE_MINUTES_MAX).length;

/** Parse the editor text against the existing estimate scheme. */
export function parseEstimateInput(
  input: string,
): { ok: true; value: number } | { ok: false } {
  const text = input.trim();
  if (!/^[0-9]+$/.test(text) || text.length > MAX_DIGITS) return { ok: false };
  const parsed = estimateMinutesSchema.safeParse(Number(text));
  if (!parsed.success || parsed.data === null) return { ok: false };
  return { ok: true, value: parsed.data };
}

export function formatEstimateMinutes(locale: string, minutes: number): string {
  return new Intl.NumberFormat(locale).format(minutes);
}

/**
 * Choose the command envelope for a write. A retained uncertain intent is
 * replayed with its own exact key and version, so a lost response or a pending
 * clear is retried as the very same command instead of a new one. The caller's
 * current version is only used for a genuinely new value.
 */
export function estimateIntent(
  body: { estimate_minutes: number | null },
  pending: EstimateDraft['pending'],
  freshKey: () => string,
  version: number,
): { key: string; version: number; body: { estimate_minutes: number | null } } {
  if (pending !== null && samePayload(pending.body, body)) return pending;
  return { key: freshKey(), version, body };
}

/**
 * Only a server answer settles a write. The API client reports a transport
 * failure as `ApiFailure('network_error', 0)`, and a request that never
 * completed may still have been committed, so status 0 keeps the intent (and
 * its replay key) instead of clearing it. A real 4xx settles the write; 429
 * and 5xx stay uncertain so the same command can be retried.
 */
export function settledWriteFailure(failure: unknown): boolean {
  return (
    failure instanceof ApiFailure &&
    failure.status >= 400 &&
    failure.status < 500 &&
    failure.status !== 429
  );
}

/**
 * One place decides which controls are usable, so an uncertain write freezes
 * editing and clearing while leaving exactly one retry available once no
 * request is in flight. `pending` is a retained intent; `inFlight` is a live
 * request; `loading` is a projection read.
 */
export function estimateControls({
  canWrite,
  busy,
  loading,
  inFlight,
  pending,
  dirty,
  hasValue,
}: {
  canWrite: boolean;
  busy: boolean;
  loading: boolean;
  inFlight: boolean;
  pending: boolean;
  dirty: boolean;
  hasValue: boolean;
}) {
  const frozen = !canWrite || busy || loading || inFlight || pending;
  return {
    frozen,
    inputDisabled: frozen,
    saveDisabled: frozen || !dirty,
    clearDisabled: frozen || !hasValue,
    retryVisible: pending,
    retryDisabled: !canWrite || busy || loading || inFlight,
  };
}

export interface TaskEstimatePanelProps {
  locale: string;
  canWrite: boolean;
  busy: boolean;
  loaded: boolean;
  loading: boolean;
  inFlight: boolean;
  pending: boolean;
  error: string | null;
  value: number | null;
  input: string;
  onInput: (value: string) => void;
  onSave: () => void;
  onClear: () => void;
  onRetry: () => void;
  onReload: () => void;
}

/** Presentational body: the current value, the editor and honest states. */
export function TaskEstimatePanel({
  locale,
  canWrite,
  busy,
  loaded,
  loading,
  inFlight,
  pending,
  error,
  value,
  input,
  onInput,
  onSave,
  onClear,
  onRetry,
  onReload,
}: TaskEstimatePanelProps) {
  const { t } = useTranslation(['taskPlanning', 'common']);
  const id = useId();
  const hint = useId();
  const parsed = parseEstimateInput(input);
  const controls = estimateControls({
    canWrite,
    busy,
    loading,
    inFlight,
    pending,
    dirty: parsed.ok && parsed.value !== value,
    hasValue: value !== null,
  });
  const valueLabel =
    value === null
      ? t('estimateUnknown')
      : t('estimateMinutesValue', {
          minutes: formatEstimateMinutes(locale, value),
        });
  return (
    <div className="task-estimate" data-testid="task-estimate">
      {!loaded ? (
        loading || !error ? (
          <Spinner />
        ) : (
          <ErrorNotice
            code={error}
            onRetry={onReload}
            testId="task-estimate-error"
          />
        )
      ) : (
        <>
          {error && (
            <ErrorNotice
              code={error}
              onRetry={onReload}
              testId="task-estimate-error"
            />
          )}
          <p className="task-row-meta" data-testid="task-estimate-value">
            <strong>{t('estimateValue')}</strong> {valueLabel}
          </p>
          <form
            className="task-form"
            noValidate
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              onSave();
            }}
          >
            <div className="form-field">
              <label htmlFor={id}>{t('estimateMinutesLabel')}</label>
              <input
                id={id}
                className="task-estimate-input"
                data-testid="task-estimate-input"
                type="number"
                inputMode="numeric"
                min={0}
                max={ESTIMATE_MINUTES_MAX}
                step={1}
                value={input}
                disabled={controls.inputDisabled}
                aria-describedby={hint}
                onChange={(event) => onInput(event.target.value)}
              />
              <p id={hint} className="task-row-meta">
                {t('estimateMinutesHint', {
                  max: formatEstimateMinutes(locale, ESTIMATE_MINUTES_MAX),
                })}
              </p>
            </div>
            <div className="form-actions">
              <button
                type="submit"
                className="button button-secondary"
                data-testid="task-estimate-save"
                disabled={controls.saveDisabled}
              >
                {t(canWrite ? 'estimateSave' : 'estimateReadOnly')}
              </button>
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-estimate-clear"
                disabled={controls.clearDisabled}
                onClick={onClear}
              >
                {t('estimateClear')}
              </button>
              {controls.retryVisible && (
                <button
                  type="button"
                  className="button button-secondary"
                  data-testid="task-estimate-retry"
                  disabled={controls.retryDisabled}
                  onClick={onRetry}
                >
                  {t('common:retry')}
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </div>
  );
}

export interface TaskEstimateProps {
  api: ApiClient;
  task: Task;
  locale: string;
  draftStore: DraftStore;
  canWrite: boolean;
  busy: boolean;
  onChanged: () => void;
}

export function TaskEstimate({
  api,
  task,
  locale,
  draftStore,
  canWrite,
  busy,
  onChanged,
}: TaskEstimateProps) {
  const { t } = useTranslation('taskPlanning');
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<TaskPlanning | null>(null);
  const [loading, setLoading] = useState(false);
  const [inFlight, setInFlight] = useState(false);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reader = useRef<AbortController | null>(null);
  const writer = useRef<AbortController | null>(null);
  const projectId = task.project_id;
  const taskId = task.id;
  const draft =
    useProjectDrafts(draftStore)[projectId]?.estimates[taskId] ?? emptyEstimate;

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    reader.current?.abort();
    reader.current = request;
    setLoading(true);
    setLoadError(null);
    void api
      .request(
        `/tasks/${encodeURIComponent(taskId)}/planning`,
        taskPlanningSchema,
        { signal: request.signal },
      )
      .then((result) => {
        if (request.signal.aborted) return;
        // Never apply a projection that belongs to another project or task:
        // drop whatever was shown instead of leaving a stale estimate behind.
        if (result.task_id !== taskId || result.project_id !== projectId) {
          setLoaded(null);
          setLoadError('not_found');
          return;
        }
        setLoaded(result);
        const current =
          draftStore.get(projectId).estimates[taskId] ?? emptyEstimate;
        if (current.pending === null)
          draftStore.updateEstimate(projectId, taskId, {
            input:
              result.estimate_minutes === null
                ? ''
                : String(result.estimate_minutes),
            error: null,
          });
      })
      .catch((failure: unknown) => {
        if (aborted(failure) || request.signal.aborted) return;
        // A denied or failed recheck must not keep an earlier projection on
        // screen, so nothing stale survives an access change.
        setLoaded(null);
        setLoadError(errorCode(failure));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [open, reload, api, taskId, projectId, draftStore]);

  useEffect(
    () => () => {
      reader.current?.abort();
      writer.current?.abort();
    },
    [],
  );

  // Closing the disclosure drops the projection: a reopen always rechecks
  // through the ordinary scoped read before presenting anything, and a closed
  // panel never holds an estimate that access may since have withdrawn.
  useEffect(() => {
    if (!open) setLoaded(null);
  }, [open]);

  function update(patch: { input?: string; error?: string | null }) {
    draftStore.updateEstimate(projectId, taskId, patch);
  }

  /** The retained uncertain intent, read from the store so it is never stale. */
  function currentPending(): EstimateDraft['pending'] {
    return draftStore.get(projectId).estimates[taskId]?.pending ?? null;
  }

  async function submit(
    body: { estimate_minutes: number | null },
    replay?: EstimateDraft['pending'],
  ) {
    if (!canWrite || busy || writer.current) return;
    // A retained intent is replayed with its own exact key and version, even
    // when a refresh has since reported the same value: the earlier request may
    // have been committed without a response, so the command must not be
    // re-issued as a new one. A different value is a new command and gets a new
    // key.
    const retained = replay === undefined ? currentPending() : replay;
    const replayed = retained !== null && samePayload(retained.body, body);
    const intent = estimateIntent(
      body,
      retained,
      newIdempotencyKey,
      loaded?.task_version ?? task.version,
    );
    const request = new AbortController();
    writer.current = request;
    setInFlight(true);
    draftStore.updateEstimate(projectId, taskId, {
      pending: intent,
      error: null,
    });
    try {
      const result = await api.request(
        `/tasks/${encodeURIComponent(taskId)}/planning`,
        taskPlanningSchema,
        {
          method: 'PATCH',
          body: intent.body,
          idempotencyKey: intent.key,
          version: intent.version,
          csrf: true,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      if (result.task_id !== taskId || result.project_id !== projectId) return;
      if (replayed) {
        // The replay keeps its genuine idempotency outcome, but its recorded
        // response may predate a newer estimate update. Recheck through the
        // ordinary scoped read before presenting it as current.
        draftStore.updateEstimate(projectId, taskId, {
          pending: null,
          error: null,
        });
        setLoaded(null);
        setReload((value) => value + 1);
        onChanged();
        return;
      }
      setLoaded(result);
      draftStore.updateEstimate(projectId, taskId, {
        input:
          result.estimate_minutes === null
            ? ''
            : String(result.estimate_minutes),
        pending: null,
        error: null,
      });
      onChanged();
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      const definitive = settledWriteFailure(failure);
      draftStore.updateEstimate(projectId, taskId, {
        error: errorCode(failure),
        ...(definitive ? { pending: null } : {}),
      });
      if (
        definitive &&
        failure instanceof ApiFailure &&
        (failure.code === 'conflict_stale_version' ||
          failure.status === 401 ||
          failure.status === 403 ||
          failure.status === 404)
      ) {
        // The intent is settled: drop the stale or no-longer-authorized
        // projection so nothing stale keeps rendering, then recheck the scoped
        // value. A failed recheck shows the error instead of the old value.
        setLoaded(null);
        setReload((value) => value + 1);
        onChanged();
      }
    } finally {
      writer.current = null;
      setInFlight(false);
    }
  }

  function save() {
    const parsed = parseEstimateInput(draft.input);
    if (!parsed.ok || parsed.value === (loaded?.estimate_minutes ?? null))
      return;
    void submit({ estimate_minutes: parsed.value });
  }

  function retry() {
    const pending = currentPending();
    if (pending === null) return;
    void submit(pending.body, pending);
  }

  const pending = draft.pending !== null;
  return (
    <details
      className="task-planning task-estimate-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary data-testid="task-estimate-open">{t('estimate')}</summary>
      {open && (
        <div className="task-planning-content">
          <TaskEstimatePanel
            locale={locale}
            canWrite={canWrite}
            busy={busy}
            loaded={loaded !== null}
            loading={loading}
            inFlight={inFlight}
            pending={pending}
            error={draft.error ?? loadError}
            value={loaded?.estimate_minutes ?? null}
            input={draft.input}
            onInput={(input) => update({ input, error: null })}
            onSave={save}
            onClear={() => void submit({ estimate_minutes: null })}
            onRetry={retry}
            onReload={() => setReload((value) => value + 1)}
          />
        </div>
      )}
    </details>
  );
}
