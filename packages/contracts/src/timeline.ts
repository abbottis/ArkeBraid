import { z } from 'zod';
import {
  CALENDAR_RANGE_DAYS,
  calendarCursorSchema,
  calendarDateSchema,
  calendarLimitSchema,
  calendarSpan,
} from './calendar.js';
import { authoredNameSchema, taskLifecycleSchema } from './core.js';
import { milestoneNameSchema } from './milestones.js';

/**
 * Read-only project timeline (WP15 slice).
 *
 * The timeline is a second projection of the same two authored days the
 * calendar already reads: a task's due date and an active milestone's target
 * date. It adds a chronological, date-axis view and a bounded indication of
 * same-project dependency links between the tasks on the current page. It has
 * no table of its own, no write path and no lifecycle effect, and it never
 * invents a start, end, duration, span, schedule, priority or readiness rule.
 *
 * `prerequisite_ids` on a task lists only prerequisites that are themselves on
 * the current page. Cross-project edges are never projected, and a prerequisite
 * that exists but is not on the page is reported only through the boolean
 * `dependencies_incomplete` flag, never through its identifier.
 */

/** Hard bound on same-page dependency edges read for one timeline page. */
export const TIMELINE_EDGE_LIMIT = 500;

export const timelineListQuerySchema = z
  .strictObject({
    from_date: calendarDateSchema,
    to_date: calendarDateSchema,
    limit: calendarLimitSchema,
    cursor: calendarCursorSchema.optional(),
    // The only filter the timeline can honor. It reuses the existing task
    // lifecycle vocabulary, so no new enum or stored view surface is added.
    lifecycle: taskLifecycleSchema.optional(),
  })
  .refine((query) => calendarSpan(query.from_date, query.to_date) >= 0, {
    message: 'to_date must be on or after from_date.',
    path: ['to_date'],
  })
  .refine(
    (query) =>
      calendarSpan(query.from_date, query.to_date) + 1 <= CALENDAR_RANGE_DAYS,
    {
      message: `A timeline range may span at most ${CALENDAR_RANGE_DAYS} days.`,
      path: ['to_date'],
    },
  );

export const timelineTaskEntrySchema = z.strictObject({
  kind: z.literal('task'),
  id: z.uuid(),
  date: calendarDateSchema,
  title: authoredNameSchema,
  number: z.number().int().min(1),
  lifecycle: taskLifecycleSchema,
  prerequisite_ids: z.array(z.uuid()).max(100),
});

export const timelineMilestoneEntrySchema = z.strictObject({
  kind: z.literal('milestone'),
  id: z.uuid(),
  date: calendarDateSchema,
  // Milestone names are authored with milestoneNameSchema, whose bound is 200
  // Unicode code points. The timeline reuses that rule verbatim, exactly as the
  // calendar does, so a valid name is never rejected by a task-title bound.
  title: milestoneNameSchema,
});

export const timelineEntrySchema = z.discriminatedUnion('kind', [
  timelineTaskEntrySchema,
  timelineMilestoneEntrySchema,
]);

export const timelineListResponseSchema = z.strictObject({
  entries: z.array(timelineEntrySchema).max(100),
  returned: z.number().int().min(0).max(100),
  /**
   * True when at least one in-scope non-trashed task has no due date and is
   * therefore absent from the projection. A boolean keeps the hint a bounded
   * existence check instead of a full project aggregate.
   */
  has_undated_tasks: z.boolean(),
  /**
   * True when at least one visible task has a same-project prerequisite that is
   * not on this page, or when the visible edge set was clipped at
   * TIMELINE_EDGE_LIMIT. It never discloses an off-page identifier.
   */
  dependencies_incomplete: z.boolean(),
  next_cursor: calendarCursorSchema.nullable(),
});

export type TimelineListQuery = z.infer<typeof timelineListQuerySchema>;
export type TimelineTaskEntry = z.infer<typeof timelineTaskEntrySchema>;
export type TimelineMilestoneEntry = z.infer<
  typeof timelineMilestoneEntrySchema
>;
export type TimelineEntry = z.infer<typeof timelineEntrySchema>;
export type TimelineListResponse = z.infer<typeof timelineListResponseSchema>;
