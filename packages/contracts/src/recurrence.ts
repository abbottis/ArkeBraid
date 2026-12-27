import { z } from 'zod';
import { authoredNameSchema, authoredTextSchema } from './core.js';
import { timezoneSchema } from './preferences.js';

const maxVersion = 2_147_483_647;

/**
 * A local calendar date (`YYYY-MM-DD`) with no time of day and no zone. The
 * PostgreSQL `DATE` type has no year zero, and the value stays independent of
 * any timezone so a DST boundary can never move an authored or computed date.
 */
export const recurrenceLocalDateSchema = z.iso.date().regex(/^(?!0000-)/);
export type RecurrenceLocalDate = z.infer<typeof recurrenceLocalDateSchema>;

/** The three bounded cadences. Each carries exactly its own parameters. */
export const recurrenceCadenceSchema = z.enum(['daily', 'weekly', 'monthly']);
export type RecurrenceCadence = z.infer<typeof recurrenceCadenceSchema>;

export const recurrenceStateSchema = z.enum(['active', 'paused', 'ended']);
export type RecurrenceState = z.infer<typeof recurrenceStateSchema>;

/** A bounded interval: at least one unit and never an unbounded catch-up. */
export const recurrenceIntervalSchema = z.number().int().min(1).max(365);
/** ISO weekday, Monday = 1 through Sunday = 7. */
export const recurrenceWeekdaySchema = z.number().int().min(1).max(7);
/** Day of month, 1 through 31; a shorter month clamps to its last day. */
export const recurrenceMonthDaySchema = z.number().int().min(1).max(31);
/** Date-only due offset in days from the occurrence's local date. */
export const recurrenceDueOffsetSchema = z.number().int().min(0).max(3650);
/** Positive monotonic revision/version, matching the integer column bound. */
export const recurrenceVersionSchema = z.number().int().min(1).max(maxVersion);

/**
 * The immutable planned task snapshot captured at authoring time. Later series
 * edits bump the template revision for future materialisation only; an already
 * emitted task and its history are never rewritten.
 */
export const recurrencePlannedSchema = z.strictObject({
  title: authoredNameSchema,
  description: authoredTextSchema(20_000).default(''),
  acceptance_criteria: authoredTextSchema(20_000).default(''),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  assignee_id: z.uuid().nullable().default(null),
  pull_enabled: z.boolean().default(false),
});
export type RecurrencePlanned = z.infer<typeof recurrencePlannedSchema>;

/**
 * The authored schedule fields shared by a project-scoped create command and
 * the project-less HTTP body. Exactly the cadence's own parameters may be
 * present, the end date (when supplied) is inclusive and cannot precede the
 * start, and the zone is canonicalised to a supported IANA name at creation.
 */
const recurrenceCreateFields = {
  cadence: recurrenceCadenceSchema,
  interval: recurrenceIntervalSchema,
  weekday: recurrenceWeekdaySchema.optional(),
  month_day: recurrenceMonthDaySchema.optional(),
  start_local_date: recurrenceLocalDateSchema,
  end_local_date: recurrenceLocalDateSchema.optional(),
  timezone: timezoneSchema,
  due_date_offset_days: recurrenceDueOffsetSchema.default(0),
  planned: recurrencePlannedSchema,
};

interface RecurrenceCreateShape {
  cadence: RecurrenceCadence;
  interval: number;
  weekday?: number | undefined;
  month_day?: number | undefined;
  start_local_date: RecurrenceLocalDate;
  end_local_date?: string | undefined;
}

function recurrenceCreateRefine(
  value: RecurrenceCreateShape,
  context: z.RefinementCtx,
): void {
  const carriesOwnParameters =
    value.cadence === 'daily'
      ? value.weekday === undefined && value.month_day === undefined
      : value.cadence === 'weekly'
        ? value.weekday !== undefined && value.month_day === undefined
        : value.month_day !== undefined && value.weekday === undefined;
  if (!carriesOwnParameters) {
    context.addIssue({
      code: 'custom',
      path: [value.cadence === 'weekly' ? 'weekday' : 'month_day'],
      message: 'A cadence must carry exactly its own parameters.',
    });
  }
  if (
    value.end_local_date !== undefined &&
    value.end_local_date < value.start_local_date
  ) {
    context.addIssue({
      code: 'custom',
      path: ['end_local_date'],
      message: 'The end date must not precede the start date.',
    });
  }
}

