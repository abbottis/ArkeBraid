import {
  calendarDateSchema,
  calendarListQuerySchema,
  calendarListResponseSchema,
  calendarMilestoneEntrySchema,
  calendarTaskEntrySchema,
  type CalendarEntry,
  type CalendarListResponse,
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
 * Read-only project calendar (WP13 slice).
 *
 * One scoped read projects existing authored days: non-trashed tasks with a
 * due date and active milestones with a target date. It performs no audit, no
 * write, no notification and no scheduling, and it never changes readiness,
 * task execution, dates or lifecycle. Archived milestones stay in their own
 * existing view, so the default calendar is exactly what a member can plan
 * with today.
 *
 * The keyset is the ascending mixed order (day, milestone before task, id),
 * which is a total order over the projection. The cursor carries the same
 * order tuple and is bound to the caller, project, range and projection
 * version, so a cursor from another scope or range is refused rather than
 * silently re-interpreted. Current project access is checked on every call,
 * including continuation pages.
 */

interface CalendarCursor {
  date: string;
  kind: 'task' | 'milestone';
  id: string;
}

const CURSOR_FIELDS = 4;

function calendarCursor(
  input: string | undefined,
  bound: string,
): CalendarCursor | null {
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

interface CalendarRow {
  kind: 'task' | 'milestone';
  id: string;
  day: string;
  title: string;
  number: number | null;
  lifecycle: string | null;
}

export async function listCalendar(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
): Promise<CalendarListResponse> {
  const projectId = uuid(suppliedProjectId);
  const page = pageInput(calendarListQuerySchema, supplied);
  const bound = fingerprint(actor, projectId, 'project-calendar', {
    v: 1,
    from_date: page.from_date,
    to_date: page.to_date,
  });
  const after = calendarCursor(page.cursor, bound);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const result = await client.query<CalendarRow>(
      `WITH scoped AS (
        SELECT 'task'::text AS kind, t.id, t.due_date AS day,
               t.title, t.number, t.lifecycle
        FROM public.tasks AS t
        WHERE t.workspace_id = $1 AND t.project_id = $2
          AND t.trashed_at IS NULL AND t.due_date IS NOT NULL
          AND t.due_date >= $3::date AND t.due_date <= $4::date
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
      ],
    );
    const rows = result.rows.slice(0, page.limit);
    const last = rows[rows.length - 1];
    const entries: CalendarEntry[] = rows.map((row) =>
      row.kind === 'task'
        ? calendarTaskEntrySchema.parse({
            kind: 'task',
            id: row.id,
            date: row.day,
            title: row.title,
            number: row.number,
            lifecycle: row.lifecycle,
          })
        : calendarMilestoneEntrySchema.parse({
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
    return calendarListResponseSchema.parse({
      entries,
      returned: entries.length,
      next_cursor: next,
    });
  });
}
