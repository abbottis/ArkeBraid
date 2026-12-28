import type { PoolClient } from 'pg';
import type {
  ExportRecurrenceOccurrence,
  ExportRecurrenceSeries,
  ExportRecurrenceSeriesRevision,
  ProjectExportBundle,
  ProjectImportV6Counts,
  RecurrencePlanned,
} from '@arkebraid/contracts';
import { DomainError } from './context.js';
import {
  exportRecurrenceSeriesRevision,
  type ExportRecurrenceOccurrenceRow,
  type ExportRecurrenceSeriesRevisionRow,
  type ExportRecurrenceSeriesRow,
} from './portability-export.js';
import { canonicalInstant } from './portability-decisions.js';
import {
  latestRecurrenceOccurrenceOnOrBefore,
  type RecurrenceSchedule,
} from './recurrence-calendar.js';
import { parkImportedRecurrenceSeries } from './recurrence.js';

/**
 * V6 recurrence graph: immutable series, their append-only revisions and the
 * materialised occurrence links, transferred with origin attribution.
 *
 * A restored non-ended series is inserted already paused with no scheduled
 * next date and a private, revision-bound park marker written by the local
 * importer; ended series stay ended. Bundle data never mints a live authority
 * marker, and a bare resume can never reactivate imported history: only an
 * explicit local reauthorisation followed by a separate resume can.
 *
 * Local attribution is kept distinct from origin provenance. A restored
 * revision records the importing principal as its local author and the local
 * import instant as its local creation time, while the source author and
 * source instant are stored verbatim even when the source principal is unknown
 * locally. Repeat comparison therefore uses immutable origin content plus the
 * resolved planned payload, never the current importer's identity.
 *
 * Every row is planned and compared before the first write, so a dry run
 * reports the same additions and a conflicting target graph fails closed with
 * no partial apply. Mutable runtime cursors (`state`, `next_local_date`,
 * `skipped_through_local_date`) are never compared, so a repeated import and a
 * self-merge leave the live pointer, cursor and authority alone.
 */

export interface RecurrenceGraphArgs {
  client: PoolClient;
  workspaceId: string;
  projectId: string;
  bundle:
    | Extract<ProjectExportBundle, { schema_version: 6 }>
    | Extract<ProjectExportBundle, { schema_version: 7 }>
    | Extract<ProjectExportBundle, { schema_version: 8 }>;
  write: boolean;
  map: {
    required(id: string): string;
    optional(id: string | null): string | null;
  };
  detId: (kind: string, oldId: string) => string;
  taskIdOf: Map<string, string>;
  numberMappedTaskIds: Set<string>;
  /**
   * The current importing principal. It is the local author of every restored
   * revision and the local authorizer recorded by the park marker; it is never
   * taken from the bundle.
   */
  authorizerId: string;
  created: ProjectImportV6Counts;
  skipped: ProjectImportV6Counts;
}

interface PlannedSeries {
  id: string;
  entry: ExportRecurrenceSeries;
}

interface PlannedRevision {
  seriesId: string;
  entry: ExportRecurrenceSeriesRevision;
  planned: RecurrencePlanned;
}

interface PlannedOccurrence {
  seriesId: string;
  taskId: string;
  entry: ExportRecurrenceOccurrence;
}

function sameInstant(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  return canonicalInstant(left) === canonicalInstant(right);
}

function originState(
  entry: ExportRecurrenceSeries,
): 'active' | 'paused' | 'ended' {
  return entry.source_state ?? entry.state;
}

/**
 * The planned snapshot carried by a restored revision follows the same safe
 * target participant resolution as every other imported actor reference: an
 * assignee that does not exist in the target workspace is cleared and warned
 * about, so a later local reauthorisation can never silently revive a foreign
 * assignee. The resolved payload is what both the dry run and the apply use,
 * and therefore what repeat comparison checks.
 */
function resolvedPlanned(
  entry: ExportRecurrenceSeriesRevision,
  map: RecurrenceGraphArgs['map'],
): RecurrencePlanned {
  const assignee = entry.planned.assignee_id;
  return {
    ...entry.planned,
    assignee_id: assignee === null ? null : map.optional(assignee),
  };
}

/** True when `localDate` is a real slot of the addressed immutable revision. */
function isOccurrenceSlot(
  revision: ExportRecurrenceSeriesRevision,
  localDate: string,
): boolean {
  const schedule: RecurrenceSchedule = {
    cadence: revision.cadence,
    interval: revision.interval,
    weekday: revision.weekday,
    month_day: revision.month_day,
    start_local_date: revision.start_local_date,
    end_local_date: revision.end_local_date,
    due_date_offset_days: revision.due_date_offset_days,
  };
  return (
    latestRecurrenceOccurrenceOnOrBefore(schedule, localDate) === localDate
  );
}