/** The project-scoped create command carried inside one domain transaction. */
export const recurrenceCreateSchema = z
  .strictObject({ project_id: z.uuid(), ...recurrenceCreateFields })
  .superRefine(recurrenceCreateRefine);
export type RecurrenceCreate = z.infer<typeof recurrenceCreateSchema>;

/**
 * The HTTP create body. The project is the authenticated route selector, so it
 * is not repeated in the body; every schedule field is otherwise identical.
 */
export const recurrenceCreateInputSchema = z
  .strictObject(recurrenceCreateFields)
  .superRefine(recurrenceCreateRefine);
export type RecurrenceCreateInput = z.infer<typeof recurrenceCreateInputSchema>;

/**
 * A mutable series row: only the operational cursor and state live here. All
 * configuration lives in an immutable revision row.
 */
export const recurrenceSeriesSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  state: recurrenceStateSchema,
  version: recurrenceVersionSchema,
  // The current configuration revision. Null only during the staged insert of
  // a series and its first revision inside one transaction.
  current_revision: recurrenceVersionSchema.nullable(),
  // The next unresolved occurrence, or null when there is no next slot (the
  // series ended, or the next occurrence would leave the supported calendar).
  next_local_date: recurrenceLocalDateSchema.nullable(),
  // Compact watermark: the last occurrence local date a bounded pass skipped,
  // so older missed dates are never revisited and never stored as rows.
  skipped_through_local_date: recurrenceLocalDateSchema.nullable(),
});
export type RecurrenceSeries = z.infer<typeof recurrenceSeriesSchema>;

/**
 * One series in a project listing, with the authored title of its current
 * revision. The listing joins the current revision so a reader can tell one
 * series from another without fetching a detail per row.
 */
export const recurrenceSeriesListItemSchema = recurrenceSeriesSchema.extend({
  planned_title: authoredNameSchema,
});
export type RecurrenceSeriesListItem = z.infer<
  typeof recurrenceSeriesListItemSchema
>;

/**
 * An append-only configuration revision: the exact schedule, planned snapshot
 * and authorising principal a materialisation is proven against. A later edit
 * appends a new revision and advances the series pointer; it never rewrites an
 * old revision or an already emitted occurrence.
 */
export const recurrenceRevisionSchema = z.strictObject({
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  series_id: z.uuid(),
  template_revision: recurrenceVersionSchema,
  cadence: recurrenceCadenceSchema,
  interval: recurrenceIntervalSchema,
  weekday: recurrenceWeekdaySchema.nullable(),
  month_day: recurrenceMonthDaySchema.nullable(),
  start_local_date: recurrenceLocalDateSchema,
  end_local_date: recurrenceLocalDateSchema.nullable(),
  timezone: timezoneSchema,
  due_date_offset_days: recurrenceDueOffsetSchema,
  planned: recurrencePlannedSchema,
  created_by_id: z.uuid(),
});
export type RecurrenceRevision = z.infer<typeof recurrenceRevisionSchema>;

/**
 * A real materialisation only: one verified task link per series-zone local
 * date, pinned to the immutable template revision it was created under. Missed
 * dates are never rows; the series watermark records how far a pass advanced.
 */
export const recurrenceOccurrenceSchema = z.strictObject({
  series_id: z.uuid(),
  local_date: recurrenceLocalDateSchema,
  series_revision: recurrenceVersionSchema,
  task_id: z.uuid(),
});
export type RecurrenceOccurrence = z.infer<typeof recurrenceOccurrenceSchema>;

/**
 * A state or reauthorisation command. The caller pins the project, the exact
 * series and the series version it read, so a stale or foreign selector is
 * refused before any mutation. Every command still runs under the ordinary
 * authenticated human project-write check.
 */
export const recurrenceSeriesCommandSchema = z.strictObject({
  project_id: z.uuid(),
  series_id: z.uuid(),
  version: recurrenceVersionSchema,
});
export type RecurrenceSeriesCommand = z.infer<
  typeof recurrenceSeriesCommandSchema
>;

/**
 * A prospective edit. Every field is optional: the domain merges the supplied
 * patch over the current immutable revision, revalidates the resulting schedule
 * as a whole, and appends the next revision. It never rewrites a past revision
 * or an already materialised occurrence.
 */
