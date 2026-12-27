import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  milestoneListResponseSchema,
  milestoneMembershipSchema,
  milestoneRecordSchema,
  taskListResponseSchema,
  type MilestoneMembership,
  type MilestoneProgress,
  type MilestoneRecord,
  type MilestoneSummary,
  type Task,
} from '@arkebraid/contracts';
import { formatDateOnly, type Locale } from '@arkebraid/i18n';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import {
  intentFor,
  newIdempotencyKey,
  type SubmittedIntent,
} from './drafts.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';
import { lifecycleKey, taskNumber } from './TaskHierarchy.js';
import './milestones.css';

const readMilestones: ReadPage<MilestoneSummary> = async (
  api,
  path,
  signal,
) => {
  const result = await api.request(path, milestoneListResponseSchema, {
    signal,
  });
  return { items: result.milestones, nextCursor: result.next_cursor };
};

const readMilestoneTasks: ReadPage<Task> = async (api, path, signal) => {
  const result = await api.request(path, taskListResponseSchema, { signal });
  return { items: result.tasks, nextCursor: result.next_cursor };
};

/** A target is an authored day, never an instant: format it as a day only. */
function dateOnly(value: string, locale: Locale): string {
  try {
    return formatDateOnly(value, locale);
  } catch {
    return value;
  }
}

function validDate(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value);
}

function failure(error: string, testId: string, onRetry?: () => void) {
  return (
    <div data-testid={testId}>
      <ErrorNotice code={error} {...(onRetry ? { onRetry } : {})} />
    </div>
  );
}