function samePlanned(
  left: RecurrencePlanned,
  right: RecurrencePlanned,
): boolean {
  return (
    left.title === right.title &&
    left.description === right.description &&
    left.acceptance_criteria === right.acceptance_criteria &&
    left.priority === right.priority &&
    left.assignee_id === right.assignee_id &&
    left.pull_enabled === right.pull_enabled
  );
}

function sameRevisionContent(
  left: ExportRecurrenceSeriesRevision,
  right: ExportRecurrenceSeriesRevision,
): boolean {
  /**
   * `series_id` is deliberately absent: a revision is matched through the
   * resolved series id (the lookup key), and the source id is a mapping
   * artifact, so comparing it would make a deterministic remap conflict with
   * itself on every repeat import.
   */
  return (
    left.template_revision === right.template_revision &&
    left.cadence === right.cadence &&
    left.interval === right.interval &&
    left.weekday === right.weekday &&
    left.month_day === right.month_day &&
    left.start_local_date === right.start_local_date &&
    left.end_local_date === right.end_local_date &&
    left.timezone === right.timezone &&
    left.due_date_offset_days === right.due_date_offset_days &&
    samePlanned(left.planned, right.planned)
  );
}

/**
 * A stored series that was itself restored keeps its local identity and the
 * park state written on import, so it is compared by origin content only: the
 * origin lifecycle, the origin instant and the current revision ordinal. A
 * native stored series is compared by its own identity and instant. The
 * mutable runtime cursor is deliberately never compared, so a self-merge after
 * the local scheduler advanced cannot spuriously conflict.
 */
function recurrenceSeriesMatches(
  stored: ExportRecurrenceSeriesRow,
  entry: ExportRecurrenceSeries,
): boolean {
  if (stored.restored) {
    return (
      stored.source_state === originState(entry) &&
      stored.current_revision === entry.current_revision &&
      sameInstant(
        stored.source_created_at_iso ?? stored.created_at_iso,
        entry.created_at,
      )
    );
  }
  return (
    stored.source_state === null &&
    stored.current_revision === entry.current_revision &&
    sameInstant(stored.created_at_iso, entry.created_at)
  );
}

function recurrenceRevisionMatches(
  stored: ExportRecurrenceSeriesRevisionRow,
  entry: ExportRecurrenceSeriesRevision,
  resolved: RecurrencePlanned,
): boolean {
  const entryWithResolved: ExportRecurrenceSeriesRevision = {
    ...entry,
    planned: resolved,
  };
  if (stored.restored) {
    return (
      sameRevisionContent(
        exportRecurrenceSeriesRevision(stored),
        entryWithResolved,
      ) &&
      stored.source_created_by_id === entry.created_by_id &&
      sameInstant(
        stored.source_created_at_iso ?? stored.created_at_iso,
        entry.created_at,
      )
    );
  }
  const native: ExportRecurrenceSeriesRevision = {
    ...exportRecurrenceSeriesRevision(stored),
    restored: false,
  };
  return sameRevisionContent(native, entryWithResolved);
}

function sameOccurrenceExport(
  stored: ExportRecurrenceOccurrenceRow,
  entry: ExportRecurrenceOccurrence,
  resolvedSeriesId: string,
  mappedTask: string,
): boolean {
  return (
    stored.series_id === resolvedSeriesId &&
    stored.local_date === entry.local_date &&
    stored.series_revision === entry.series_revision &&
    stored.task_id === mappedTask &&
    sameInstant(stored.created_at_iso, entry.created_at)
  );
}

