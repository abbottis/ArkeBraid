import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  recurrenceCreateSchema,
  recurrenceEditSchema,
  recurrenceListSchema,
  recurrencePlannedSchema,
  recurrencePreviewSchema,
  recurrenceRevisionSchema,
  recurrenceSeriesCommandSchema,
  recurrenceSeriesRefSchema,
  recurrenceSeriesSchema,
  recurrenceSeriesListItemSchema,
  type RecurrenceCadence,
  type RecurrenceCreate,
  type RecurrenceEdit,
  type RecurrenceList,
  type RecurrenceLocalDate,
  type RecurrencePlanned,
  type RecurrencePreview,
  type RecurrenceRevision,
  type RecurrenceSeries,
  type RecurrenceSeriesCommand,
  type RecurrenceSeriesDetail,
  type RecurrenceSeriesListItem,
  type RecurrenceSeriesListResponse,
  type RecurrenceSeriesRef,
  type TaskCreate,
} from '@arkebraid/contracts';
import {
  COLUMNS,
  type Actor,
  type Pool,
  type ProjectRow,
  DomainError,
  MAX_VERSION,
  actorInput,
  asActor,
  authorizedProject,
  lockProject,
  transaction,
  uuid,
} from './context.js';
import {
  idempotent,
  insertScheduledTask,
  parsed,
  purgeExpired,
  writable,
  type WriteResult,
} from './core.js';
import {
  latestRecurrenceOccurrenceOnOrBefore,
  nextRecurrenceOccurrence,
  previousRecurrenceOccurrence,
  recurrenceDueDate,
  recurrenceOccurrenceAt,
  type RecurrenceSchedule,
} from './recurrence-calendar.js';
import { reminderLocalDate } from './reminders.js';
import { cursor as decodeCursor, encode, fingerprint } from './pagination.js';

/**
 * WP12 slice 2: scoped recurring series commands and the bounded
 * materialisation pass.
 *
 * A series is only ever scheduler-visible once it has a loaded immutable
 * revision and a resolved next local date; the staged `current_revision IS
 * NULL` state exists only inside the single create transaction. Every command
 * is an ordinary authenticated human project-write action under the canonical
 * project lock, pinned to the exact series and version. The pass is a
 * domain-only, single bounded sweep: it re-reads the series, the active
 * project, the exact loaded revision, the current human authoriser and the
 * current in-project write action before it writes, and it never presents the
 * authoriser as having issued a live request.
 */

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * Private, system-attributed marker written when a bounded pass parks a series
 * because its authoriser lost the current in-project write action. It is not in
 * the frozen default activity event set, so it never appears in the default
 * activity surfaces; it only anchors the durable park to one exact revision.
 */
const AUTHORITY_LOST_EVENT = 'recurrence_authority_lost';

/** The stable positional keyset of one series in the bounded pass. */
export interface RecurrencePassCursor {
  workspace_id: string;
  project_id: string;
  series_id: string;
}

/** The distinguishable reasons a series was not materialised by a pass. */
export type RecurrenceBlockReason =
  | 'authority_lost'
  | 'project_unavailable'
  | 'assignee_ineligible'
  | 'revision_missing'
  | 'revision_stale';

export const RECURRENCE_PASS_LIMITS = {
  /** Series rows visited in one bounded pass. */
  visited: 100,
  /** Tasks a single pass may materialise. */
  materialised: 50,
} as const;

export interface RecurrencePassOptions {
  /** Test seam; production reads the database server clock. */
  now?: Date;
  limits?: Partial<Record<keyof typeof RECURRENCE_PASS_LIMITS, number>>;
  cursor?: RecurrencePassCursor | null;
  signal?: AbortSignal;
}

export interface RecurrencePassResult {
  now: string;
  visited: number;
  materialised: number;
  skipped: number;
  blocked: number;
  blocked_reasons: Partial<Record<RecurrenceBlockReason, number>>;
  cursor: RecurrencePassCursor | null;
}

/** A read-only preview of the next occurrence local dates of one series. */
export interface RecurrencePreviewResult {
  series_id: string;
  project_id: string;
  local_dates: RecurrenceLocalDate[];
}

interface SeriesRow {
  id: string;
  workspace_id: string;
  project_id: string;
  state: RecurrenceSeries['state'];
  version: number;
  current_revision: number | null;
  next_local_date: string | null;
  skipped_through_local_date: string | null;
}

interface SeriesPageRow extends SeriesRow {
  cursor_created_at: string;
  planned_title: string;
}

interface RevisionRow {
  workspace_id: string;
  project_id: string;
  series_id: string;
  template_revision: number;
  cadence: RecurrenceCadence;
  interval: number;
  weekday: number | null;
  month_day: number | null;
  start_local_date: string;
  end_local_date: string | null;
  timezone: string;
  due_date_offset_days: number;
  planned: unknown;
  created_by_id: string;
}

interface RevisionDraft {
  workspaceId: string;
  projectId: string;
  seriesId: string;
  templateRevision: number;
  cadence: RecurrenceCadence;
  interval: number;
  weekday: number | null;
  month_day: number | null;
  start_local_date: RecurrenceLocalDate;
  end_local_date: RecurrenceLocalDate | null;
  timezone: string;
  due_date_offset_days: number;
  planned: RecurrencePlanned;
  createdById: string;
}

const SERIES_COLUMNS =
  'id, workspace_id, project_id, state, version, current_revision, next_local_date::text AS next_local_date, skipped_through_local_date::text AS skipped_through_local_date';

const SERIES_PAGE_COLUMNS =
  "s.id, s.workspace_id, s.project_id, s.state, s.version, s.current_revision, s.next_local_date::text AS next_local_date, s.skipped_through_local_date::text AS skipped_through_local_date, to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS cursor_created_at, r.planned->>'title' AS planned_title";

