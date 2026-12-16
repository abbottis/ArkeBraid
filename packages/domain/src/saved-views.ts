import {
  savedViewCreateSchema,
  savedViewListResponseSchema,
  savedViewPatchSchema,
  savedViewResponseSchema,
  savedViewSchema,
  type SavedView,
  type SavedViewCreate,
  type SavedViewPatch,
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
import { audit, idempotent } from './core.js';

const columns =
  'id, name, lifecycle, assignee, label_ids, triage_bucket, trashed, surface, list_mode, board_order, version, created_at, updated_at';

interface SavedViewRow {
  id: string;
  name: string;
  lifecycle: 'open' | 'in_progress' | 'done' | 'cancelled' | null;
  assignee: 'mine' | 'unassigned' | null;
  label_ids: string[];
  triage_bucket:
    'ready_for_handoff' | 'waiting_clarification' | 'blocked' | null;
  trashed: boolean;
  surface: 'list' | 'board';
  list_mode: 'tree' | 'flat';
  board_order: 'manual' | 'priority';
  version: number;
  created_at: Date;
  updated_at: Date;
}

function toSavedView(row: SavedViewRow): SavedView {
  return savedViewSchema.parse({
    id: row.id,
    name: row.name,
    filters: {
      lifecycle: row.lifecycle,
      assignee: row.assignee,
      label_ids: row.label_ids,
      triage_bucket: row.triage_bucket,
      trashed: row.trashed,
    },
    presentation: {
      surface: row.surface,
      list_mode: row.list_mode,
      board_order: row.board_order,
    },
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  });
}

async function findSavedView(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  viewId: string,
): Promise<SavedViewRow> {
  const { rows } = await client.query<SavedViewRow>(
    `SELECT ${columns} FROM public.project_saved_views
    WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3 AND id = $4`,
    [actor.workspaceId, actor.principalId, projectId, viewId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('not_found');
  return row;
}

export async function listSavedViews(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
) {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const { rows } = await client.query<SavedViewRow>(
      `SELECT ${columns} FROM public.project_saved_views
      WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3
      ORDER BY updated_at DESC, id ASC`,
      [current.workspaceId, current.principalId, projectId],
    );
    return savedViewListResponseSchema.parse({
      views: rows.map(toSavedView),
    });
  });
}

export async function getSavedView(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedViewId: string,
) {
  const projectId = uuid(suppliedProjectId);
  const viewId = uuid(suppliedViewId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const row = await findSavedView(client, current, projectId, viewId);
    return savedViewResponseSchema.parse({ view: toSavedView(row) });
  });
}

export async function createSavedView(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  idempotencyKey: string,
  suppliedRequest: SavedViewCreate,
) {
  const projectId = uuid(suppliedProjectId);
  const parsed = savedViewCreateSchema.safeParse(suppliedRequest);
  if (!parsed.success) throw new DomainError('validation_failed');
  const request = parsed.data;

  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    return idempotent(
      client,
      current,
      projectId,
      'create-saved-view',
      idempotencyKey,
      request,
      201,
      savedViewResponseSchema,
      async () => {
        const filters = request.filters ?? {};
        const presentation = request.presentation ?? {};
        const values = [
          current.workspaceId,
          current.principalId,
          projectId,
          request.name,
          filters.lifecycle ?? null,
          filters.assignee ?? null,
          filters.trashed ?? false,
          presentation.surface ?? 'list',
          presentation.list_mode ?? 'tree',
          presentation.board_order ?? 'manual',
          filters.label_ids ?? [],
          filters.triage_bucket ?? null,
        ];
        await currentProof(client, current);
        let saved: SavedViewRow;
        try {
          const { rows } = await client.query<SavedViewRow>(
            `INSERT INTO public.project_saved_views
            (workspace_id, principal_id, project_id, name, lifecycle, assignee, trashed,
              surface, list_mode, board_order, label_ids, triage_bucket)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid[], $12)
            RETURNING ${columns}`,
            values,
          );
          const inserted = rows[0];
          if (!inserted) throw new DomainError('service_unavailable');
          saved = inserted;
        } catch (error) {
          // A duplicate personal name is a validation failure, not a server error.
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === '23505'
          )
            throw new DomainError('validation_failed');
          throw error;
        }
        const view = toSavedView(saved);
        await audit(client, current, 'saved_view_created', view.id, {
          name: view.name,
          filters: view.filters,
          presentation: view.presentation,
          version: view.version,
        });
        return savedViewResponseSchema.parse({ view });
      },
      (result) => result.view.id,
    );
  });
}