export async function importRecurrenceGraph(
  args: RecurrenceGraphArgs,
): Promise<void> {
  const {
    client,
    workspaceId,
    projectId,
    bundle,
    write,
    map,
    detId,
    taskIdOf,
    numberMappedTaskIds,
  } = args;

  // ---- validate the incoming graph before anything is planned or written --
  const revisionBySeries = new Map<
    string,
    Map<number, ExportRecurrenceSeriesRevision>
  >();
  for (const revision of bundle.recurrence_series_revisions) {
    let byRevision = revisionBySeries.get(revision.series_id);
    if (byRevision === undefined) {
      byRevision = new Map();
      revisionBySeries.set(revision.series_id, byRevision);
    }
    byRevision.set(revision.template_revision, revision);
  }

  for (const series of bundle.recurrence_series) {
    const revisions = revisionBySeries.get(series.id);
    if (revisions === undefined || revisions.size === 0)
      throw new DomainError('validation_failed');
    /**
     * The current revision must be the highest immutable revision the bundle
     * carries. Otherwise a later local reauthorisation would append a revision
     * number that is already present, so the graph is refused instead of
     * importing a series that cannot be safely continued.
     */
    let highest = 0;
    for (const templateRevision of revisions.keys())
      highest = Math.max(highest, templateRevision);
    if (series.current_revision !== highest)
      throw new DomainError('validation_failed');
    // A cursor pair that violates the storage invariant must never be copied.
    if (
      series.next_local_date !== null &&
      series.skipped_through_local_date !== null &&
      series.skipped_through_local_date >= series.next_local_date
    )
      throw new DomainError('validation_failed');
  }
  for (const occurrence of bundle.recurrence_occurrences) {
    const revision = revisionBySeries
      .get(occurrence.series_id)
      ?.get(occurrence.series_revision);
    if (revision === undefined) throw new DomainError('validation_failed');
    if (!isOccurrenceSlot(revision, occurrence.local_date))
      throw new DomainError('validation_failed');
  }

  // ---- load the exact target rows the bundle may match against ------------
  const storedSeries = new Map<string, ExportRecurrenceSeriesRow>();
  const storedRevisions = new Map<string, ExportRecurrenceSeriesRevisionRow>();
  const storedOccurrences = new Map<string, ExportRecurrenceOccurrenceRow>();
  const occurrenceTaskOwner = new Map<string, string>();

  const seriesRows = await client.query<ExportRecurrenceSeriesRow>(
    `SELECT id, state, current_revision,
            next_local_date::text AS next_local_date,
            skipped_through_local_date::text AS skipped_through_local_date,
            created_at, restored, source_state, source_created_at,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
            to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
     FROM public.task_series
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  for (const row of seriesRows.rows) storedSeries.set(row.id, row);

  const revisionRows = await client.query<ExportRecurrenceSeriesRevisionRow>(
    `SELECT series_id, template_revision, cadence, interval, weekday,
            month_day, start_local_date::text AS start_local_date,
            end_local_date::text AS end_local_date, timezone,
            due_date_offset_days, planned, created_by_id, created_at, restored,
            source_created_by_id, source_created_at,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
            to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
     FROM public.task_series_revisions
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  for (const row of revisionRows.rows)
    storedRevisions.set(`${row.series_id}\u0000${row.template_revision}`, row);

  const occurrenceRows = await client.query<ExportRecurrenceOccurrenceRow>(
    `SELECT series_id, local_date::text AS local_date, series_revision,
            task_id, created_at,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
     FROM public.recurrence_occurrences
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  for (const row of occurrenceRows.rows) {
    const key = `${row.series_id}\u0000${row.local_date}`;
    storedOccurrences.set(key, row);
    occurrenceTaskOwner.set(row.task_id, key);
  }

  // ---- plan every row before the first write ------------------------------
  const plannedSeries: PlannedSeries[] = [];
  const plannedRevisions: PlannedRevision[] = [];
  const plannedOccurrences: PlannedOccurrence[] = [];
  const resolvedSeriesId = new Map<string, string>();
  const matchedSeries = new Set<string>();
  const reservedSeriesIds = new Set<string>();

  for (const entry of bundle.recurrence_series) {
    const candidate = detId('recurrenceSeries', entry.id);
    const stored = storedSeries.get(entry.id) ?? storedSeries.get(candidate);
    if (stored !== undefined) {
      if (reservedSeriesIds.has(stored.id))
        throw new DomainError('validation_failed');
      if (!recurrenceSeriesMatches(stored, entry))
        throw new DomainError('validation_failed');
      reservedSeriesIds.add(stored.id);
      resolvedSeriesId.set(entry.id, stored.id);
      matchedSeries.add(entry.id);
      args.skipped.recurrence_series += 1;
      continue;
    }
    if (reservedSeriesIds.has(candidate))
      throw new DomainError('validation_failed');
    reservedSeriesIds.add(candidate);
    resolvedSeriesId.set(entry.id, candidate);
    plannedSeries.push({ id: candidate, entry });
    args.created.recurrence_series += 1;
  }

  for (const entry of bundle.recurrence_series_revisions) {
    const seriesId = resolvedSeriesId.get(entry.series_id);
    if (seriesId === undefined) throw new DomainError('service_unavailable');
    const key = `${seriesId}\u0000${entry.template_revision}`;
    const stored = storedRevisions.get(key);
    const planned = resolvedPlanned(entry, map);
    if (stored !== undefined) {
      if (!recurrenceRevisionMatches(stored, entry, planned))
        throw new DomainError('validation_failed');
      args.skipped.recurrence_series_revisions += 1;
      continue;
    }
    // A matched series whose history is missing a revision has diverged; that
    // is a conflict, never a silent partial repair.
    if (matchedSeries.has(entry.series_id))
      throw new DomainError('validation_failed');
    plannedRevisions.push({ seriesId, entry, planned });
    args.created.recurrence_series_revisions += 1;
  }

  for (const entry of bundle.recurrence_occurrences) {
    const seriesId = resolvedSeriesId.get(entry.series_id);
    if (seriesId === undefined) throw new DomainError('service_unavailable');
    const mappedTask = taskIdOf.get(entry.task_id);
    if (mappedTask === undefined || numberMappedTaskIds.has(entry.task_id))
      throw new DomainError('validation_failed');
    const key = `${seriesId}\u0000${entry.local_date}`;
    const stored = storedOccurrences.get(key);
    if (stored !== undefined) {
      if (!sameOccurrenceExport(stored, entry, seriesId, mappedTask))
        throw new DomainError('validation_failed');
      args.skipped.recurrence_occurrences += 1;
      continue;
    }
    // A matched series whose history is missing an occurrence link has
    // diverged: appending an asserted future occurrence under an existing
    // live local schedule would occupy a unique date or task point without a
    // trusted local materialisation. Only an exact existing link is compared,
    // exactly like a matched series' missing revision.
    if (matchedSeries.has(entry.series_id))
      throw new DomainError('validation_failed');
    const owner = occurrenceTaskOwner.get(mappedTask);
    if (owner !== undefined && owner !== key)
      throw new DomainError('validation_failed');
    occurrenceTaskOwner.set(mappedTask, key);
    plannedOccurrences.push({ seriesId, taskId: mappedTask, entry });
    args.created.recurrence_occurrences += 1;
  }

  if (!write) return;

  // ---- apply ---------------------------------------------------------------
  // `task_series_current_revision_fk` is immediate, so a new series is inserted
  // with a NULL pointer, its revisions are inserted, and only then is the
  // pointer set to the exact imported current revision inside this same
  // locked transaction. The park marker is written against that revision.
  const importedAt = new Date().toISOString();
  for (const planned of plannedSeries) {
    const state = planned.entry.state === 'ended' ? 'ended' : 'paused';
    await client.query(
      `INSERT INTO public.task_series
       (id, workspace_id, project_id, state, version, current_revision,
        next_local_date, skipped_through_local_date, created_at, restored,
        source_state, source_created_at)
       VALUES ($1,$2,$3,$4,1,NULL,NULL,$5,$6,true,$7,$6)`,
      [
        planned.id,
        workspaceId,
        projectId,
        state,
        planned.entry.skipped_through_local_date,
        planned.entry.created_at,
        originState(planned.entry),
      ],
    );
  }

  for (const planned of plannedRevisions) {
    await client.query(
      `INSERT INTO public.task_series_revisions
       (workspace_id, project_id, series_id, template_revision, cadence,
        interval, weekday, month_day, start_local_date, end_local_date,
        timezone, due_date_offset_days, planned, created_by_id, created_at,
        restored, source_created_by_id, source_created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,true,$16,$17)`,
      [
        workspaceId,
        projectId,
        planned.seriesId,
        planned.entry.template_revision,
        planned.entry.cadence,
        planned.entry.interval,
        planned.entry.weekday,
        planned.entry.month_day,
        planned.entry.start_local_date,
        planned.entry.end_local_date,
        planned.entry.timezone,
        planned.entry.due_date_offset_days,
        JSON.stringify(planned.planned),
        args.authorizerId,
        importedAt,
        planned.entry.created_by_id,
        planned.entry.created_at,
      ],
    );
  }

  for (const planned of plannedSeries) {
    await client.query(
      `UPDATE public.task_series
       SET current_revision=$3
       WHERE workspace_id=$1 AND project_id=$2 AND id=$4
         AND current_revision IS NULL`,
      [workspaceId, projectId, planned.entry.current_revision, planned.id],
    );
    if (planned.entry.state !== 'ended') {
      await parkImportedRecurrenceSeries(client, {
        workspaceId,
        projectId,
        seriesId: planned.id,
        revision: planned.entry.current_revision,
        authorizerId: args.authorizerId,
      });
    }
  }

  for (const planned of plannedOccurrences) {
    await client.query(
      `INSERT INTO public.recurrence_occurrences
       (workspace_id, project_id, series_id, local_date, series_revision,
        task_id, created_at)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7)`,
      [
        workspaceId,
        projectId,
        planned.seriesId,
        planned.entry.local_date,
        planned.entry.series_revision,
        planned.taskId,
        planned.entry.created_at,
      ],
    );
  }
}