/** The listing carries the current revision's title; the join is on the same scope. */
const SERIES_PAGE_FROM =
  'FROM public.task_series s\n      JOIN public.task_series_revisions r\n        ON r.workspace_id=s.workspace_id AND r.project_id=s.project_id\n       AND r.series_id=s.id AND r.template_revision=s.current_revision';

const REVISION_COLUMNS =
  'workspace_id, project_id, series_id, template_revision, cadence, interval, weekday, month_day, start_local_date::text AS start_local_date, end_local_date::text AS end_local_date, timezone, due_date_offset_days, planned, created_by_id';

function seriesView(row: SeriesRow): RecurrenceSeries {
  return recurrenceSeriesSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    state: row.state,
    version: row.version,
    current_revision: row.current_revision,
    next_local_date: row.next_local_date,
    skipped_through_local_date: row.skipped_through_local_date,
  });
}

function seriesListView(row: SeriesPageRow): RecurrenceSeriesListItem {
  return recurrenceSeriesListItemSchema.parse({
    ...seriesView(row),
    planned_title: row.planned_title,
  });
}

function revisionView(row: RevisionRow): RecurrenceRevision {
  return recurrenceRevisionSchema.parse({
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    series_id: row.series_id,
    template_revision: row.template_revision,
    cadence: row.cadence,
    interval: row.interval,
    weekday: row.weekday,
    month_day: row.month_day,
    start_local_date: row.start_local_date,
    end_local_date: row.end_local_date,
    timezone: row.timezone,
    due_date_offset_days: row.due_date_offset_days,
    planned: recurrencePlannedSchema.parse(row.planned),
    created_by_id: row.created_by_id,
  });
}

function scheduleOf(revision: RecurrenceRevision): RecurrenceSchedule {
  return {
    cadence: revision.cadence,
    interval: revision.interval,
    weekday: revision.weekday,
    month_day: revision.month_day,
    start_local_date: revision.start_local_date,
    end_local_date: revision.end_local_date,
    due_date_offset_days: revision.due_date_offset_days,
  };
}

function scheduleOfCreate(input: RecurrenceCreate): RecurrenceSchedule {
  return {
    cadence: input.cadence,
    interval: input.interval,
    weekday: input.weekday ?? null,
    month_day: input.month_day ?? null,
    start_local_date: input.start_local_date,
    end_local_date: input.end_local_date ?? null,
    due_date_offset_days: input.due_date_offset_days,
  };
}

/** A series command must come from a live authenticated human session. */
function requireSession(actor: Actor): void {
  if (actor.proof.kind !== 'session') throw new DomainError('forbidden');
}

function normalizeCreate(input: RecurrenceCreate): RecurrenceCreate {
  input.project_id = uuid(input.project_id);
  if (input.planned.assignee_id !== null)
    input.planned.assignee_id = uuid(input.planned.assignee_id);
  return input;
}

function normalizeCommand(
  input: RecurrenceSeriesCommand,
): RecurrenceSeriesCommand {
  input.project_id = uuid(input.project_id);
  input.series_id = uuid(input.series_id);
  return input;
}

