import {
  activityEventSchema,
  activityListQuerySchema,
  activityListResponseSchema,
  evidenceActivityEventSchema,
  type Activity,
  type ActivityListResponse,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  DomainError,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { asTask } from './core.js';
import { cursor, encode, fingerprint, pageInput } from './pagination.js';

export async function listProjectActivity(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
): Promise<ActivityListResponse> {
  const projectId = uuid(suppliedProjectId);
  const input = pageInput(activityListQuerySchema, supplied);
  // Evidence activity is an opt-in projection. The default event set, cursor
  // domain and response are unchanged; opting in selects a separate cursor
  // domain so an evidence cursor can never be replayed against the default
  // timeline, and vice versa.
  const events = input.evidence
    ? [...activityEventSchema.options, ...evidenceActivityEventSchema.options]
    : activityEventSchema.options;
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const bound = fingerprint(
      current,
      projectId,
      'project-activity',
      input.evidence ? 'evidence' : null,
    );
    const selected = cursor(input.cursor, bound, 'time');
    if (selected && !('at' in selected))
      throw new DomainError('validation_failed');

    // Project events use their subject as scope. The other allowlisted events
    // record project_id in server-generated metadata, including existing rows.
    // Match the timeline index expression without projecting metadata itself.
    const { rows } = await client.query<Activity>(
      `SELECT a.id,$2::text AS project_id,a.event,a.subject_id,
          split_part(a.event,'_',1) AS subject_kind,
          CASE WHEN p.id IS NOT NULL THEN jsonb_build_object(
            'id',p.id,'kind',p.kind,'display_name',p.display_name
          ) END AS actor,
          to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM public.activity_log a
        LEFT JOIN public.principals p ON p.workspace_id=a.workspace_id AND p.id=a.actor_id
        WHERE a.workspace_id=$1 AND a.subject_id IS NOT NULL
          AND a.event=ANY($3::text[])
          AND (CASE WHEN left(a.event,8)='project_' THEN a.subject_id::text
            ELSE left(a.metadata->>'project_id',37) END)=$2
          AND ($4::timestamptz IS NULL OR (a.created_at,a.id)<($4,$5::uuid))
        ORDER BY a.created_at DESC NULLS LAST,a.id DESC NULLS LAST LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        events,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return activityListResponseSchema.parse({
      activity: page,
      returned: page.length,
      next_cursor:
        rows.length > input.limit && last
          ? encode({ f: bound, id: last.id, at: last.created_at })
          : null,
    });
  });
}

export async function listTaskActivity(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
  supplied: unknown,
): Promise<ActivityListResponse> {
  const taskId = uuid(suppliedTaskId);
  const input = pageInput(activityListQuerySchema, supplied);
  const events = input.evidence
    ? [...activityEventSchema.options, ...evidenceActivityEventSchema.options]
    : activityEventSchema.options;
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, task) => {
      const bound = fingerprint(
        current,
        project.id,
        'task-activity',
        input.evidence ? [task.id, 'evidence'] : task.id,
      );
      const selected = cursor(input.cursor, bound, 'time');
      if (selected && !('at' in selected))
        throw new DomainError('validation_failed');

      // Task events use their subject as scope; the other allowlisted events
      // record task_id in server-generated metadata. Match the task timeline
      // index expression without projecting metadata itself.
      const { rows } = await client.query<Activity>(
        `SELECT a.id,$2::text AS project_id,a.event,a.subject_id,
          CASE WHEN split_part(a.event,'_',1) = 'task'
            AND (a.event='task_link_added' OR a.event='task_link_removed')
            THEN 'task' ELSE split_part(a.event,'_',1) END AS subject_kind,
          CASE WHEN p.id IS NOT NULL THEN jsonb_build_object(
            'id',p.id,'kind',p.kind,'display_name',p.display_name
          ) END AS actor,
          to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM public.activity_log a
        LEFT JOIN public.principals p ON p.workspace_id=a.workspace_id AND p.id=a.actor_id
        WHERE a.workspace_id=$1 AND a.subject_id IS NOT NULL
          AND a.event=ANY($3::text[])
          AND left(a.metadata->>'project_id',37)=$2
          AND (CASE WHEN left(a.event,5)='task_' THEN a.subject_id::text
            ELSE left(a.metadata->>'task_id',37) END)=$4
          AND ($5::timestamptz IS NULL OR (a.created_at,a.id)<($5,$6::uuid))
        ORDER BY a.created_at DESC NULLS LAST,a.id DESC NULLS LAST LIMIT $7`,
        [
          current.workspaceId,
          project.id,
          events,
          task.id,
          selected?.at ?? null,
          selected?.id ?? null,
          input.limit + 1,
        ],
      );
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      return activityListResponseSchema.parse({
        activity: page,
        returned: page.length,
        next_cursor:
          rows.length > input.limit && last
            ? encode({ f: bound, id: last.id, at: last.created_at })
            : null,
      });
    },
  );
}
