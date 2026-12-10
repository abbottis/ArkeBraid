import {
  defaultProjectViewPreferences,
  projectViewPreferencesPatchSchema,
  projectViewPreferencesResponseSchema,
  type ProjectViewPreferences,
  type ProjectViewPreferencesPatch,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import {
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  MAX_VERSION,
  positiveVersion,
  uuid,
  type Actor,
  type Pool,
} from './context.js';

const columns = 'surface, list_mode, board_order, expanded_task_ids, version';

async function currentView(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<ProjectViewPreferences> {
  const { rows } = await client.query<ProjectViewPreferences>(
    `SELECT ${columns} FROM public.project_view_preferences
    WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3`,
    [actor.workspaceId, actor.principalId, projectId],
  );
  return rows[0] ?? defaultProjectViewPreferences;
}

export async function getProjectViewPreferences(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
) {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    return projectViewPreferencesResponseSchema.parse({
      preferences: await currentView(client, current, projectId),
    });
  });
}

export async function updateProjectViewPreferences(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  expectedVersion: number,
  suppliedPatch: ProjectViewPreferencesPatch,
) {
  const projectId = uuid(suppliedProjectId);
  if (expectedVersion !== 0 && !positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const parsed = projectViewPreferencesPatchSchema.safeParse(suppliedPatch);
  if (!parsed.success) throw new DomainError('validation_failed');
  const patch = parsed.data;

  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const previous = await currentView(client, current, projectId);
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (previous.version === MAX_VERSION)
      throw new DomainError('service_unavailable');

    // Trashed tasks retain their project and UUID, so restoration can retain the view.
    if (patch.expanded_task_ids?.length) {
      const selected = await client.query(
        `SELECT id FROM public.tasks
        WHERE workspace_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
        [current.workspaceId, projectId, patch.expanded_task_ids],
      );
      if (selected.rowCount !== patch.expanded_task_ids.length)
        throw new DomainError('validation_failed');
    }

    const surface = patch.surface ?? previous.surface;
    const listMode = patch.list_mode ?? previous.list_mode;
    const boardOrder = patch.board_order ?? previous.board_order;
    const expandedTaskIds =
      patch.expanded_task_ids ?? previous.expanded_task_ids;
    const values = [
      current.workspaceId,
      current.principalId,
      projectId,
      surface,
      listMode,
      boardOrder,
      expandedTaskIds,
    ];
    await currentProof(client, current);
    const { rows } =
      expectedVersion === 0
        ? await client.query<ProjectViewPreferences>(
            `INSERT INTO public.project_view_preferences
            (workspace_id, principal_id, project_id, surface, list_mode, board_order, expanded_task_ids)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (workspace_id, principal_id, project_id) DO NOTHING
            RETURNING ${columns}`,
            values,
          )
        : await client.query<ProjectViewPreferences>(
            `UPDATE public.project_view_preferences
            SET surface = $4, list_mode = $5, board_order = $6, expanded_task_ids = $7,
              version = version + 1
            WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3 AND version = $8
            RETURNING ${columns}`,
            [...values, expectedVersion],
          );
    const saved = rows[0];
    if (!saved) throw new DomainError('conflict_stale_version');
    const changedFields = [];
    if (boardOrder !== previous.board_order) changedFields.push('board_order');
    if (
      expandedTaskIds.length !== previous.expanded_task_ids.length ||
      expandedTaskIds.some(
        (value, index) => value !== previous.expanded_task_ids[index],
      )
    )
      changedFields.push('expanded_task_ids');
    if (listMode !== previous.list_mode) changedFields.push('list_mode');
    if (surface !== previous.surface) changedFields.push('surface');

    await client.query(
      `INSERT INTO public.activity_log (workspace_id, actor_id, event, subject_id, metadata)
      VALUES ($1, $2, 'project_view_preferences_updated', $3, $4::jsonb)`,
      [
        current.workspaceId,
        current.principalId,
        projectId,
        JSON.stringify({
          changed_fields: changedFields,
          previous_version: previous.version,
          version: saved.version,
        }),
      ],
    );
    return projectViewPreferencesResponseSchema.parse({ preferences: saved });
  });
}