async function loadProject(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<ProjectRow | null> {
  const found = await client.query<ProjectRow>(
    `SELECT ${COLUMNS} FROM public.projects AS p
    WHERE p.workspace_id = $1 AND p.id = $2`,
    [workspaceId, projectId],
  );
  return found.rows[0] ?? null;
}

async function loadSeriesForUpdate(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  seriesId: string,
): Promise<SeriesRow | null> {
  const found = await client.query<SeriesRow>(
    `SELECT ${SERIES_COLUMNS} FROM public.task_series
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3
    FOR UPDATE`,
    [workspaceId, projectId, seriesId],
  );
  return found.rows[0] ?? null;
}

async function loadRevision(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  seriesId: string,
  templateRevision: number,
): Promise<RecurrenceRevision | null> {
  const found = await client.query<RevisionRow>(
    `SELECT ${REVISION_COLUMNS} FROM public.task_series_revisions
    WHERE workspace_id=$1 AND project_id=$2 AND series_id=$3 AND template_revision=$4`,
    [workspaceId, projectId, seriesId, templateRevision],
  );
  const row = found.rows[0];
  return row === undefined ? null : revisionView(row);
}

async function insertRevision(
  client: PoolClient,
  draft: RevisionDraft,
): Promise<void> {
  const inserted = await client.query<{ template_revision: number }>(
    `INSERT INTO public.task_series_revisions
      (workspace_id, project_id, series_id, template_revision, cadence, interval,
       weekday, month_day, start_local_date, end_local_date, timezone,
       due_date_offset_days, planned, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12,$13::jsonb,$14)
     RETURNING template_revision`,
    [
      draft.workspaceId,
      draft.projectId,
      draft.seriesId,
      draft.templateRevision,
      draft.cadence,
      draft.interval,
      draft.weekday,
      draft.month_day,
      draft.start_local_date,
      draft.end_local_date,
      draft.timezone,
      draft.due_date_offset_days,
      JSON.stringify(draft.planned),
      draft.createdById,
    ],
  );
  if (inserted.rowCount !== 1) throw new DomainError('service_unavailable');
}

function draftFromCreate(
  workspaceId: string,
  input: RecurrenceCreate,
  seriesId: string,
  templateRevision: number,
  createdById: string,
): RevisionDraft {
  return {
    workspaceId,
    projectId: input.project_id,
    seriesId,
    templateRevision,
    cadence: input.cadence,
    interval: input.interval,
    weekday: input.weekday ?? null,
    month_day: input.month_day ?? null,
    start_local_date: input.start_local_date,
    end_local_date: input.end_local_date ?? null,
    timezone: input.timezone,
    due_date_offset_days: input.due_date_offset_days,
    planned: input.planned,
    createdById,
  };
}

/**
 * Merge an optional patch over the current immutable revision and revalidate
 * the resulting schedule as a whole. The candidate is parsed as a fresh
 * creation so the cadence shape and the inclusive end are checked together.
 */
function mergedCreate(
  current: RecurrenceRevision,
  patch: RecurrenceEdit,
): RecurrenceCreate {
  const weekday = patch.weekday !== undefined ? patch.weekday : current.weekday;
  const monthDay =
    patch.month_day !== undefined ? patch.month_day : current.month_day;
  const endDate =
    patch.end_local_date !== undefined
      ? patch.end_local_date
      : current.end_local_date;
  return parsed(recurrenceCreateSchema, {
    project_id: current.project_id,
    cadence: patch.cadence ?? current.cadence,
    interval: patch.interval ?? current.interval,
    ...(weekday === null ? {} : { weekday }),
    ...(monthDay === null ? {} : { month_day: monthDay }),
    start_local_date: patch.start_local_date ?? current.start_local_date,
    ...(endDate === null ? {} : { end_local_date: endDate }),
    timezone: patch.timezone ?? current.timezone,
    due_date_offset_days:
      patch.due_date_offset_days ?? current.due_date_offset_days,
    planned: { ...current.planned, ...(patch.planned ?? {}) },
  });
}

/** The furthest local date already resolved: last occurrence or skip watermark. */
async function resolvedThrough(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  seriesId: string,
  series: SeriesRow,
): Promise<RecurrenceLocalDate | null> {
  const found = await client.query<{ max: string | null }>(
    `SELECT MAX(local_date)::text AS max FROM public.recurrence_occurrences
    WHERE workspace_id=$1 AND project_id=$2 AND series_id=$3`,
    [workspaceId, projectId, seriesId],
  );
  const last = found.rows[0]?.max ?? null;
  const skipped = series.skipped_through_local_date;
  if (last === null) return skipped;
  if (skipped === null) return last;
  return last >= skipped ? last : skipped;
}

function scheduledTaskInput(
  revision: RecurrenceRevision,
  localDate: RecurrenceLocalDate,
): TaskCreate {
  return {
    project_id: revision.project_id,
    title: revision.planned.title,
    description: revision.planned.description,
    acceptance_criteria: revision.planned.acceptance_criteria,
    assignee_id: revision.planned.assignee_id,
    pull_enabled: revision.planned.pull_enabled,
    priority: revision.planned.priority,
    due_date: recurrenceDueDate(localDate, revision.due_date_offset_days),
    label_ids: [],
  };
}

/** Create a series, its first revision and its cursor in one transaction. */
export async function createRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceCreate,
): Promise<WriteResult<RecurrenceSeries>> {
  const actor = actorInput(supplied);
  requireSession(actor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = normalizeCreate(parsed(recurrenceCreateSchema, suppliedInput));
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      writable(selected);
      return idempotent(
        client,
        current,
        input.project_id,
        'recurrence.create',
        key,
        input,
        201,
        recurrenceSeriesSchema,
        async () => {
          const schedule = scheduleOfCreate(input);
          const first = recurrenceOccurrenceAt(schedule, 0);
          if (first === null) throw new DomainError('validation_failed');
          const created = await client.query<SeriesRow>(
            `INSERT INTO public.task_series (workspace_id, project_id, state)
          VALUES ($1,$2,'active')
          RETURNING ${SERIES_COLUMNS}`,
            [current.workspaceId, input.project_id],
          );
          const series = created.rows[0];
          if (series === undefined)
            throw new DomainError('service_unavailable');
          await insertRevision(
            client,
            draftFromCreate(
              current.workspaceId,
              input,
              series.id,
              1,
              current.principalId,
            ),
          );
          // The series only becomes scheduler-visible when the pointer and the
          // first resolved slot are set; the staged null revision is local to
          // this transaction.
          const advanced = await client.query<SeriesRow>(
            `UPDATE public.task_series
          SET current_revision = 1, next_local_date = $1::date, version = version + 1
          WHERE workspace_id=$2 AND project_id=$3 AND id=$4 AND current_revision IS NULL
          RETURNING ${SERIES_COLUMNS}`,
            [first, current.workspaceId, input.project_id, series.id],
          );
          const row = advanced.rows[0];
          if (row === undefined) throw new DomainError('service_unavailable');
          return seriesView(row);
        },
      );
    },
  );
}

/** A bounded project series listing with its exact keyset continuation. */
export async function listRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedInput: RecurrenceList,
): Promise<RecurrenceSeriesListResponse> {
  const actor = actorInput(supplied);
  const input = parsed(recurrenceListSchema, suppliedInput);
  input.project_id = uuid(input.project_id);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      await authorizedProject(client, current, owner, input.project_id, 'read');
      // The project and principal are part of the page scope, so a cursor
      // minted for another project or principal is a typed validation failure
      // rather than a different page.
      const bound = fingerprint(
        current,
        input.project_id,
        'recurrence.series',
        null,
      );
      const selected = decodeCursor(input.cursor, bound, 'time');
      if (selected !== null && !('at' in selected))
        throw new DomainError('validation_failed');
      const found = await client.query<SeriesPageRow>(
        `SELECT ${SERIES_PAGE_COLUMNS} ${SERIES_PAGE_FROM}
      WHERE s.workspace_id=$1 AND s.project_id=$2
        AND ($3::timestamptz IS NULL OR (s.created_at,s.id)<($3,$4::uuid))
      ORDER BY s.created_at DESC,s.id DESC LIMIT $5`,
        [
          current.workspaceId,
          input.project_id,
          selected?.at ?? null,
          selected?.id ?? null,
          input.limit + 1,
        ],
      );
      const page = found.rows.slice(0, input.limit);
      const last = page.at(-1);
      return {
        series: page.map(seriesListView),
        returned: page.length,
        next_cursor:
          found.rows.length > input.limit && last !== undefined
            ? encode({ f: bound, at: last.cursor_created_at, id: last.id })
            : null,
      };
    },
  );
}

