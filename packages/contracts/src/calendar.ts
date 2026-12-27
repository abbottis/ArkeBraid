import { z } from 'zod';
import { authoredNameSchema, taskLifecycleSchema } from './core.js';
import { milestoneNameSchema } from './milestones.js';

/**
 * Read-only project calendar (WP13 slice).
 *
 * The calendar is a projection of two existing authored days: a task's due
 * date and an active milestone's target date. It has no table of its own, no
 * write path and no lifecycle effect; every entry stays a link back to its
 * existing task or milestone view.
 */

/** A date-only authored day. PostgreSQL DATE has no year zero. */
export const calendarDateSchema = z.iso
  .date()
  .regex(/^(?!0000-)/, 'Year zero is not a calendar day.')
  .refine((value) => value <= '9999-12-31', 'Unsupported calendar day.');

export const CALENDAR_RANGE_DAYS = 366;

const utcDay = (value: string): number => {
  const [year, month, day] = value.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  // setUTCFullYear keeps years below 100 out of Date.UTC's 1900 offset.
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(0, 0, 0, 0);
  return instant.getTime();
};

/** Whole calendar days between two authored days, both endpoints counted. */
export const calendarSpan = (from: string, to: string): number =>
  Math.round((utcDay(to) - utcDay(from)) / 86_400_000);

export const calendarLimitSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/, 'Limit must be a positive integer.')
  .refine((value) => !/\s/u.test(value), 'Limit must not contain whitespace.')
  .transform(Number)
  .pipe(z.number().int().min(1).max(100))
  .default(50);

export const calendarCursorSchema = z
  .string()
  .max(1_024)
  .regex(/^[A-Za-z0-9_-]+$/, 'Cursor must be URL-safe base64.');

export const calendarListQuerySchema = z
  .strictObject({
    from_date: calendarDateSchema,
    to_date: calendarDateSchema,
    limit: calendarLimitSchema,
    cursor: calendarCursorSchema.optional(),
  })
  .refine((query) => calendarSpan(query.from_date, query.to_date) >= 0, {
    message: 'to_date must be on or after from_date.',
    path: ['to_date'],
  })
  .refine(
    (query) =>
      calendarSpan(query.from_date, query.to_date) + 1 <= CALENDAR_RANGE_DAYS,
    {
      message: `A calendar range may span at most ${CALENDAR_RANGE_DAYS} days.`,
      path: ['to_date'],
    },
  );

export const calendarTaskEntrySchema = z.strictObject({
  kind: z.literal('task'),
  id: z.uuid(),
  date: calendarDateSchema,
  title: authoredNameSchema,
  number: z.number().int().min(1),
  lifecycle: taskLifecycleSchema,
});

export const calendarMilestoneEntrySchema = z.strictObject({
  kind: z.literal('milestone'),
  id: z.uuid(),
  date: calendarDateSchema,
  // Milestone names are authored with milestoneNameSchema, whose bound is 200
  // Unicode code points. Re-validating them with the task-title rule would
  // reject valid names with more than 100 astral code points, so the calendar
  // reuses the milestone rule verbatim.
  title: milestoneNameSchema,
});

export const calendarEntrySchema = z.discriminatedUnion('kind', [
  calendarTaskEntrySchema,
  calendarMilestoneEntrySchema,
]);

export const calendarListResponseSchema = z.strictObject({
  entries: z.array(calendarEntrySchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: calendarCursorSchema.nullable(),
});

export type CalendarDate = z.infer<typeof calendarDateSchema>;
export type CalendarListQuery = z.infer<typeof calendarListQuerySchema>;
export type CalendarTaskEntry = z.infer<typeof calendarTaskEntrySchema>;
export type CalendarMilestoneEntry = z.infer<
  typeof calendarMilestoneEntrySchema
>;
export type CalendarEntry = z.infer<typeof calendarEntrySchema>;
export type CalendarListResponse = z.infer<typeof calendarListResponseSchema>;