export function MilestonesSection({
  api,
  projectId,
  projectStatus,
  canWrite,
  draft,
  initialMilestoneId,
  onOpenTask,
}: {
  api: ApiClient;
  projectId: string;
  projectStatus: 'active' | 'paused' | 'archived';
  canWrite: boolean;
  draft: { locale: Locale };
  /** A scoped deep link selects one milestone on first render. */
  initialMilestoneId?: string | undefined;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('milestones');
  const writable = canWrite && projectStatus !== 'archived';
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MilestoneRecord | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailVersion, setDetailVersion] = useState(0);
  const [stale, setStale] = useState(false);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const listPath = `/projects/${projectId}/milestones${
    includeArchived ? '?archived=true' : ''
  }`;
  const collection = useCollection(api, listPath, readMilestones, {
    limit: 10,
  });

  // A selected milestone must belong to the project currently displayed. A
  // scoped deep link selects it on arrival; leaving the deep link closes it.
  useEffect(() => {
    setSelectedId(initialMilestoneId ?? null);
    setDetail(null);
    setDetailError(null);
    setCreating(false);
    setNotice(null);
    setStale(false);
  }, [projectId, initialMilestoneId]);

  useEffect(() => {
    if (selectedId === null) return;
    const controller = new AbortController();
    // Never render the previous item's detail while the scoped read is in flight.
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    void api
      .request(
        `/projects/${projectId}/milestones/${encodeURIComponent(selectedId)}`,
        milestoneRecordSchema,
        { signal: controller.signal },
      )
      .then((record) => {
        if (controller.signal.aborted) return;
        if (record.id !== selectedId || record.project_id !== projectId)
          throw new ApiFailure('not_found', 404);
        setDetail(record);
      })
      .catch((caught: unknown) => {
        if (aborted(caught) || controller.signal.aborted) return;
        setDetail(null);
        setDetailError(errorCode(caught));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [api, projectId, selectedId, detailVersion]);

  /** Apply the accepted record, or re-read it through the same scoped read. */
  // Only the selected item's own record may render or supply an ETag.
  const selected =
    detail !== null &&
    detail.id === selectedId &&
    detail.project_id === projectId
      ? detail
      : null;

  function onChanged(record?: MilestoneRecord) {
    setStale(false);
    collection.refresh();
    // A late response for a previously selected group must never be adopted.
    if (record && record.id === selectedId && record.project_id === projectId)
      setDetail(record);
    else setDetailVersion((value) => value + 1);
  }

  return (
    <section
      className="task-section milestones"
      aria-labelledby="milestones-title"
    >
      <div className="section-heading milestones-heading">
        <h2 id="milestones-title">{t('title')}</h2>
        {writable && (
          <button
            type="button"
            className="button button-secondary"
            data-testid="milestone-new"
            onClick={() => {
              setNotice(null);
              setCreating((value) => !value);
            }}
          >
            {t('newMilestone')}
          </button>
        )}
      </div>
      <p className="task-subtitle">{t('subtitle')}</p>
      {!writable && (
        <Notice tone="info" testId="milestone-readonly">
          {t('readonly')}
        </Notice>
      )}
      {notice && (
        <Notice tone="success" testId="milestone-notice">
          {notice}
        </Notice>
      )}
      {stale && (
        <Notice tone="info" testId="milestone-stale">
          <strong>{t('staleTitle')}</strong> {t('staleHint')}{' '}
          <button
            type="button"
            className="button button-secondary"
            data-testid="milestone-stale-reload"
            onClick={() => onChanged()}
          >
            {t('reload')}
          </button>
        </Notice>
      )}
      {creating && (
        <MilestoneForm
          api={api}
          projectId={projectId}
          mode="create"
          onDone={(record) => {
            setCreating(false);
            setNotice(t('created'));
            collection.refresh();
            setSelectedId(record.id);
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      <div className="milestone-filter">
        <label className="milestone-filter-label">
          <input
            type="checkbox"
            data-testid="milestone-include-archived"
            checked={includeArchived}
            onChange={(event) => {
              setSelectedId(null);
              setDetail(null);
              setIncludeArchived(event.target.checked);
            }}
          />
          {t('includeArchived')}
        </label>
        <span className="task-subtitle">{t('includeArchivedHelp')}</span>
      </div>
      {collection.error &&
        failure(collection.error, 'milestone-list-error', collection.retry)}
      {collection.loading && <Spinner />}
      {!collection.loading &&
        !collection.error &&
        collection.items.length === 0 && (
          <p className="task-subtitle" data-testid="milestone-empty">
            {includeArchived ? t('emptyArchived') : t('empty')}
          </p>
        )}
      {collection.items.length > 0 && (
        <ul className="task-list" role="list" data-testid="milestone-list">
          {collection.items.map((milestone) => (
            <li key={milestone.id} className="milestone-row">
              <div className="milestone-row-main">
                <span className="milestone-row-name">{milestone.name}</span>
                {milestone.state === 'archived' && (
                  <span className="milestone-badge">{t('archivedBadge')}</span>
                )}
                {milestone.target_date !== null && (
                  <time
                    dateTime={milestone.target_date}
                    className="milestone-date"
                  >
                    {dateOnly(milestone.target_date, draft.locale)}
                  </time>
                )}
              </div>
              <button
                type="button"
                className="button button-secondary"
                data-testid={`milestone-open-${milestone.id}`}
                aria-pressed={selectedId === milestone.id}
                aria-label={t('openMilestone', { name: milestone.name })}
                onClick={() => {
                  setNotice(null);
                  setSelectedId(milestone.id);
                }}
              >
                {t('open')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {collection.nextCursor && (
        <div className="load-more">
          <button
            type="button"
            className="button button-secondary"
            data-testid="milestone-more"
            disabled={collection.busy}
            onClick={collection.more}
          >
            {t('showMore')}
          </button>
        </div>
      )}
      {selectedId !== null && (
        <MilestoneDetail
          key={selectedId}
          api={api}
          projectId={projectId}
          milestoneId={selectedId}
          detail={selected}
          loading={detailLoading}
          error={detailError}
          writable={writable}
          locale={draft.locale}
          onChanged={onChanged}
          onStale={() => setStale(true)}
          onOpenTask={onOpenTask}
        />
      )}
    </section>
  );
}

function MilestoneForm({
  api,
  projectId,
  mode,
  milestone,
  onDone,
  onCancel,
}: {
  api: ApiClient;
  projectId: string;
  mode: 'create' | 'edit';
  milestone?: MilestoneRecord;
  onDone: (record: MilestoneRecord) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('milestones');
  const nameId = useId();
  const descriptionId = useId();
  const targetId = useId();
  const [name, setName] = useState(milestone?.name ?? '');
  const [description, setDescription] = useState(milestone?.description ?? '');
  const [target, setTarget] = useState(milestone?.target_date ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const intent = useRef<SubmittedIntent | null>(null);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '') {
      setValidation(t('nameRequired'));
      return;
    }
    if (target !== '' && !validDate(target)) {
      setValidation(t('targetInvalid'));
      return;
    }
    setValidation(null);
    setError(null);
    setBusy(true);
    const controller = new AbortController();
    request.current = controller;
    const body = {
      name: trimmed,
      description,
      target_date: target === '' ? null : target,
    };
    // One stable create key per project and identical payload, so retrying an
    // indeterminate response cannot create a second milestone. A changed
    // payload deliberately starts a new intent.
    const createIntent =
      mode === 'create'
        ? intentFor(intent.current, { project_id: projectId, body })
        : null;
    if (createIntent) intent.current = createIntent;
    try {
      const record = await api.request(
        mode === 'create'
          ? `/projects/${projectId}/milestones`
          : `/projects/${projectId}/milestones/${encodeURIComponent(
              milestone!.id,
            )}`,
        milestoneRecordSchema,
        {
          method: mode === 'create' ? 'POST' : 'PATCH',
          csrf: true,
          body,
          ...(mode === 'edit' && milestone
            ? { version: milestone.version }
            : {}),
          idempotencyKey: createIntent ? createIntent.key : newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      onDone(record);
    } catch (caught) {
      if (aborted(caught) || controller.signal.aborted) return;
      setError(errorCode(caught));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="task-edit-form milestone-form"
      onSubmit={submit}
      noValidate
    >
      <h3>{mode === 'create' ? t('createTitle') : t('editTitle')}</h3>
      {validation && (
        <Notice tone="error" testId="milestone-validation">
          {validation}
        </Notice>
      )}
      {error && failure(error, 'milestone-form-error')}
      <div className="form-field">
        <label htmlFor={nameId}>{t('nameLabel')}</label>
        <input
          id={nameId}
          data-testid="milestone-name"
          value={name}
          maxLength={200}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor={descriptionId}>{t('descriptionLabel')}</label>
        <textarea
          id={descriptionId}
          data-testid="milestone-description"
          rows={3}
          maxLength={2_000}
          value={description}
          disabled={busy}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor={targetId}>{t('targetLabel')}</label>
        <input
          id={targetId}
          type="date"
          data-testid="milestone-target"
          value={target}
          disabled={busy}
          onChange={(event) => setTarget(event.target.value)}
        />
        <p className="task-subtitle">{t('targetHint')}</p>
        {target !== '' && (
          <button
            type="button"
            className="button button-secondary"
            data-testid="milestone-target-clear"
            disabled={busy}
            onClick={() => setTarget('')}
          >
            {t('clearTarget')}
          </button>
        )}
      </div>
      <div className="form-actions">
        <button
          type="button"
          className="button button-secondary"
          data-testid="milestone-cancel"
          disabled={busy}
          onClick={onCancel}
        >
          {t('cancel')}
        </button>
        <button
          type="submit"
          className="button button-primary"
          data-testid="milestone-submit"
          disabled={busy}
        >
          {mode === 'create' ? t('create') : t('save')}
        </button>
      </div>
    </form>
  );
}

function Progress({ progress }: { progress: MilestoneProgress }) {
  const { t } = useTranslation('milestones');
  if (progress.total === 0)
    return (
      <div
        className="milestone-progress"
        data-testid="milestone-progress-empty"
      >
        <strong>{t('progressEmpty')}</strong>
        <p className="task-subtitle">{t('progressEmptyHint')}</p>
      </div>
    );
  return (
    <div className="milestone-progress" data-testid="milestone-progress">
      <strong>{t('progressTitle')}</strong>
      <ul className="milestone-progress-counts" role="list">
        <li data-testid="milestone-progress-done">
          {t('progressSummary', {
            done: progress.done,
            total: progress.total,
          })}
        </li>
        <li data-testid="milestone-progress-open">
          {t('progressOpen', { open: progress.open })}
        </li>
        <li data-testid="milestone-progress-in-progress">
          {t('progressInProgress', { progress: progress.in_progress })}
        </li>
        <li data-testid="milestone-progress-cancelled">
          {t('progressCancelled', { cancelled: progress.cancelled })}
        </li>
      </ul>
      {progress.complete && (
        <span className="milestone-badge" data-testid="milestone-complete">
          {t('progressComplete')}
        </span>
      )}
    </div>
  );
}

function MilestoneDetail({
  api,
  projectId,
  milestoneId,
  detail,
  loading,
  error,
  writable,
  locale,
  onChanged,
  onStale,
  onOpenTask,
}: {
  api: ApiClient;
  projectId: string;
  milestoneId: string;
  detail: MilestoneRecord | null;
  loading: boolean;
  error: string | null;
  writable: boolean;
  locale: Locale;
  onChanged: (record?: MilestoneRecord) => void;
  onStale: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('milestones');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const tasks = useCollection(
    api,
    `/tasks?project_id=${encodeURIComponent(
      projectId,
    )}&milestone_id=${encodeURIComponent(milestoneId)}`,
    readMilestoneTasks,
    { limit: 10 },
  );

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  async function toggleArchive() {
    if (!detail) return;
    setBusy(true);
    setFailureCode(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      const record = await api.request(
        `/projects/${projectId}/milestones/${encodeURIComponent(
          milestoneId,
        )}/archive`,
        milestoneRecordSchema,
        {
          method: 'POST',
          csrf: true,
          version: detail.version,
          body: { archived: detail.state === 'active' },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setNotice(detail.state === 'active' ? t('archived') : t('restored'));
      setEditing(false);
      onChanged(record);
    } catch (caught) {
      if (aborted(caught) || controller.signal.aborted) return;
      if (
        caught instanceof ApiFailure &&
        caught.code === 'conflict_stale_version'
      )
        onStale();
      else setFailureCode(errorCode(caught));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="milestone-detail" data-testid="milestone-detail">
      {loading && <Spinner />}
      {error && failure(error, 'milestone-detail-error')}
      {failureCode && failure(failureCode, 'milestone-archive-error')}
      {notice && (
        <Notice tone="success" testId="milestone-archive-notice">
          {notice}
        </Notice>
      )}
      {detail && !loading && (
        <>
          <div className="milestone-detail-head">
            <h3 data-testid="milestone-detail-name">{detail.name}</h3>
            {detail.state === 'archived' && (
              <span className="milestone-badge">{t('archivedBadge')}</span>
            )}
            {detail.target_date !== null && (
              <time dateTime={detail.target_date} className="milestone-date">
                {dateOnly(detail.target_date, locale)}
              </time>
            )}
          </div>
          {detail.description !== '' && (
            <p className="user-content">{detail.description}</p>
          )}
          {writable && !editing && (
            <div className="form-actions">
              <button
                type="button"
                className="button button-secondary"
                data-testid="milestone-edit"
                onClick={() => setEditing(true)}
              >
                {t('edit')}
              </button>
              <button
                type="button"
                className="button button-secondary"
                data-testid="milestone-archive"
                disabled={busy}
                onClick={() => void toggleArchive()}
              >
                {detail.state === 'active' ? t('archive') : t('restore')}
              </button>
            </div>
          )}
          {editing && (
            <MilestoneForm
              api={api}
              projectId={projectId}
              mode="edit"
              milestone={detail}
              onDone={(record) => {
                setEditing(false);
                setNotice(t('updated'));
                onChanged(record);
              }}
              onCancel={() => setEditing(false)}
            />
          )}
          <Progress progress={detail.progress} />
          <h4>{t('tasksTitle')}</h4>
          {tasks.error &&
            failure(tasks.error, 'milestone-tasks-error', tasks.retry)}
          {tasks.loading && <Spinner />}
          {!tasks.loading && !tasks.error && tasks.items.length === 0 && (
            <p className="task-subtitle" data-testid="milestone-tasks-empty">
              {t('tasksEmpty')}
            </p>
          )}
          {tasks.items.length > 0 && (
            <ul className="task-list" role="list" data-testid="milestone-tasks">
              {tasks.items.map((task) => (
                <li key={task.id} className="milestone-task-row">
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid={`milestone-task-${task.id}`}
                    onClick={() => onOpenTask(task.id)}
                  >
                    {t('openTask')} #{taskNumber(locale, task.number)}
                  </button>
                  <span className="milestone-task-title">{task.title}</span>
                  <span className="milestone-task-state">
                    {t(lifecycleKey[task.lifecycle], { ns: 'tasks' })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {tasks.nextCursor && (
            <div className="load-more">
              <button
                type="button"
                className="button button-secondary"
                data-testid="milestone-tasks-more"
                disabled={tasks.busy}
                onClick={tasks.more}
              >
                {t('showMore')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Optional task membership, local to the task detail planning area. Nothing is
 * requested until the disclosure is opened, and the linked group is read by
 * its exact scoped id so an older archived assignment still shows its real
 * name and state. Writes go only through the explicit membership contract, so
 * task lifecycle, claims and review are untouched. The server is the authority.
 */
export function TaskMilestoneSection({
  api,
  task,
  canWrite,
  onChanged,
}: {
  api: ApiClient;
  task: Task;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('milestones');
  const [open, setOpen] = useState(false);
  return (
    <details
      className="task-planning milestone-membership"
      data-testid="task-milestone-section"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary data-testid="task-milestone-open">{t('memberTitle')}</summary>
      {open && (
        <TaskMilestoneEditor
          api={api}
          task={task}
          canWrite={canWrite}
          onChanged={onChanged}
        />
      )}
    </details>
  );
}

function TaskMilestoneEditor({
  api,
  task,
  canWrite,
  onChanged,
}: {
  api: ApiClient;
  task: Task;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('milestones');
  const [membership, setMembership] = useState<MilestoneMembership | null>(
    null,
  );
  const [linked, setLinked] = useState<MilestoneRecord | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController | null>(null);
  const milestones = useCollection(
    api,
    `/projects/${task.project_id}/milestones?archived=true`,
    readMilestones,
    { limit: 50 },
  );

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void (async () => {
      try {
        const record = await api.request(
          `/tasks/${encodeURIComponent(task.id)}/milestone`,
          milestoneMembershipSchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setMembership(record);
        if (record.milestone_id === null) {
          setLinked(null);
          return;
        }
        try {
          const group = await api.request(
            `/projects/${encodeURIComponent(
              task.project_id,
            )}/milestones/${encodeURIComponent(record.milestone_id)}`,
            milestoneRecordSchema,
            { signal: controller.signal },
          );
          if (!controller.signal.aborted) setLinked(group);
        } catch (caught) {
          if (aborted(caught) || controller.signal.aborted) return;
          setLinked(null);
        }
      } catch (caught) {
        if (aborted(caught) || controller.signal.aborted) return;
        setError(errorCode(caught));
      }
    })();
    return () => {
      controller.abort();
    };
  }, [api, reload, task.id, task.project_id]);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  const activeChoices = milestones.items.filter(
    (item) => item.state === 'active' && item.id !== membership?.milestone_id,
  );

  async function save(milestoneId: string | null) {
    if (!membership) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setStale(false);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await api.request(
        `/tasks/${encodeURIComponent(task.id)}/milestone`,
        milestoneMembershipSchema,
        {
          method: 'PUT',
          csrf: true,
          version: membership.task_version,
          body: { milestone_id: milestoneId },
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setMembership(result);
      setChoice('');
      setNotice(milestoneId === null ? t('memberCleared') : t('memberSaved'));
      if (milestoneId === null) setLinked(null);
      // Re-read the linked group through the same scoped read so an older
      // archived assignment is shown with its real name and state.
      setReload((value) => value + 1);
      onChanged();
    } catch (caught) {
      if (aborted(caught) || controller.signal.aborted) return;
      if (
        caught instanceof ApiFailure &&
        caught.code === 'conflict_stale_version'
      )
        setStale(true);
      else setError(errorCode(caught));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="task-planning-content">
      <p className="task-subtitle">{t('memberHelp')}</p>
      {membership === null && !error && <Spinner />}
      {error && failure(error, 'task-milestone-error')}
      {stale && (
        <Notice tone="info" testId="task-milestone-stale">
          <strong>{t('staleTitle')}</strong> {t('staleHint')}{' '}
          <button
            type="button"
            className="button button-secondary"
            data-testid="task-milestone-reload"
            onClick={() => setReload((value) => value + 1)}
          >
            {t('reload')}
          </button>
        </Notice>
      )}
      {notice && (
        <Notice tone="success" testId="task-milestone-notice">
          {notice}
        </Notice>
      )}
      {membership && (
        <p
          className="milestone-membership-current"
          data-testid="task-milestone-current"
        >
          {membership.milestone_id === null
            ? t('memberNone')
            : linked === null
              ? t('memberCurrent', { name: membership.milestone_id })
              : linked.state === 'archived'
                ? t('memberArchived', { name: linked.name })
                : t('memberCurrent', { name: linked.name })}
        </p>
      )}
      {membership && canWrite && (
        <>
          <div className="form-field">
            <label htmlFor="task-milestone-select">{t('memberSelect')}</label>
            <select
              id="task-milestone-select"
              data-testid="task-milestone-select"
              value={choice}
              disabled={busy}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">{t('memberSelect')}</option>
              {activeChoices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {milestones.error &&
              failure(milestones.error, 'task-milestone-list-error')}
            {milestones.nextCursor && (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-milestone-more"
                disabled={milestones.busy}
                onClick={milestones.more}
              >
                {t('showMore')}
              </button>
            )}
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="button button-secondary"
              data-testid="task-milestone-assign"
              disabled={busy || choice === ''}
              onClick={() => void save(choice)}
            >
              {t('memberAssign')}
            </button>
            {membership.milestone_id !== null && (
              <button
                type="button"
                className="button button-secondary"
                data-testid="task-milestone-clear"
                disabled={busy}
                onClick={() => void save(null)}
              >
                {t('memberClear')}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