/** One exact series with its actual current immutable revision. */
export async function getRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedInput: RecurrenceSeriesRef,
): Promise<RecurrenceSeriesDetail> {
  const actor = actorInput(supplied);
  const input = parsed(recurrenceSeriesRefSchema, suppliedInput);
  input.project_id = uuid(input.project_id);
  input.series_id = uuid(input.series_id);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      await authorizedProject(client, current, owner, input.project_id, 'read');
      const found = await client.query<SeriesRow>(
        `SELECT ${SERIES_COLUMNS} FROM public.task_series
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
        [current.workspaceId, input.project_id, input.series_id],
      );
      const row = found.rows[0];
      if (row === undefined) throw new DomainError('not_found');
      if (row.current_revision === null)
        throw new DomainError('service_unavailable');
      const revision = await loadRevision(
        client,
        current.workspaceId,
        input.project_id,
        input.series_id,
        row.current_revision,
      );
      if (revision === null) throw new DomainError('not_found');
      return { series: seriesView(row), revision };
    },
  );
}

/** A bounded preview of the next occurrence local dates of one series. */
export async function previewRecurrence(
  pool: Pool,
  supplied: Actor,
  suppliedInput: RecurrencePreview,
): Promise<RecurrencePreviewResult> {
  const actor = actorInput(supplied);
  const input = parsed(recurrencePreviewSchema, suppliedInput);
  input.project_id = uuid(input.project_id);
  input.series_id = uuid(input.series_id);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      await authorizedProject(client, current, owner, input.project_id, 'read');
      const found = await client.query<SeriesRow>(
        `SELECT ${SERIES_COLUMNS} FROM public.task_series
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
        [current.workspaceId, input.project_id, input.series_id],
      );
      const series = found.rows[0];
      if (series === undefined) throw new DomainError('not_found');
      if (series.current_revision === null)
        throw new DomainError('service_unavailable');
      const revision = await loadRevision(
        client,
        current.workspaceId,
        input.project_id,
        input.series_id,
        series.current_revision,
      );
      if (revision === null) throw new DomainError('not_found');
      const schedule = scheduleOf(revision);
      const localDates: RecurrenceLocalDate[] = [];
      let cursor = series.next_local_date;
      while (cursor !== null && localDates.length < input.limit) {
        localDates.push(cursor);
        cursor = nextRecurrenceOccurrence(schedule, cursor);
      }
      return {
        series_id: input.series_id,
        project_id: input.project_id,
        local_dates: localDates,
      };
    },
  );
}

/** A prospective edit: append the next revision and advance the cursor. */
export async function editRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceEdit,
): Promise<WriteResult<RecurrenceSeries>> {
  const actor = actorInput(supplied);
  requireSession(actor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(recurrenceEditSchema, suppliedInput);
  input.project_id = uuid(input.project_id);
  input.series_id = uuid(input.series_id);
  if (
    input.planned?.assignee_id !== undefined &&
    input.planned.assignee_id !== null
  )
    input.planned.assignee_id = uuid(input.planned.assignee_id);
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      writable(selected);
      return idempotent(
        client,
        current,
        input.project_id,
        'recurrence.edit',
        key,
        input,
        200,
        recurrenceSeriesSchema,
        async () => {
          const series = await loadSeriesForUpdate(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
          );
          if (series === null) throw new DomainError('not_found');
          if (series.state === 'ended')
            throw new DomainError('invalid_transition');
          if (series.version !== input.version)
            throw new DomainError('conflict_stale_version');
          if (series.current_revision === null)
            throw new DomainError('service_unavailable');
          const currentRevision = await loadRevision(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
            series.current_revision,
          );
          if (currentRevision === null) throw new DomainError('not_found');
          // A revision parked by an authority loss is frozen: neither a normal
          // edit nor a bare regrant may undo the parked marker. Only a new
          // explicit scoped reauthorisation can clear it.
          if (
            await authorityParked(
              client,
              current.workspaceId,
              input.project_id,
              input.series_id,
              currentRevision.template_revision,
            )
          )
            throw new DomainError('forbidden');
          // The revision's authoriser stays the accountable principal for its
          // content: only that authenticated human may edit it. A different
          // current writer must explicitly reauthorise first and then edit as the
          // accountable authoriser.
          if (currentRevision.created_by_id !== current.principalId)
            throw new DomainError('forbidden');
          const merged = mergedCreate(currentRevision, input);
          const schedule = scheduleOfCreate(merged);
          // A paused series keeps its parked cursor: a normal edit must not
          // un-park it or silently reschedule materialisation.
          let next = series.next_local_date;
          if (series.state !== 'paused') {
            const resolved = await resolvedThrough(
              client,
              current.workspaceId,
              input.project_id,
              input.series_id,
              series,
            );
            next =
              resolved === null
                ? recurrenceOccurrenceAt(schedule, 0)
                : nextRecurrenceOccurrence(schedule, resolved);
          }
          const revisionNumber = currentRevision.template_revision + 1;
          if (revisionNumber > MAX_VERSION)
            throw new DomainError('service_unavailable');
          await insertRevision(
            client,
            draftFromCreate(
              current.workspaceId,
              merged,
              input.series_id,
              revisionNumber,
              current.principalId,
            ),
          );
          const updated = await client.query<SeriesRow>(
            `UPDATE public.task_series
          SET current_revision=$1, next_local_date=$2::date, version=version+1
          WHERE workspace_id=$3 AND project_id=$4 AND id=$5 AND version=$6
          RETURNING ${SERIES_COLUMNS}`,
            [
              revisionNumber,
              next,
              current.workspaceId,
              input.project_id,
              input.series_id,
              input.version,
            ],
          );
          const row = updated.rows[0];
          if (row === undefined)
            throw new DomainError('conflict_stale_version');
          return seriesView(row);
        },
      );
    },
  );
}

