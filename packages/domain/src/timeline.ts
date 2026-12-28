import {
  TIMELINE_EDGE_LIMIT,
  calendarDateSchema,
  timelineListQuerySchema,
  timelineListResponseSchema,
  timelineMilestoneEntrySchema,
  timelineTaskEntrySchema,
  type TimelineEntry,
  type TimelineListResponse,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  DomainError,
  record,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { encode, fingerprint, pageInput } from './pagination.js';

/**
 * Read-only project timeline (WP15 slice).
 *
 * One scoped read projects the same authored days the calendar already reads:
 * non-trashed tasks with a due date and active milestones with a target date.
 * It performs no audit, no write, no notification and no scheduling, and it
 * never changes readiness, task execution, dates or lifecycle, and never
 * invents a start, end, duration, span, priority or schedule.
 *
 * The keyset is the ascending mixed order (day, milestone before task, id),
 * which is a total order over the projection. The cursor carries the same
 * order tuple and is bound to the caller, project, range and lifecycle filter,
 * so a cursor from another scope or range is refused rather than silently
 * re-interpreted. Current project access is checked on every call, including
 * continuation pages.
 *
 * Dependency links are a bounded, same-project-only hint: only edges whose two
 * endpoints are both on the current page are returned, in the task entry's
 * `prerequisite_ids`. A prerequisite that exists but is not on the page is
 * reported only through `dependencies_incomplete`, so no off-page identifier
 * (and in particular no foreign-project identifier, title or link) can leak.
 */

interface TimelineCursor {
  date: string;
  kind: 'task' | 'milestone';
  id: string;
}

const CURSOR_FIELDS = 4;

function timelineCursor(
  input: string | undefined,
  bound: string,
): TimelineCursor | null {
  if (input === undefined) return null;
  try {
    const decoded = Buffer.from(input, 'base64url');
    if (decoded.toString('base64url') !== input) throw new Error('encoding');
    const value: unknown = JSON.parse(decoded.toString('utf8'));
    if (
      !record(value) ||
      Object.keys(value).length !== CURSOR_FIELDS ||
      value.f !== bound
    )
      throw new Error('scope');
    if (
      typeof value.d !== 'string' ||
      !calendarDateSchema.safeParse(value.d).success
    )
      throw new Error('date');
    if (value.k !== 'task' && value.k !== 'milestone') throw new Error('kind');
    if (typeof value.id !== 'string') throw new Error('id');
    return { date: value.d, kind: value.k, id: uuid(value.id) };
  } catch {
    /* A cursor is a bounded selector, never authority. */
    throw new DomainError('validation_failed');
  }
}

interface TimelineRow {
  kind: 'task' | 'milestone';
  id: string;
  day: string;
  title: string;
  number: number | null;
  lifecycle: string | null;
}

interface DependencyRow {
  dependent_task_id: string;
  prerequisite_task_id: string;
}

export async function listTimeline(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
): Promise<TimelineListResponse> {
  const projectId = uuid(suppliedProjectId);
  const page = pageInput(timelineListQuerySchema, supplied);
  const bound = fingerprint(actor, projectId, 'project-timeline', {
    v: 1,
    from_date: page.from_date,
    to_date: page.to_date,
    lifecycle: page.lifecycle ?? null,
  });
  const after = timelineCursor(page.cursor, bound);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const result = await client.query<TimelineRow>(
      `WITH scoped AS (
        SELECT 'task'::text AS kind, t.id, t.due_date AS day,
               t.title, t.number, t.lifecycle
        FROM public.tasks AS t
        WHERE t.workspace_id = $1 AND t.project_id = $2
          AND t.trashed_at IS NULL AND t.due_date IS NOT NULL
          AND t.due_date >= $3::date AND t.due_date <= $4::date
          AND ($9::text IS NULL OR t.lifecycle = $9)
        UNION ALL
        SELECT 'milestone'::text, m.id, m.target_date, m.name,
               NULL::integer, NULL::text
        FROM public.project_milestones AS m
        WHERE m.workspace_id = $1 AND m.project_id = $2
          AND m.state = 'active' AND m.target_date IS NOT NULL
          AND m.target_date >= $3::date AND m.target_date <= $4::date
      )
      SELECT kind, id, to_char(day, 'YYYY-MM-DD') AS day, title, number,
             lifecycle
      FROM scoped
      WHERE ($5::date IS NULL OR
        (scoped.day, CASE scoped.kind WHEN 'milestone' THEN 0 ELSE 1 END,
         scoped.id) >
        ($5::date, $6::smallint, $7::uuid))
      ORDER BY scoped.day ASC,
               CASE scoped.kind WHEN 'milestone' THEN 0 ELSE 1 END ASC,
               scoped.id ASC
      LIMIT $8`,
      [
        current.workspaceId,
        projectId,
        page.from_date,
        page.to_date,
        after?.date ?? null,
        after === null ? null : after.kind === 'milestone' ? 0 : 1,
        after?.id ?? null,
        page.limit + 1,
        page.lifecycle ?? null,
      ],
    );
    const rows = result.rows.slice(0, page.limit);
    const last = rows[rows.length - 1];
    const visibleTaskIds = new Set(
      rows.filter((row) => row.kind === 'task').map((row) => row.id),
    );

    // Same-project edges only, and only those whose BOTH endpoints are on this
    // page. Filtering both endpoints before ORDER/LIMIT keeps the bounded edge
    // list made entirely of visible edges, so a long run of off-page edges can
    // never crowd a visible edge out of the page.
    const edges =
      visibleTaskIds.size === 0
        ? []
        : (
            await client.query<DependencyRow>(
              `SELECT dependent_task_id, prerequisite_task_id
               FROM public.task_dependencies
               WHERE workspace_id = $1 AND project_id = $2
                 AND prerequisite_project_id = $2
                 AND dependent_task_id = ANY($3::uuid[])
                 AND prerequisite_task_id = ANY($3::uuid[])
               ORDER BY dependent_task_id ASC, prerequisite_task_id ASC
               LIMIT $4`,
              [
                current.workspaceId,
                projectId,
                [...visibleTaskIds],
                TIMELINE_EDGE_LIMIT + 1,
              ],
            )
          ).rows;
    const clipped = edges.length > TIMELINE_EDGE_LIMIT;
    const prerequisites = new Map<string, string[]>();
    for (const edge of edges.slice(0, TIMELINE_EDGE_LIMIT)) {
      const bucket = prerequisites.get(edge.dependent_task_id);
      if (bucket) bucket.push(edge.prerequisite_task_id);
      else
        prerequisites.set(edge.dependent_task_id, [edge.prerequisite_task_id]);
    }

    // A same-project prerequisite that exists but is not on this page is
    // reported only as a boolean, through a bounded indexed EXISTS that stops at
    // the first match. No off-page identifier is ever read or returned.
    const offPage =
      visibleTaskIds.size === 0
        ? false
        : (
            await client.query<{ present: boolean }>(
              `SELECT EXISTS (
                SELECT 1
                FROM public.task_dependencies
                WHERE workspace_id = $1 AND project_id = $2
                  AND prerequisite_project_id = $2
                  AND dependent_task_id = ANY($3::uuid[])
                  AND prerequisite_task_id <> ALL($3::uuid[])
              ) AS present`,
              [current.workspaceId, projectId, [...visibleTaskIds]],
            )
          ).rows[0]?.present === true;

    // Presence of undated in-scope tasks is a bounded existence check, never a
    // full project aggregate, and it honours the active lifecycle filter.
    const undated =
      (
        await client.query<{ present: boolean }>(
          `SELECT EXISTS (
            SELECT 1
            FROM public.tasks
            WHERE workspace_id = $1 AND project_id = $2
              AND trashed_at IS NULL AND due_date IS NULL
              AND ($3::text IS NULL OR lifecycle = $3)
          ) AS present`,
          [current.workspaceId, projectId, page.lifecycle ?? null],
        )
      ).rows[0]?.present === true;

    const entries: TimelineEntry[] = rows.map((row) =>
      row.kind === 'task'
        ? timelineTaskEntrySchema.parse({
            kind: 'task',
            id: row.id,
            date: row.day,
            title: row.title,
            number: row.number,
            lifecycle: row.lifecycle,
            prerequisite_ids: (prerequisites.get(row.id) ?? []).sort(),
          })
        : timelineMilestoneEntrySchema.parse({
            kind: 'milestone',
            id: row.id,
            date: row.day,
            title: row.title,
          }),
    );
    const next =
      result.rows.length > page.limit && last !== undefined
        ? encode({ f: bound, d: last.day, k: last.kind, id: last.id })
        : null;
    return timelineListResponseSchema.parse({
      entries,
      returned: entries.length,
      has_undated_tasks: undated,
      dependencies_incomplete: clipped || offPage,
      next_cursor: next,
    });
  });
}
