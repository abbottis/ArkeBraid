import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateOnly } from '@arkebraid/i18n';
import {
  projectSchema,
  recurrenceCreateInputSchema,
  recurrenceEditInputSchema,
  recurrencePreviewResultSchema,
  recurrenceSeriesDetailSchema,
  recurrenceSeriesListResponseSchema,
  recurrenceSeriesSchema,
  type RecurrenceCadence,
  type RecurrenceRevision,
  type RecurrenceSeries,
  type RecurrenceSeriesDetail,
  type RecurrenceSeriesListItem,
  type RecurrenceState,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { intentFor, type SubmittedIntent } from './drafts.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';
import './recurrence.css';

interface RecurrenceScope {
  api: ApiClient;
  projectId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  projectStatus: ReturnType<typeof projectSchema.parse>['status'];
  /** The project view's existing effective-role decision. */
  canWrite: boolean;
  draft: PreferenceDraft;
}

/** The editable schedule fields shared by the create and edit forms. */
export interface SeriesFormDraft {
  cadence: RecurrenceCadence;
  interval: string;
  weekday: string;
  monthDay: string;
  startDate: string;
  endDate: string;
  timezone: string;
  dueOffset: string;
  title: string;
  description: string;
  acceptance: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
}

const readSeries: ReadPage<RecurrenceSeriesListItem> = async (
  api,
  path,
  signal,
) => {
  const result = await api.request(path, recurrenceSeriesListResponseSchema, {
    signal,
  });
  return { items: result.series, nextCursor: result.next_cursor };
};

/**
 * Today's calendar date in a supported IANA zone. The proposed create date must
 * follow the series' own zone, never the physical browser zone: a browser in
 * UTC-8 at 22:00 is already tomorrow in Europe/Berlin.
 */
export function todayInZone(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The supported display preference, or UTC when the preference is unusable. */
export function preferredTimezone(draft: PreferenceDraft): string {
  return validTimezone(draft.timezone) ? draft.timezone : 'UTC';
}

/** A date-only value rendered without ever moving through midnight UTC. */
export function dateOnlyLabel(value: string, locale: string): string {
  try {
    return formatDateOnly(
      value,
      locale as Parameters<typeof formatDateOnly>[1],
    );
  } catch {
    return value;
  }
}

export function initialSeriesDraft(
  detail: RecurrenceSeriesDetail | undefined,
  draft: PreferenceDraft,
): SeriesFormDraft {
  const revision = detail?.revision;
  // A captured series zone is retained on edit; a new series starts from the
  // supported display preference rather than a guessed zone.
  const timezone = revision?.timezone ?? preferredTimezone(draft);
  return {
    cadence: revision?.cadence ?? 'daily',
    interval: String(revision?.interval ?? 1),
    weekday:
      revision?.weekday === null || revision?.weekday === undefined
        ? '1'
        : String(revision.weekday),
    monthDay:
      revision?.month_day === null || revision?.month_day === undefined
        ? '1'
        : String(revision.month_day),
    startDate: revision?.start_local_date ?? todayInZone(timezone),
    endDate: revision?.end_local_date ?? '',
    timezone,
    dueOffset: String(revision?.due_date_offset_days ?? 0),
    title: revision?.planned.title ?? '',
    description: revision?.planned.description ?? '',
    acceptance: revision?.planned.acceptance_criteria ?? '',
    priority: revision?.planned.priority ?? 'normal',
  };
}

/** Build and validate the create body from the form, keeping cadence parameters exclusive. */
export function seriesCreatePayload(draft: SeriesFormDraft) {
  return recurrenceCreateInputSchema.safeParse({
    cadence: draft.cadence,
    interval: Number(draft.interval),
    ...(draft.cadence === 'weekly'
      ? { weekday: Number(draft.weekday) }
      : draft.cadence === 'monthly'
        ? { month_day: Number(draft.monthDay) }
        : {}),
    start_local_date: draft.startDate,
    ...(draft.endDate !== '' ? { end_local_date: draft.endDate } : {}),
    timezone: draft.timezone,
    due_date_offset_days: Number(draft.dueOffset),
    planned: {
      title: draft.title,
      description: draft.description,
      acceptance_criteria: draft.acceptance,
      priority: draft.priority,
    },
  });
}

/**
 * The planned values this form cannot edit. The HTTP edit body's planned
 * schema carries defaults, so an omitted key is parsed back to `null`/`false`
 * rather than left alone; carrying the current revision's values is what keeps
 * an unseen assignee or pull preference intact across a schedule edit.
 */
export interface SeriesPlannedCarry {
  assignee_id: string | null;
  pull_enabled: boolean;
}

/**
 * Build and validate the edit body. Every schedule field is sent explicitly so
 * a cadence change cannot leave a stale weekday or month day behind. The
 * planned patch carries the four fields this form edits plus the two it does
 * not, so the patch never clears an unseen assignee or pull preference.
 */
export function seriesEditPayload(
  draft: SeriesFormDraft,
  carry?: SeriesPlannedCarry,
) {
  return recurrenceEditInputSchema.safeParse({
    cadence: draft.cadence,
    interval: Number(draft.interval),
    weekday: draft.cadence === 'weekly' ? Number(draft.weekday) : null,
    month_day: draft.cadence === 'monthly' ? Number(draft.monthDay) : null,
    start_local_date: draft.startDate,
    end_local_date: draft.endDate === '' ? null : draft.endDate,
    timezone: draft.timezone,
    due_date_offset_days: Number(draft.dueOffset),
    planned: {
      title: draft.title,
      description: draft.description,
      acceptance_criteria: draft.acceptance,
      priority: draft.priority,
      ...(carry
        ? { assignee_id: carry.assignee_id, pull_enabled: carry.pull_enabled }
        : {}),
    },
  });
}

const cadenceKeys = {
  daily: 'cadenceDaily',
  weekly: 'cadenceWeekly',
  monthly: 'cadenceMonthly',
} as const;

const stateKeys = {
  active: 'stateActive',
  paused: 'statePaused',
  ended: 'stateEnded',
} as const;

interface SeriesFormProps {
  api: ApiClient;
  projectId: string;
  detail?: RecurrenceSeriesDetail | undefined;
  draft: PreferenceDraft;
  onDone: (series: RecurrenceSeries) => void;
  onCancel: () => void;
  onStale: () => void;
}

function SeriesForm({
  api,
  projectId,
  detail,
  draft,
  onDone,
  onCancel,
  onStale,
}: SeriesFormProps) {
  const { t } = useTranslation('recurrence');
  const [fields, setFields] = useState<SeriesFormDraft>(() =>
    initialSeriesDraft(detail, draft),
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const intent = useRef<SubmittedIntent | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const update = <K extends keyof SeriesFormDraft>(
    key: K,
    value: SeriesFormDraft[K],
  ) => setFields((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const parsed = detail
        ? seriesEditPayload(fields, detail.revision.planned)
        : seriesCreatePayload(fields);
      if (!parsed.success) {
        setFailure('validation_failed');
        return;
      }
      // One stable key per submitted intent: the same project, series, version
      // and body keeps its key across a lost response and a retry, so a create
      // can never be duplicated. A genuinely new intent rotates the key.
      intent.current = intentFor(intent.current, {
        project_id: projectId,
        series_id: detail?.series.id ?? null,
        version: detail?.series.version ?? null,
        body: parsed.data,
      });
      const idempotencyKey = intent.current.key;
      const result = detail
        ? await api.request(
            `/projects/${projectId}/recurrence-series/${encodeURIComponent(detail.series.id)}`,
            recurrenceSeriesSchema,
            {
              method: 'PATCH',
              csrf: true,
              body: parsed.data,
              version: detail.series.version,
              idempotencyKey,
              signal: controller.signal,
            },
          )
        : await api.request(
            `/projects/${projectId}/recurrence-series`,
            recurrenceSeriesSchema,
            {
              method: 'POST',
              csrf: true,
              body: parsed.data,
              idempotencyKey,
              signal: controller.signal,
            },
          );
      if (controller.signal.aborted) return;
      onDone(result);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      if (
        error instanceof ApiFailure &&
        error.code === 'conflict_stale_version'
      ) {
        // The form stays open with the intact draft; the parent reloads the
        // current series so the next submit pins the reloaded version.
        setFailure('conflict_stale_version');
        onStale();
        return;
      }
      setFailure(
        error instanceof ApiFailure ? errorCode(error) : 'network_error',
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <form className="task-edit-form" onSubmit={submit} noValidate>
      <div className="form-field">
        <label htmlFor="recurrence-form-title">{t('plannedTitleLabel')}</label>
        <input
          id="recurrence-form-title"
          data-testid="recurrence-form-title"
          value={fields.title}
          maxLength={200}
          required
          onChange={(event) => update('title', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-cadence">{t('cadenceLabel')}</label>
        <select
          id="recurrence-form-cadence"
          data-testid="recurrence-form-cadence"
          value={fields.cadence}
          onChange={(event) =>
            update('cadence', event.target.value as RecurrenceCadence)
          }
        >
          <option value="daily">{t('cadenceDaily')}</option>
          <option value="weekly">{t('cadenceWeekly')}</option>
          <option value="monthly">{t('cadenceMonthly')}</option>
        </select>
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-interval">{t('intervalLabel')}</label>
        <input
          id="recurrence-form-interval"
          data-testid="recurrence-form-interval"
          value={fields.interval}
          inputMode="numeric"
          onChange={(event) => update('interval', event.target.value)}
        />
      </div>
      {fields.cadence === 'weekly' && (
        <div className="form-field">
          <label htmlFor="recurrence-form-weekday">{t('weekdayLabel')}</label>
          <select
            id="recurrence-form-weekday"
            data-testid="recurrence-form-weekday"
            value={fields.weekday}
            onChange={(event) => update('weekday', event.target.value)}
          >
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <option key={day} value={day}>
                {t(`weekday${day}`)}
              </option>
            ))}
          </select>
        </div>
      )}
      {fields.cadence === 'monthly' && (
        <div className="form-field">
          <label htmlFor="recurrence-form-month-day">
            {t('monthDayLabel')}
          </label>
          <input
            id="recurrence-form-month-day"
            data-testid="recurrence-form-month-day"
            value={fields.monthDay}
            inputMode="numeric"
            onChange={(event) => update('monthDay', event.target.value)}
          />
        </div>
      )}
      <div className="form-field">
        <label htmlFor="recurrence-form-start">{t('startDateLabel')}</label>
        <input
          id="recurrence-form-start"
          data-testid="recurrence-form-start"
          type="date"
          value={fields.startDate}
          required
          onChange={(event) => update('startDate', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-end">{t('endDateLabel')}</label>
        <input
          id="recurrence-form-end"
          data-testid="recurrence-form-end"
          type="date"
          value={fields.endDate}
          onChange={(event) => update('endDate', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-timezone">{t('timezoneLabel')}</label>
        <input
          id="recurrence-form-timezone"
          data-testid="recurrence-form-timezone"
          value={fields.timezone}
          maxLength={100}
          required
          onChange={(event) => update('timezone', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-due-offset">
          {t('dueOffsetLabel')}
        </label>
        <input
          id="recurrence-form-due-offset"
          data-testid="recurrence-form-due-offset"
          value={fields.dueOffset}
          inputMode="numeric"
          onChange={(event) => update('dueOffset', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-description">
          {t('plannedDescriptionLabel')}
        </label>
        <textarea
          id="recurrence-form-description"
          data-testid="recurrence-form-description"
          value={fields.description}
          rows={3}
          maxLength={20_000}
          onChange={(event) => update('description', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-acceptance">
          {t('plannedAcceptanceLabel')}
        </label>
        <textarea
          id="recurrence-form-acceptance"
          data-testid="recurrence-form-acceptance"
          value={fields.acceptance}
          rows={3}
          maxLength={20_000}
          onChange={(event) => update('acceptance', event.target.value)}
        />
      </div>
      <div className="form-field">
        <label htmlFor="recurrence-form-priority">
          {t('plannedPriorityLabel')}
        </label>
        <select
          id="recurrence-form-priority"
          data-testid="recurrence-form-priority"
          value={fields.priority}
          onChange={(event) =>
            update(
              'priority',
              event.target.value as SeriesFormDraft['priority'],
            )
          }
        >
          <option value="low">{t('priorityLow')}</option>
          <option value="normal">{t('priorityNormal')}</option>
          <option value="high">{t('priorityHigh')}</option>
          <option value="urgent">{t('priorityUrgent')}</option>
        </select>
      </div>
      {failure !== null && (
        <ErrorNotice
          code={failure}
          onRetry={() => setFailure(null)}
          testId="recurrence-form-error"
        />
      )}
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          data-testid="recurrence-form-cancel"
          onClick={onCancel}
        >
          {t('close')}
        </button>
        <button
          className="button"
          type="submit"
          data-testid="recurrence-form-submit"
          disabled={busy}
        >
          {busy ? t('loading') : detail ? t('save') : t('create')}
        </button>
      </div>
    </form>
  );
}

function scheduleFacts(
  revision: RecurrenceRevision,
  t: (key: string) => string,
): Array<[string, string]> {
  const facts: Array<[string, string]> = [
    [
      t('cadenceLabel'),
      `${t(cadenceKeys[revision.cadence])} · ${t('intervalLabel')}: ${revision.interval}`,
    ],
  ];
  if (revision.cadence === 'weekly' && revision.weekday !== null)
    facts.push([t('weekdayLabel'), t(`weekday${revision.weekday}`)]);
  if (revision.cadence === 'monthly' && revision.month_day !== null)
    facts.push([t('monthDayLabel'), String(revision.month_day)]);
  facts.push([t('zoneLabel'), revision.timezone]);
  facts.push([t('dueOffsetLabel'), String(revision.due_date_offset_days)]);
  facts.push([t('revisionLabel'), String(revision.template_revision)]);
  return facts;
}

export type RecurrenceCommandAction =
  'pause' | 'resume' | 'end' | 'reauthorize';

/**
 * Which series a command was issued against. A pending response is only allowed
 * to touch the view while the reader is still on that exact project and series.
 */
export function selectionScope(
  projectId: string,
  seriesId: string | null,
): string {
  return `${projectId}/${seriesId ?? ''}`;
}

/**
 * Whether a human writer is offered the explicit reauthorise control. A series
 * another writer authored can be taken over, and a paused series can always be
 * reauthorised so its own author can re-establish authority after a role
 * regrant and then resume or edit it. The domain still decides; this only
 * decides which control is offered.
 */
export function reauthorizeEligible(
  revisionCreatedBy: string,
  actorId: string,
  state: RecurrenceState,
): boolean {
  if (state === 'ended') return false;
  return revisionCreatedBy !== actorId || state === 'paused';
}

/**
 * The detail to show after a command. Pause, resume and end leave the revision
 * alone, so the current revision still describes the returned series row.
 * Reauthorise appends a new revision, so the previous revision must not be
 * paired with it: `null` asks the caller to reload the authoritative detail.
 */
export function detailAfterCommand(
  action: RecurrenceCommandAction,
  detail: RecurrenceSeriesDetail,
  series: RecurrenceSeries,
): RecurrenceSeriesDetail | null {
  if (action === 'reauthorize') return null;
  return { series, revision: detail.revision };
}

export function RecurrenceSection({
  api,
  projectId,
  actorId,
  actorKind,
  projectStatus,
  canWrite,
  draft,
}: RecurrenceScope) {
  const { t } = useTranslation('recurrence');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<RecurrenceSeriesDetail | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailure, setDetailFailure] = useState<string | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<'create' | 'edit' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Command intents are kept per series and action, so a lost response for one
  // series never rotates the key a retry of another series would resend.
  const commandIntents = useRef(new Map<string, SubmittedIntent>());
  // The latest selection, read by pending responses before they touch the view.
  const activeScope = useRef(selectionScope(projectId, null));
  activeScope.current = selectionScope(projectId, selectedId);

  // A rendered detail is only ever the one the reader currently has open, so a
  // transient previous detail can neither be shown nor acted on after a switch.
  const detail =
    detailState !== null &&
    detailState.series.id === selectedId &&
    detailState.series.project_id === projectId
      ? detailState
      : null;

  const collection = useCollection<RecurrenceSeriesListItem>(
    api,
    `/projects/${projectId}/recurrence-series`,
    readSeries,
    { limit: 10, refreshWhenVisible: true },
  );

  // A recurring write is a human project write. The project view's existing
  // effective-role decision (owner/maintainer/maintainer-write versus viewer),
  // the actor kind and the archived state all gate the controls, so a viewer is
  // never offered a mutation.
  const writable =
    canWrite && actorKind === 'human' && projectStatus !== 'archived';

  // A stale project switch must never show another project's series.
  useEffect(() => {
    setSelectedId(null);
    setDetailState(null);
    setPreview([]);
    setForm(null);
    setNotice(null);
  }, [projectId]);

  useEffect(() => {
    setDetailState(null);
    setDetailFailure(null);
    setPreview([]);
  }, [selectedId]);

  useEffect(() => {
    if (selectedId === null) {
      setDetailLoading(false);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailFailure(null);
    // A reload of the same series keeps the visible detail until the fresh
    // one arrives, so an open edit draft never drops back to create mode.
    void api
      .request(
        `/projects/${projectId}/recurrence-series/${encodeURIComponent(selectedId)}`,
        recurrenceSeriesDetailSchema,
        { signal: controller.signal },
      )
      .then((response) => {
        if (!controller.signal.aborted) setDetailState(response);
      })
      .catch((error: unknown) => {
        if (!aborted(error) && !controller.signal.aborted)
          setDetailFailure(errorCode(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [api, projectId, selectedId, reload]);

  const detailSeries = detail?.series ?? null;
  useEffect(() => {
    if (
      detailSeries === null ||
      detailSeries.state === 'ended' ||
      detailSeries.next_local_date === null
    ) {
      setPreview([]);
      setPreviewLoading(false);
      return;
    }
    const controller = new AbortController();
    setPreviewLoading(true);
    void api
      .request(
        `/projects/${projectId}/recurrence-series/${detailSeries.id}/preview?limit=10`,
        recurrencePreviewResultSchema,
        { signal: controller.signal },
      )
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result.local_dates);
      })
      .catch((error: unknown) => {
        if (!aborted(error) && !controller.signal.aborted) setPreview([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false);
      });
    return () => controller.abort();
  }, [api, projectId, detailSeries]);

  const runCommand = async (action: RecurrenceCommandAction) => {
    // The rendered detail is already selection-scoped, so a stale card can
    // never issue a command against a series the reader has left.
    if (detail === null) return;
    const scope = selectionScope(projectId, detail.series.id);
    setNotice(null);
    // The expected version is part of the intent, so an ambiguous response and
    // a retry resend the same command instead of a second, conflicting one.
    const intentKey = `${scope}/${action}`;
    const commandIntent = intentFor(
      commandIntents.current.get(intentKey) ?? null,
      {
        project_id: projectId,
        series_id: detail.series.id,
        version: detail.series.version,
        action,
      },
    );
    // A new version or body supersedes the previous key for this exact
    // series and action; other series keep their own unresolved key.
    commandIntents.current.set(intentKey, commandIntent);
    try {
      const series = await api.request(
        `/projects/${projectId}/recurrence-series/${encodeURIComponent(detail.series.id)}/${action}`,
        recurrenceSeriesSchema,
        {
          method: 'POST',
          csrf: true,
          version: detail.series.version,
          idempotencyKey: commandIntent.key,
        },
      );
      // The reader may have opened another series while this was in flight; a
      // late response must not overwrite that selection's detail or notice.
      if (activeScope.current !== scope) return;
      const next = detailAfterCommand(action, detail, series);
      if (next === null) {
        // The command appended a new revision: drop the stale pairing and read
        // the authoritative detail, so the authoriser and controls are exact.
        setDetailState(null);
        setReload((value) => value + 1);
      } else {
        setDetailState(next);
      }
      void collection.refresh();
      // The command is known to have been applied, so its key is no longer
      // needed; an ambiguous failure below keeps it for the retry.
      commandIntents.current.delete(intentKey);
      if (action === 'reauthorize') setNotice(t('reauthorizeDone'));
    } catch (error) {
      if (aborted(error)) return;
      if (activeScope.current !== scope) return;
      if (
        error instanceof ApiFailure &&
        error.code === 'conflict_stale_version'
      ) {
        setNotice(t('staleVersionNotice'));
        setReload((value) => value + 1);
        commandIntents.current.delete(intentKey);
        return;
      }
      if (
        error instanceof ApiFailure &&
        (error.status === 400 ||
          error.status === 403 ||
          error.status === 404 ||
          error.status === 409)
      )
        // A definitive rejection: the command did not take effect, so the key
        // is spent. Anything ambiguous keeps it for the retry.
        commandIntents.current.delete(intentKey);
      setNotice(
        error instanceof ApiFailure ? errorCode(error) : 'network_error',
      );
    }
  };

  const openDetail = (id: string) => {
    setSelectedId(id);
    setForm(null);
    setNotice(null);
  };

  return (
    <section className="task-section recurrence-section">
      <div className="section-heading">
        <h2>{t('title')}</h2>
        <button
          className="button button-secondary"
          type="button"
          data-testid="recurrence-new"
          disabled={!writable}
          onClick={() => {
            setNotice(null);
            setForm('create');
          }}
        >
          {t('newSeries')}
        </button>
      </div>
      <p className="task-subtitle">{t('subtitle')}</p>
      {!writable && (
        <p className="task-subtitle" data-testid="recurrence-readonly">
          {t('readOnly')}
        </p>
      )}
      {notice !== null && (
        <p className="task-subtitle" data-testid="recurrence-notice">
          {notice}
        </p>
      )}
      {collection.error && (
        <ErrorNotice code={collection.error} onRetry={collection.retry} />
      )}
      {collection.loading && <Spinner />}
      {!collection.loading && collection.items.length === 0 && (
        <p className="task-subtitle" data-testid="recurrence-empty">
          {t('empty')}
        </p>
      )}
      {collection.items.length > 0 && (
        <ul
          className="task-list"
          role="list"
          aria-label={t('seriesLabel')}
          data-testid="recurrence-list"
        >
          {collection.items.map((series) => (
            <li key={series.id} className="content-card">
              <div className="task-detail-content">
                <div className="section-heading">
                  <h3 data-testid={`recurrence-item-${series.id}`}>
                    {series.planned_title}
                  </h3>
                  <span
                    className={`status-pill status-${series.state}`}
                    data-testid={`recurrence-item-state-${series.id}`}
                  >
                    {t(stateKeys[series.state])}
                  </span>
                </div>
                <p className="task-subtitle">
                  {t('nextDateLabel')}:{' '}
                  {series.next_local_date === null
                    ? '—'
                    : dateOnlyLabel(series.next_local_date, draft.locale)}
                </p>
                <div className="form-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    data-testid={`recurrence-open-${series.id}`}
                    aria-pressed={selectedId === series.id}
                    onClick={() => openDetail(series.id)}
                  >
                    {t('open')}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {collection.nextCursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            data-testid="recurrence-more"
            onClick={collection.more}
            disabled={collection.busy}
          >
            {t('showMore')}
          </button>
        </div>
      )}
      {selectedId !== null && detailLoading && <Spinner />}
      {detailFailure !== null && (
        <ErrorNotice
          code={detailFailure}
          onRetry={() => setReload((value) => value + 1)}
          testId="recurrence-detail-error"
        />
      )}
      {detail !== null && (
        <div
          className="content-card recurrence-detail"
          data-testid="recurrence-detail"
        >
          <div className="section-heading">
            <h3 data-testid="recurrence-detail-title">
              {detail.revision.planned.title}
            </h3>
            <span
              className={`status-pill status-${detail.series.state}`}
              data-testid="recurrence-state"
            >
              {t(stateKeys[detail.series.state])}
            </span>
          </div>
          <dl className="recurrence-facts">
            {scheduleFacts(detail.revision, t).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
            <div>
              <dt>{t('startDateLabel')}</dt>
              <dd>
                {dateOnlyLabel(detail.revision.start_local_date, draft.locale)}
              </dd>
            </div>
            <div>
              <dt>{t('endDateLabel')}</dt>
              <dd>
                {detail.revision.end_local_date === null
                  ? '—'
                  : dateOnlyLabel(detail.revision.end_local_date, draft.locale)}
              </dd>
            </div>
            <div>
              <dt>{t('nextDateLabel')}</dt>
              <dd data-testid="recurrence-next-date">
                {detail.series.next_local_date === null
                  ? '—'
                  : dateOnlyLabel(detail.series.next_local_date, draft.locale)}
              </dd>
            </div>
            <div>
              <dt>{t('versionLabel')}</dt>
              <dd data-testid="recurrence-version">{detail.series.version}</dd>
            </div>
            <div>
              <dt>{t('authoriserLabel')}</dt>
              <dd data-testid="recurrence-authoriser">
                {detail.revision.created_by_id === actorId
                  ? t('authoriserYou')
                  : detail.revision.created_by_id.slice(0, 8)}
              </dd>
            </div>
          </dl>
          <p className="task-subtitle">{t('scheduledNotice')}</p>
          <div className="recurrence-preview-block">
            <h4>{t('previewLabel')}</h4>
            {previewLoading && preview.length === 0 ? (
              <Spinner />
            ) : preview.length === 0 ? (
              <p
                className="task-subtitle"
                data-testid="recurrence-preview-empty"
              >
                {t('previewEmpty')}
              </p>
            ) : (
              <ul
                className="recurrence-preview"
                data-testid="recurrence-preview"
              >
                {preview.map((value) => (
                  <li key={value}>{dateOnlyLabel(value, draft.locale)}</li>
                ))}
              </ul>
            )}
          </div>
          {detail.revision.created_by_id !== actorId && writable && (
            <p
              className="task-subtitle"
              data-testid="recurrence-authoriser-notice"
            >
              {t('reauthorizeNotice')}
            </p>
          )}
          {writable && detail.series.state !== 'ended' && (
            <div className="form-actions">
              {detail.revision.created_by_id === actorId && (
                <button
                  className="button button-secondary"
                  type="button"
                  data-testid="recurrence-edit"
                  onClick={() => {
                    setNotice(null);
                    setForm('edit');
                  }}
                >
                  {t('edit')}
                </button>
              )}
              {reauthorizeEligible(
                detail.revision.created_by_id,
                actorId,
                detail.series.state,
              ) && (
                <button
                  className="button button-secondary"
                  type="button"
                  data-testid="recurrence-reauthorize"
                  onClick={() => void runCommand('reauthorize')}
                >
                  {t('reauthorize')}
                </button>
              )}
              {detail.series.state === 'active' && (
                <button
                  className="button"
                  type="button"
                  data-testid="recurrence-pause"
                  onClick={() => void runCommand('pause')}
                >
                  {t('pause')}
                </button>
              )}
              {detail.series.state === 'paused' && (
                <button
                  className="button"
                  type="button"
                  data-testid="recurrence-resume"
                  onClick={() => void runCommand('resume')}
                >
                  {t('resume')}
                </button>
              )}
              <button
                className="button button-secondary"
                type="button"
                data-testid="recurrence-end"
                onClick={() => void runCommand('end')}
              >
                {t('end')}
              </button>
            </div>
          )}
        </div>
      )}
      {form !== null && (
        <div className="modal-backdrop">
          <div
            className="content-card"
            role="dialog"
            aria-modal="true"
            data-testid="recurrence-form"
          >
            <h2>{form === 'create' ? t('createTitle') : t('editTitle')}</h2>
            <SeriesForm
              key={form === 'create' ? 'create' : (detail?.series.id ?? 'edit')}
              api={api}
              projectId={projectId}
              detail={form === 'edit' ? (detail ?? undefined) : undefined}
              draft={draft}
              onDone={(series) => {
                setForm(null);
                setNotice(null);
                setSelectedId(series.id);
                setReload((value) => value + 1);
                void collection.refresh();
              }}
              onStale={() => {
                setNotice(t('staleVersionNotice'));
                setReload((value) => value + 1);
              }}
              onCancel={() => setForm(null)}
            />
          </div>
        </div>
      )}
    </section>
  );
}