/** A state transition command, pinned to the exact series version. */
async function transitionRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceSeriesCommand,
  operation: string,
  from: readonly RecurrenceSeries['state'][],
  to: RecurrenceSeries['state'],
): Promise<WriteResult<RecurrenceSeries>> {
  const actor = actorInput(supplied);
  requireSession(actor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = normalizeCommand(
    parsed(recurrenceSeriesCommandSchema, suppliedInput),
  );
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      writable(selected);
      return idempotent(
        client,
        current,
        input.project_id,
        operation,
        key,
        input,
        200,
        recurrenceSeriesSchema,
        async () => {
          const series = await loadSeriesForUpdate(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
          );
          if (series === null) throw new DomainError('not_found');
          if (!from.includes(series.state))
            throw new DomainError('invalid_transition');
          if (series.version !== input.version)
            throw new DomainError('conflict_stale_version');
          if (series.current_revision === null)
            throw new DomainError('service_unavailable');
          const revision = await loadRevision(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
            series.current_revision,
          );
          if (revision === null) throw new DomainError('not_found');
          const updated = await client.query<SeriesRow>(
            `UPDATE public.task_series
          SET state=$1, next_local_date=$2, version=version+1
          WHERE workspace_id=$3 AND project_id=$4 AND id=$5 AND version=$6
          RETURNING ${SERIES_COLUMNS}`,
            [
              to,
              to === 'ended' ? null : series.next_local_date,
              current.workspaceId,
              input.project_id,
              input.series_id,
              input.version,
            ],
          );
          const row = updated.rows[0];
          if (row === undefined)
            throw new DomainError('conflict_stale_version');
          return seriesView(row);
        },
      );
    },
  );
}

/** Pause an active series: it becomes invisible to the pass. */
export const pauseRecurrenceSeries = (
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceSeriesCommand,
): Promise<WriteResult<RecurrenceSeries>> =>
  transitionRecurrenceSeries(
    pool,
    supplied,
    suppliedKey,
    suppliedInput,
    'recurrence.pause',
    ['active'],
    'paused',
  );

/**
 * Resume a paused series after rechecking the current write action. The cursor
 * is recomputed prospectively from the current database local date: the paused
 * gap is folded into the compact skip watermark so a slot from inside the
 * paused period is never materialised.
 */
export async function resumeRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceSeriesCommand,
): Promise<WriteResult<RecurrenceSeries>> {
  const actor = actorInput(supplied);
  requireSession(actor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = normalizeCommand(
    parsed(recurrenceSeriesCommandSchema, suppliedInput),
  );
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      writable(selected);
      return idempotent(
        client,
        current,
        input.project_id,
        'recurrence.resume',
        key,
        input,
        200,
        recurrenceSeriesSchema,
        async () => {
          const series = await loadSeriesForUpdate(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
          );
          if (series === null) throw new DomainError('not_found');
          if (series.state !== 'paused')
            throw new DomainError('invalid_transition');
          if (series.version !== input.version)
            throw new DomainError('conflict_stale_version');
          if (series.current_revision === null)
            throw new DomainError('service_unavailable');
          const revision = await loadRevision(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
            series.current_revision,
          );
          if (revision === null) throw new DomainError('not_found');
          // A revision parked by an authority loss stays parked even after a
          // bare regrant of the old role: only a new explicit scoped
          // reauthorisation (a new revision) may be resumed.
          if (
            await authorityParked(
              client,
              current.workspaceId,
              input.project_id,
              input.series_id,
              revision.template_revision,
            )
          )
            throw new DomainError('forbidden');
          // Never resume on a stale authorization: the current revision's
          // authoriser must still hold the in-project write action, otherwise the
          // parked series stays parked until an explicit reauthorisation.
          const authority = await recheckAuthority(
            client,
            current.workspaceId,
            input.project_id,
            revision.created_by_id,
          );
          if (authority !== null) throw new DomainError('forbidden');
          const now = await clientNow(client);
          const localToday = reminderLocalDate(now, revision.timezone);
          const resolved = await resolvedThrough(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
            series,
          );
          const { next, skippedThrough } = prospectiveCursor(
            scheduleOf(revision),
            maxLocalDate(localToday, resolved),
            resolved,
          );
          const updated = await client.query<SeriesRow>(
            `UPDATE public.task_series
          SET state='active', next_local_date=$1::date,
              skipped_through_local_date=$2::date, version=version+1
          WHERE workspace_id=$3 AND project_id=$4 AND id=$5 AND version=$6
          RETURNING ${SERIES_COLUMNS}`,
            [
              next,
              skippedThrough,
              current.workspaceId,
              input.project_id,
              input.series_id,
              input.version,
            ],
          );
          const row = updated.rows[0];
          if (row === undefined)
            throw new DomainError('conflict_stale_version');
          return seriesView(row);
        },
      );
    },
  );
}

/** End a series permanently; it never reactivates implicitly. */
export const endRecurrenceSeries = (
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceSeriesCommand,
): Promise<WriteResult<RecurrenceSeries>> =>
  transitionRecurrenceSeries(
    pool,
    supplied,
    suppliedKey,
    suppliedInput,
    'recurrence.end',
    ['active', 'paused'],
    'ended',
  );