export async function updateSavedView(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedViewId: string,
  expectedVersion: number,
  suppliedPatch: SavedViewPatch,
) {
  const projectId = uuid(suppliedProjectId);
  const viewId = uuid(suppliedViewId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const parsed = savedViewPatchSchema.safeParse(suppliedPatch);
  if (!parsed.success) throw new DomainError('validation_failed');
  const patch = parsed.data;

  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const previous = await findSavedView(client, current, projectId, viewId);
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    if (previous.version === MAX_VERSION)
      throw new DomainError('service_unavailable');

    const name = patch.name ?? previous.name;
    const lifecycle =
      patch.filters && patch.filters.lifecycle !== undefined
        ? patch.filters.lifecycle
        : previous.lifecycle;
    const assignee =
      patch.filters && patch.filters.assignee !== undefined
        ? patch.filters.assignee
        : previous.assignee;
    const trashed = patch.filters?.trashed ?? previous.trashed;
    const labelIds =
      patch.filters && patch.filters.label_ids !== undefined
        ? patch.filters.label_ids
        : previous.label_ids;
    const triageBucket =
      patch.filters && patch.filters.triage_bucket !== undefined
        ? patch.filters.triage_bucket
        : previous.triage_bucket;
    const surface = patch.presentation?.surface ?? previous.surface;
    const listMode = patch.presentation?.list_mode ?? previous.list_mode;
    const boardOrder = patch.presentation?.board_order ?? previous.board_order;
    const changedFields: string[] = [];
    if (name !== previous.name) changedFields.push('name');
    if (lifecycle !== previous.lifecycle) changedFields.push('lifecycle');
    if (assignee !== previous.assignee) changedFields.push('assignee');
    if (trashed !== previous.trashed) changedFields.push('trashed');
    if (
      labelIds.length !== previous.label_ids.length ||
      labelIds.some((id, index) => id !== previous.label_ids[index])
    )
      changedFields.push('label_ids');
    if (triageBucket !== previous.triage_bucket)
      changedFields.push('triage_bucket');
    if (surface !== previous.surface) changedFields.push('surface');
    if (listMode !== previous.list_mode) changedFields.push('list_mode');
    if (boardOrder !== previous.board_order) changedFields.push('board_order');
    if (!changedFields.length) {
      return savedViewResponseSchema.parse({
        view: toSavedView(previous),
      });
    }

    await currentProof(client, current);
    let saved: SavedViewRow;
    try {
      const { rows } = await client.query<SavedViewRow>(
        `UPDATE public.project_saved_views
        SET name = $4, lifecycle = $5, assignee = $6, trashed = $7,
          label_ids = $11::uuid[], triage_bucket = $12,
          surface = $8, list_mode = $9, board_order = $10,
          version = version + 1, updated_at = now()
        WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3
          AND id = $13 AND version = $14
        RETURNING ${columns}`,
        [
          current.workspaceId,
          current.principalId,
          projectId,
          name,
          lifecycle,
          assignee,
          trashed,
          surface,
          listMode,
          boardOrder,
          labelIds,
          triageBucket,
          viewId,
          expectedVersion,
        ],
      );
      const updated = rows[0];
      if (!updated) throw new DomainError('conflict_stale_version');
      saved = updated;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === '23505'
      )
        throw new DomainError('validation_failed');
      throw error;
    }
    if (!saved) throw new DomainError('conflict_stale_version');
    const view = toSavedView(saved);
    await audit(client, current, 'saved_view_updated', view.id, {
      changed_fields: changedFields,
      previous_version: previous.version,
      version: view.version,
    });
    return savedViewResponseSchema.parse({ view });
  });
}

export async function removeSavedView(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedViewId: string,
  expectedVersion: number,
) {
  const projectId = uuid(suppliedProjectId);
  const viewId = uuid(suppliedViewId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const previous = await findSavedView(client, current, projectId, viewId);
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    await currentProof(client, current);
    const { rows } = await client.query<{ id: string }>(
      `DELETE FROM public.project_saved_views
      WHERE workspace_id = $1 AND principal_id = $2 AND project_id = $3
        AND id = $4 AND version = $5
      RETURNING id`,
      [
        current.workspaceId,
        current.principalId,
        projectId,
        viewId,
        expectedVersion,
      ],
    );
    if (!rows[0]) throw new DomainError('conflict_stale_version');
    await audit(client, current, 'saved_view_deleted', viewId, {
      previous_version: previous.version,
    });
    return { removed: true };
  });
}