export const recurrenceEditSchema = recurrenceSeriesCommandSchema.extend({
  cadence: recurrenceCadenceSchema.optional(),
  interval: recurrenceIntervalSchema.optional(),
  weekday: recurrenceWeekdaySchema.nullable().optional(),
  month_day: recurrenceMonthDaySchema.nullable().optional(),
  start_local_date: recurrenceLocalDateSchema.optional(),
  end_local_date: recurrenceLocalDateSchema.nullable().optional(),
  timezone: timezoneSchema.optional(),
  due_date_offset_days: recurrenceDueOffsetSchema.optional(),
  planned: recurrencePlannedSchema.partial().optional(),
});
export type RecurrenceEdit = z.infer<typeof recurrenceEditSchema>;

/**
 * The HTTP edit body. The project, series and pinned version are the
 * authenticated route selector and If-Match precondition, so they are not
 * repeated in the body; every editable field is otherwise identical.
 */
export const recurrenceEditInputSchema = recurrenceEditSchema.omit({
  project_id: true,
  series_id: true,
  version: true,
});
export type RecurrenceEditInput = z.infer<typeof recurrenceEditInputSchema>;

/** The project-pinned selector for one series detail or preview. */
export const recurrenceSeriesRefSchema = z.strictObject({
  project_id: z.uuid(),
  series_id: z.uuid(),
});
export type RecurrenceSeriesRef = z.infer<typeof recurrenceSeriesRefSchema>;

/**
 * A query limit as it arrives on the wire: an optional decimal string bounded
 * by the schema's maximum, with a fixed default when omitted. Whitespace is
 * refused so a padded value can never be silently accepted.
 */
const recurrenceQueryLimit = (max: number, fallback: number) =>
  z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .refine((value) => !/\s/u.test(value))
    .transform(Number)
    .pipe(z.number().int().min(1).max(max))
    .default(fallback);

/**
 * An opaque keyset continuation. It is a bounded selector, never authority: a
 * foreign-project or foreign-principal cursor is a typed validation failure.
 */
const recurrenceCursorSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

/** A bounded project series listing query. */
export const recurrenceListQuerySchema = z.strictObject({
  limit: recurrenceQueryLimit(100, 50),
  cursor: recurrenceCursorSchema.optional(),
});
export type RecurrenceListQuery = z.infer<typeof recurrenceListQuerySchema>;

/** A bounded preview query of the next occurrence local dates of one series. */
export const recurrencePreviewQuerySchema = z.strictObject({
  limit: recurrenceQueryLimit(32, 10),
});
export type RecurrencePreviewQuery = z.infer<
  typeof recurrencePreviewQuerySchema
>;

/** A bounded project series listing response with its exact continuation. */
export const recurrenceSeriesListResponseSchema = z.strictObject({
  series: z.array(recurrenceSeriesListItemSchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: recurrenceCursorSchema.nullable(),
});
export type RecurrenceSeriesListResponse = z.infer<
  typeof recurrenceSeriesListResponseSchema
>;

/**
 * One series with its actual current immutable revision. The revision is the
 * configuration a later materialisation is proven against; a paused or
 * authority-parked series still reports its stored revision.
 */
export const recurrenceSeriesDetailSchema = z.strictObject({
  series: recurrenceSeriesSchema,
  revision: recurrenceRevisionSchema,
});
export type RecurrenceSeriesDetail = z.infer<
  typeof recurrenceSeriesDetailSchema
>;

/** A bounded calendar preview of the next occurrence local dates. */
export const recurrencePreviewResultSchema = z.strictObject({
  series_id: z.uuid(),
  project_id: z.uuid(),
  local_dates: z.array(recurrenceLocalDateSchema).max(32),
});
export type RecurrencePreviewResult = z.infer<
  typeof recurrencePreviewResultSchema
>;

/** A bounded project series listing domain input. */
export const recurrenceListSchema = z.strictObject({
  project_id: z.uuid(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: recurrenceCursorSchema.optional(),
});
export type RecurrenceList = z.infer<typeof recurrenceListSchema>;

/** A bounded preview domain input. */
export const recurrencePreviewSchema = z.strictObject({
  project_id: z.uuid(),
  series_id: z.uuid(),
  limit: z.number().int().min(1).max(32).default(10),
});
export type RecurrencePreview = z.infer<typeof recurrencePreviewSchema>;