/**
 * Explicitly re-stake authority: append an identical revision authored by the
 * current permitted human. Revisions are immutable, so this is the only way a
 * series recovers after its authoriser loses the in-project write action.
 */
export async function reauthorizeRecurrenceSeries(
  pool: Pool,
  supplied: Actor,
  suppliedKey: string,
  suppliedInput: RecurrenceSeriesCommand,
): Promise<WriteResult<RecurrenceSeries>> {
  const actor = actorInput(supplied);
  requireSession(actor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = normalizeCommand(
    parsed(recurrenceSeriesCommandSchema, suppliedInput),
  );
  await purgeExpired(pool);
  return asActor(
    pool,
    actor,
    input.project_id,
    async (client, current, owner) => {
      const selected = await authorizedProject(
        client,
        current,
        owner,
        input.project_id,
        'write',
        false,
        'task.create',
      );
      writable(selected);
      return idempotent(
        client,
        current,
        input.project_id,
        'recurrence.reauthorize',
        key,
        input,
        200,
        recurrenceSeriesSchema,
        async () => {
          const series = await loadSeriesForUpdate(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
          );
          if (series === null) throw new DomainError('not_found');
          if (series.state === 'ended')
            throw new DomainError('invalid_transition');
          if (series.version !== input.version)
            throw new DomainError('conflict_stale_version');
          if (series.current_revision === null)
            throw new DomainError('service_unavailable');
          const currentRevision = await loadRevision(
            client,
            current.workspaceId,
            input.project_id,
            input.series_id,
            series.current_revision,
          );
          if (currentRevision === null) throw new DomainError('not_found');
          const revisionNumber = currentRevision.template_revision + 1;
          if (revisionNumber > MAX_VERSION)
            throw new DomainError('service_unavailable');
          await insertRevision(
            client,
            draftFromCreate(
              current.workspaceId,
              {
                project_id: currentRevision.project_id,
                cadence: currentRevision.cadence,
                interval: currentRevision.interval,
                ...(currentRevision.weekday === null
                  ? {}
                  : { weekday: currentRevision.weekday }),
                ...(currentRevision.month_day === null
                  ? {}
                  : { month_day: currentRevision.month_day }),
                start_local_date: currentRevision.start_local_date,
                ...(currentRevision.end_local_date === null
                  ? {}
                  : { end_local_date: currentRevision.end_local_date }),
                timezone: currentRevision.timezone,
                due_date_offset_days: currentRevision.due_date_offset_days,
                planned: currentRevision.planned,
              },
              input.series_id,
              revisionNumber,
              current.principalId,
            ),
          );
          // Reauthorisation only re-stakes the accountable principal; it
          // preserves the series state and cursor. A paused (including an
          // authority-parked) series is reactivated only by an explicit resume.
          const updated = await client.query<SeriesRow>(
            `UPDATE public.task_series
          SET current_revision=$1, version=version+1
          WHERE workspace_id=$2 AND project_id=$3 AND id=$4 AND version=$5
          RETURNING ${SERIES_COLUMNS}`,
            [
              revisionNumber,
              current.workspaceId,
              input.project_id,
              input.series_id,
              input.version,
            ],
          );
          const row = updated.rows[0];
          if (row === undefined)
            throw new DomainError('conflict_stale_version');
          return seriesView(row);
        },
      );
    },
  );
}

/** Read the database server clock inside an open transaction. */
async function clientNow(client: PoolClient): Promise<Date> {
  const found = await client.query<{ now: string }>(
    'SELECT clock_timestamp() AS now',
  );
  const value = found.rows[0]?.now;
  if (value === undefined) throw new DomainError('service_unavailable');
  return new Date(value);
}

function maxNullableDate(
  left: RecurrenceLocalDate | null,
  right: RecurrenceLocalDate | null,
): RecurrenceLocalDate | null {
  if (left === null) return right;
  if (right === null) return left;
  return left >= right ? left : right;
}

function maxLocalDate(
  left: RecurrenceLocalDate,
  right: RecurrenceLocalDate | null,
): RecurrenceLocalDate {
  return right === null || left >= right ? left : right;
}

/**
 * Recompute a series cursor prospectively from `floor` (normally the current
 * local date, or the last resolved date when that is later). The next slot is
 * the first one strictly after the floor and the compact skip watermark covers
 * every earlier slot, so a long pause folds the whole gap into one watermark
 * instead of materialising a slot from inside the paused period.
 */
function prospectiveCursor(
  schedule: RecurrenceSchedule,
  floor: RecurrenceLocalDate,
  resolved: RecurrenceLocalDate | null,
): {
  next: RecurrenceLocalDate | null;
  skippedThrough: RecurrenceLocalDate | null;
} {
  const next = nextRecurrenceOccurrence(schedule, floor);
  const skipped =
    next === null
      ? latestRecurrenceOccurrenceOnOrBefore(schedule, floor)
      : previousRecurrenceOccurrence(schedule, next);
  return { next, skippedThrough: maxNullableDate(skipped, resolved) };
}

/**
 * True when the exact current revision was durably parked by an authority
 * loss. The marker is bound to the workspace, project, series and revision, so
 * a bare regrant of the same role cannot clear it and a reauthorisation (which
 * appends a new revision) is the only way past it.
 */
async function authorityParked(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  seriesId: string,
  revision: number,
): Promise<boolean> {
  const found = await client.query<{ parked: string }>(
    `SELECT 1::text AS parked FROM public.activity_log
    WHERE workspace_id=$1 AND event='${AUTHORITY_LOST_EVENT}'
      AND metadata->>'project_id'=$2::text
      AND subject_id=$3 AND metadata->>'series_revision'=$4::text
    LIMIT 1`,
    [workspaceId, projectId, seriesId, String(revision)],
  );
  return found.rows.length > 0;
}

/**
 * Park a series whose authoriser lost the current project write action. The
 * series becomes paused with no scheduled next date, and a private
 * system-attributed marker is bound to the exact parked revision, so a later
 * regrant of the same role cannot implicitly resume materialisation: only an
 * explicit reauthorisation (a new revision) followed by a resume reactivates
 * it. Returns true only when this call performed the park.
 */
async function parkSeries(
  client: PoolClient,
  cursor: RecurrencePassCursor,
  revision: number,
  authorizerId: string,
): Promise<boolean> {
  const parked = await client.query(
    `UPDATE public.task_series
    SET state='paused', next_local_date=NULL, version=version+1
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3
      AND current_revision=$4 AND state='active'`,
    [cursor.workspace_id, cursor.project_id, cursor.series_id, revision],
  );
  if ((parked.rowCount ?? 0) !== 1) return false;
  await client.query(
    `INSERT INTO public.activity_log(workspace_id,actor_id,event,subject_id,metadata)
    VALUES ($1,NULL,$2,$3,$4::jsonb)`,
    [
      cursor.workspace_id,
      AUTHORITY_LOST_EVENT,
      cursor.series_id,
      JSON.stringify({
        project_id: cursor.project_id,
        series_revision: revision,
        authorizer_id: authorizerId,
      }),
    ],
  );
  return true;
}

/**
 * Park a series that arrived through a project restore. The import inserts it
 * already paused (never active), so this only records the private
 * revision-bound marker: a bare resume can never reactivate imported history,
 * and only an explicit local reauthorisation (a fresh revision) followed by a
 * separate resume can. Idempotent, and never derived from bundle data alone —
 * the caller supplies the importing principal as the local authorizer.
 */
export async function parkImportedRecurrenceSeries(
  client: PoolClient,
  args: {
    workspaceId: string;
    projectId: string;
    seriesId: string;
    revision: number;
    authorizerId: string;
  },
): Promise<void> {
  if (
    await authorityParked(
      client,
      args.workspaceId,
      args.projectId,
      args.seriesId,
      args.revision,
    )
  )
    return;
  await client.query(
    `INSERT INTO public.activity_log(workspace_id,actor_id,event,subject_id,metadata)
    VALUES ($1,NULL,$2,$3,$4::jsonb)`,
    [
      args.workspaceId,
      AUTHORITY_LOST_EVENT,
      args.seriesId,
      JSON.stringify({
        project_id: args.projectId,
        series_revision: args.revision,
        authorizer_id: args.authorizerId,
      }),
    ],
  );
}

async function serverNow(pool: Pool): Promise<Date> {
  const found = await pool.query<{ now: string }>(
    'SELECT clock_timestamp() AS now',
  );
  const value = found.rows[0]?.now;
  if (value === undefined) throw new DomainError('service_unavailable');
  return new Date(value);
}

/**
 * Recheck the durable authorisation of one revision's authoriser under the
 * project lock: an active human principal with a live in-project write action.
 * No credential or session is minted; an ordinary logout is irrelevant, while
 * a deactivated principal or a revoked write grant blocks the series.
 */
async function recheckAuthority(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  principalId: string,
): Promise<RecurrenceBlockReason | null> {
  const principal = await client.query<{ kind: string; status: string }>(
    `SELECT kind, status FROM public.principals
    WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
    [workspaceId, principalId],
  );
  const row = principal.rows[0];
  if (row === undefined || row.kind !== 'human' || row.status !== 'active')
    return 'authority_lost';
  const membership = await client.query<{ role: string }>(
    `SELECT role FROM public.memberships
    WHERE workspace_id=$1 AND principal_id=$2 FOR SHARE`,
    [workspaceId, principalId],
  );
  const role = membership.rows[0]?.role;
  if (role !== 'owner' && role !== 'member') return 'authority_lost';
  if (role === 'owner') return null;
  const access = await client.query<{ level: string }>(
    `SELECT level FROM public.project_access
    WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3 FOR SHARE`,
    [workspaceId, projectId, principalId],
  );
  return access.rows[0]?.level === 'write' ? null : 'authority_lost';
}

function blockReason(error: unknown): RecurrenceBlockReason | null {
  if (!(error instanceof DomainError)) return null;
  switch (error.code) {
    case 'validation_failed':
      return 'assignee_ineligible';
    case 'project_archived':
      return 'project_unavailable';
    case 'not_found':
      return 'revision_missing';
    case 'conflict_stale_version':
      return 'revision_stale';
    default:
      return null;
  }
}

function clampLimit(value: number | undefined, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 1)
    return max;
  return Math.min(value, max);
}

type SeriesOutcome = 'materialised' | 'skipped' | RecurrenceBlockReason;

/**
 * Run one series under the project lock. Every check is made against freshly
 * loaded rows: the series scope, the active project, the exact loaded
 * immutable revision, the current authoriser and the current write action.
 * The task insert, the same-scope occurrence link and the cursor update commit
 * together or not at all.
 */
async function runSeries(
  pool: Pool,
  cursor: RecurrencePassCursor,
  now: Date,
): Promise<SeriesOutcome> {
  try {
    return await transaction(pool, async (client) => {
      await lockProject(client, cursor.project_id);
      const project = await loadProject(
        client,
        cursor.workspace_id,
        cursor.project_id,
      );
      if (project === null || project.status !== 'active')
        return 'project_unavailable' as const;
      const series = await loadSeriesForUpdate(
        client,
        cursor.workspace_id,
        cursor.project_id,
        cursor.series_id,
      );
      if (series === null) return 'revision_missing' as const;
      if (
        series.state !== 'active' ||
        series.current_revision === null ||
        series.next_local_date === null
      )
        return 'skipped' as const;
      const revision = await loadRevision(
        client,
        cursor.workspace_id,
        cursor.project_id,
        cursor.series_id,
        series.current_revision,
      );
      if (revision === null) return 'revision_missing' as const;
      const authority = await recheckAuthority(
        client,
        cursor.workspace_id,
        cursor.project_id,
        revision.created_by_id,
      );
      if (authority !== null) {
        // Durable park: a later regrant of the same role must not implicitly
        // resume materialisation. The marker is bound to this exact revision,
        // so only an explicit reauthorisation (a new revision) followed by a
        // resume reactivates the series.
        await parkSeries(
          client,
          cursor,
          revision.template_revision,
          revision.created_by_id,
        );
        return authority;
      }
      const schedule = scheduleOf(revision);
      const localToday = reminderLocalDate(now, revision.timezone);
      const latest = latestRecurrenceOccurrenceOnOrBefore(schedule, localToday);
      if (latest === null || latest < series.next_local_date)
        return 'skipped' as const;
      // Write path: any failure must roll the whole transaction back, so no
      // task, counter, outbox row or occurrence link survives a failed cursor
      // compare-and-swap. Classification happens only after the rollback.
      const task = await insertScheduledTask(
        client,
        {
          workspaceId: cursor.workspace_id,
          principalId: revision.created_by_id,
        },
        project,
        scheduledTaskInput(revision, latest),
        { seriesId: series.id, revision: revision.template_revision },
      );
      await client.query(
        `INSERT INTO public.recurrence_occurrences
          (workspace_id, project_id, series_id, local_date, series_revision, task_id)
        VALUES ($1,$2,$3,$4::date,$5,$6)`,
        [
          cursor.workspace_id,
          cursor.project_id,
          series.id,
          latest,
          revision.template_revision,
          task.id,
        ],
      );
      const previous = previousRecurrenceOccurrence(schedule, latest);
      const skippedThrough =
        previous !== null && previous >= series.next_local_date
          ? previous
          : series.skipped_through_local_date;
      const next = nextRecurrenceOccurrence(schedule, latest);
      const updated = await client.query<SeriesRow>(
        `UPDATE public.task_series
        SET next_local_date=$1::date, skipped_through_local_date=$2::date, version=version+1
        WHERE workspace_id=$3 AND project_id=$4 AND id=$5 AND current_revision=$6
        RETURNING ${SERIES_COLUMNS}`,
        [
          next,
          skippedThrough,
          cursor.workspace_id,
          cursor.project_id,
          series.id,
          series.current_revision,
        ],
      );
      if (updated.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      return 'materialised' as const;
    });
  } catch (error) {
    const reason = blockReason(error);
    if (reason === null) throw error;
    return reason;
  }
}

/**
 * A single bounded materialisation pass over active series. Series are visited
 * in a stable positional keyset, at most one task is materialised per series
 * for the latest eligible local date, and older missed dates advance a compact
 * skip watermark instead of producing a row per day. The pass aborts between
 * transactions when the signal is aborted or a limit is reached.
 */
export async function runRecurrencePass(
  pool: Pool,
  options: RecurrencePassOptions = {},
): Promise<RecurrencePassResult> {
  const now = options.now ?? (await serverNow(pool));
  const limits = {
    visited: clampLimit(
      options.limits?.visited,
      RECURRENCE_PASS_LIMITS.visited,
    ),
    materialised: clampLimit(
      options.limits?.materialised,
      RECURRENCE_PASS_LIMITS.materialised,
    ),
  };
  const aborted = (): boolean => options.signal?.aborted === true;
  const result: RecurrencePassResult = {
    now: now.toISOString(),
    visited: 0,
    materialised: 0,
    skipped: 0,
    blocked: 0,
    blocked_reasons: {},
    cursor: options.cursor ?? null,
  };
  if (aborted()) return result;

  const rows = await pool.query<RecurrencePassCursor>(
    `SELECT workspace_id, project_id, id AS series_id
    FROM public.task_series
    WHERE state='active' AND current_revision IS NOT NULL AND next_local_date IS NOT NULL
      AND (workspace_id, project_id, id) > ($1::uuid, $2::uuid, $3::uuid)
    ORDER BY workspace_id, project_id, id
    LIMIT $4`,
    [
      options.cursor?.workspace_id ?? ZERO_UUID,
      options.cursor?.project_id ?? ZERO_UUID,
      options.cursor?.series_id ?? ZERO_UUID,
      limits.visited,
    ],
  );

  let processed = 0;
  let stoppedEarly = false;
  for (let index = 0; index < rows.rows.length; index += 1) {
    const row = rows.rows[index];
    if (row === undefined) break;
    if (aborted()) {
      stoppedEarly = index < rows.rows.length;
      break;
    }
    processed = index + 1;
    result.cursor = row;
    result.visited += 1;
    const outcome = await runSeries(pool, row, now);
    if (outcome === 'materialised') {
      result.materialised += 1;
    } else if (outcome === 'skipped') {
      result.skipped += 1;
    } else {
      result.blocked += 1;
      result.blocked_reasons[outcome] =
        (result.blocked_reasons[outcome] ?? 0) + 1;
    }
    if (result.materialised >= limits.materialised) {
      stoppedEarly = processed < rows.rows.length;
      break;
    }
  }

  // Keep the cursor at the last visited series whenever unvisited entries
  // remain (an early materialised-cap stop, an abort, or a full page), and
  // clear it only when the page was fully consumed and no more rows exist.
  if (!stoppedEarly && processed < limits.visited) result.cursor = null;
  return result;
}
