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
 * A new series. Exactly the cadence's own parameters may be present, the end
 * date (when supplied) is inclusive and cannot precede the start, and the zone
 * is canonicalised to a supported IANA name at creation.
 */
export const recurrenceCreateSchema = z
  .strictObject({
    project_id: z.uuid(),
    cadence: recurrenceCadenceSchema,
    interval: recurrenceIntervalSchema,
    weekday: recurrenceWeekdaySchema.optional(),
    month_day: recurrenceMonthDaySchema.optional(),
    start_local_date: recurrenceLocalDateSchema,
    end_local_date: recurrenceLocalDateSchema.optional(),
    timezone: timezoneSchema,
    due_date_offset_days: recurrenceDueOffsetSchema.default(0),
    planned: recurrencePlannedSchema,
  })
  .superRefine((value, context) => {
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
  });
export type RecurrenceCreate = z.infer<typeof recurrenceCreateSchema>;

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

/** A bounded project series listing. */
export const recurrenceListSchema = z.strictObject({
  project_id: z.uuid(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type RecurrenceList = z.infer<typeof recurrenceListSchema>;

/** A bounded preview of the next occurrence local dates of one series. */
export const recurrencePreviewSchema = z.strictObject({
  project_id: z.uuid(),
  series_id: z.uuid(),
  limit: z.number().int().min(1).max(32).default(10),
});
export type RecurrencePreview = z.infer<typeof recurrencePreviewSchema>;
