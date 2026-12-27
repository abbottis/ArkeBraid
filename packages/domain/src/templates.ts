import type { PoolClient } from 'pg';
import {
  templateArchiveInputSchema,
  templateDocumentSchema,
  templateImportInputSchema,
  templateListQuerySchema,
  templateListResponseSchema,
  templatePatchInputSchema,
  templateProjectCaptureInputSchema,
  templateRecordSchema,
  templateTaskCaptureInputSchema,
  idempotencyKeySchema,
  templateFormat,
  templateSchemaVersion,
  validateTemplateDocument,
  type TemplateArchiveInput,
  type TemplateDocument,
  type TemplateListResponse,
  type TemplatePatchInput,
  type TemplateProjectCaptureInput,
  type TemplateRecord,
  type TemplateSummary,
  type TemplateTaskCaptureInput,
  type TemplateTaskNode,
  type TemplateDependency,
  type TemplateExternalEdge,
  type TemplateLabel,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  MAX_VERSION,
  uuid,
  type Actor,
  type Pool,
  type ProjectRow,
} from './context.js';
import {
  audit,
  idempotent,
  parsed,
  writable,
  type WriteResult,
} from './core.js';
import { cursor, encode, fingerprint, pageInput } from './pagination.js';

/**
 * Inert template domain (WP12 slice 2A).
 *
 * Capture, import, read, export and metadata/archive are deliberately
 * side-effect free beyond the `task_templates` row and its private audit row:
 * no task, policy, activity projection, webhook or schedule is created. An
 * imported portable document is stored verbatim as an immutable snapshot;
 * metadata changes never touch `payload`, `kind`, identity or scope.
 *
 * Every operation is project-scoped. Reads use the ordinary shared project
 * read check (so a named agent with an existing read grant may read); writes
 * require a strong human session with ordinary project write, the project
 * lock, a current proof and a writable project before any write or replay.
 */

const TEMPLATE_COLUMNS = `id, workspace_id, project_id, kind, state, name, description,
  payload_format, payload_version, payload, version, created_by_id,
  created_at, updated_at, archived_at, archived_by_id,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;

/** List reads never materialize the immutable payload. */
const TEMPLATE_SUMMARY_COLUMNS = `id, workspace_id, project_id, kind, state, name, description,
  version, created_by_id, created_at, updated_at, archived_at, archived_by_id,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;

const TASK_PLAN_COLUMNS = `id, parent_id, title, description, acceptance_criteria,
  priority, pull_enabled, due_date::text AS due_date, position`;

interface TemplateRow {
  id: string;
  workspace_id: string;
  project_id: string;
  kind: 'task' | 'project';
  state: 'active' | 'archived';
  name: string;
  description: string;
  payload_format: string;
  payload_version: number;
  payload: unknown;
  version: number;
  created_by_id: string;
  created_at: Date | string;
  updated_at: Date | string;
  archived_at: Date | string | null;
  archived_by_id: string | null;
  cursor_created_at: string;
}

interface TaskPlanRow {
  id: string;
  parent_id: string | null;
  title: string;
  description: string;
  acceptance_criteria: string;
  priority: TemplateTaskNode['priority'];
  pull_enabled: boolean;
  due_date: string | null;
  position: number;
}

interface InternalEdgeRow {
  dependent_task_id: string;
  prerequisite_task_id: string;
}

interface ExternalMarkerRow {
  node_id: string;
  direction: TemplateExternalEdge['direction'];
}

interface TaskLabelRow {
  task_id: string;
  label_id: string;
  name: string;
  color: TemplateLabel['color'];
  description: string;
}

const iso = (value: Date | string) => new Date(value).toISOString();

function templateRecord(row: TemplateRow): TemplateRecord {
  const payload = parsed(templateDocumentSchema, row.payload);
  const check = validateTemplateDocument(payload);
  if (!check.ok) throw new DomainError('service_unavailable');
  return {
    id: row.id,
    project_id: row.project_id,
    kind: row.kind,
    state: row.state,
    name: row.name,
    description: row.description,
    version: row.version,
    created_by_id: row.created_by_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    archived_at: row.archived_at === null ? null : iso(row.archived_at),
    archived_by_id: row.archived_by_id,
    payload,
  };
}

function templateSummary(row: TemplateRow): TemplateSummary {
  return {
    id: row.id,
    project_id: row.project_id,
    kind: row.kind,
    state: row.state,
    name: row.name,
    description: row.description,
    version: row.version,
    created_by_id: row.created_by_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    archived_at: row.archived_at === null ? null : iso(row.archived_at),
    archived_by_id: row.archived_by_id,
  };
}

/** The immutable snapshot's authoring checks run on every read. */
function parseDocument(document: unknown): TemplateDocument {
  const value = parsed(templateDocumentSchema, document);
  const check = validateTemplateDocument(value);
  if (!check.ok) throw new DomainError('validation_failed');
  return value;
}

async function templateRow(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  templateId: string,
  write = false,
): Promise<TemplateRow> {
  const result = await client.query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM public.task_templates
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3${
      write ? ' FOR UPDATE' : ''
    }`,
    [actor.workspaceId, projectId, templateId],
  );
  if (result.rows[0] === undefined) throw new DomainError('not_found');
  return result.rows[0];
}

function insertTemplate(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  kind: 'task' | 'project',
  document: TemplateDocument,
): Promise<TemplateRow> {
  return client
    .query<TemplateRow>(
      `INSERT INTO public.task_templates
        (workspace_id, project_id, kind, name, description, payload, version, created_by_id)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,1,$7)
      RETURNING ${TEMPLATE_COLUMNS}`,
      [
        actor.workspaceId,
        projectId,
        kind,
        document.name,
        document.description,
        JSON.stringify(document),
        actor.principalId,
      ],
    )
    .then((result) => {
      if (result.rows[0] === undefined)
        throw new DomainError('service_unavailable');
      return result.rows[0];
    });
}

interface Plan {
  nodes: TaskPlanRow[];
  dependencies: TemplateDependency[];
  externalEdges: TemplateExternalEdge[];
  labels: TemplateLabel[];
  labelsByTask: Map<string, string[]>;
}

function planDocument(
  kind: 'task' | 'project',
  name: string,
  description: string,
  project: ProjectRow | null,
  plan: Plan,
): TemplateDocument {
  const nodeKey = new Map<string, string>();
  plan.nodes.forEach((row, index) => nodeKey.set(row.id, `n${index + 1}`));
  const nodes: TemplateTaskNode[] = plan.nodes.map((row) => ({
    key: nodeKey.get(row.id) as string,
    title: row.title,
    description: row.description,
    acceptance_criteria: row.acceptance_criteria,
    priority: row.priority,
    pull_enabled: row.pull_enabled,
    due_date: row.due_date,
    position: row.position,
    parent:
      row.parent_id === null ? null : (nodeKey.get(row.parent_id) ?? null),
    labels: plan.labelsByTask.get(row.id) ?? [],
  }));
  return parsed(templateDocumentSchema, {
    format: templateFormat,
    schema_version: templateSchemaVersion,
    kind,
    name,
    description,
    ...(kind === 'project' && project !== null
      ? {
          project: {
            name: project.name,
            description: project.description,
            objective: project.objective,
            working_rules: project.working_rules,
          },
        }
      : {}),
    labels: plan.labels,
    nodes,
    dependencies: plan.dependencies,
    external_edges: plan.externalEdges,
  });
}

function dependencyPlan(
  nodes: TaskPlanRow[],
  rows: InternalEdgeRow[],
  markers: ExternalMarkerRow[],
): Pick<Plan, 'dependencies' | 'externalEdges'> {
  const nodeKey = new Map<string, string>();
  nodes.forEach((row, index) => nodeKey.set(row.id, `n${index + 1}`));
  const dependencies = rows.map((row) => ({
    prerequisite: nodeKey.get(row.prerequisite_task_id) as string,
    dependent: nodeKey.get(row.dependent_task_id) as string,
  }));
  dependencies.sort((a, b) =>
    a.prerequisite === b.prerequisite
      ? a.dependent.localeCompare(b.dependent)
      : a.prerequisite.localeCompare(b.prerequisite),
  );
  const externalEdges: TemplateExternalEdge[] = markers
    .map((marker) => ({
      node: nodeKey.get(marker.node_id) as string,
      direction: marker.direction,
    }))
    .sort((a, b) =>
      a.node === b.node
        ? a.direction.localeCompare(b.direction)
        : a.node.localeCompare(b.node),
    );
  return { dependencies, externalEdges };
}

async function labelPlan(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  nodes: TaskPlanRow[],
): Promise<Pick<Plan, 'labels' | 'labelsByTask'>> {
  if (nodes.length === 0) return { labels: [], labelsByTask: new Map() };
  const ids = nodes.map((node) => node.id);
  const result = await client.query<TaskLabelRow>(
    `SELECT tl.task_id, pl.id AS label_id, pl.name, pl.color, pl.description
    FROM public.task_labels AS tl
    JOIN public.project_labels AS pl
      ON pl.workspace_id=tl.workspace_id AND pl.project_id=tl.project_id
      AND pl.id=tl.label_id
    WHERE tl.workspace_id=$1 AND tl.project_id=$2 AND tl.task_id=ANY($3::uuid[])
    ORDER BY lower(pl.name), pl.id, tl.task_id
    LIMIT $4`,
    [actor.workspaceId, projectId, ids, 1_001],
  );
  if (result.rows.length > 1_000) throw new DomainError('validation_failed');
  const labelKey = new Map<string, string>();
  const labels: TemplateLabel[] = [];
  const labelsByTask = new Map<string, string[]>();
  for (const row of result.rows) {
    let key = labelKey.get(row.label_id);
    if (key === undefined) {
      if (labels.length >= 20) throw new DomainError('validation_failed');
      key = `l${labels.length + 1}`;
      labelKey.set(row.label_id, key);
      labels.push({
        key,
        name: row.name,
        color: row.color,
        description: row.description,
      });
    }
    const assigned = labelsByTask.get(row.task_id) ?? [];
    if (assigned.length >= 20) throw new DomainError('validation_failed');
    assigned.push(key);
    labelsByTask.set(row.task_id, assigned);
  }
  return { labels, labelsByTask };
}

async function dependencyRows(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  nodes: TaskPlanRow[],
): Promise<{ rows: InternalEdgeRow[]; markers: ExternalMarkerRow[] }> {
  if (nodes.length === 0) return { rows: [], markers: [] };
  const ids = nodes.map((node) => node.id);
  const internal = await client.query<InternalEdgeRow>(
    `SELECT dependent_task_id, prerequisite_task_id
    FROM public.task_dependencies
    WHERE workspace_id=$1 AND project_id=$2
      AND dependent_task_id=ANY($3::uuid[])
      AND prerequisite_task_id=ANY($3::uuid[])
    ORDER BY dependent_task_id, prerequisite_task_id
    LIMIT $4`,
    [actor.workspaceId, projectId, ids, 201],
  );
  if (internal.rows.length > 200) throw new DomainError('validation_failed');
  // One marker per selected node and direction. External identifiers never
  // leave the database and no raw external edge count reaches the domain.
  const external = await client.query<ExternalMarkerRow>(
    `SELECT marker.node_id, marker.direction
    FROM (
      SELECT selected.node_id, 'prerequisite'::text AS direction
      FROM unnest($3::uuid[]) AS selected(node_id)
      WHERE EXISTS (
        SELECT 1 FROM public.task_dependencies AS d
        WHERE d.workspace_id=$1 AND d.project_id=$2
          AND d.dependent_task_id=selected.node_id
          AND NOT (d.prerequisite_task_id=ANY($3::uuid[]))
      )
      UNION ALL
      SELECT selected.node_id, 'dependent'::text AS direction
      FROM unnest($3::uuid[]) AS selected(node_id)
      WHERE EXISTS (
        SELECT 1 FROM public.task_dependencies AS d
        WHERE d.workspace_id=$1 AND d.prerequisite_project_id=$2
          AND d.prerequisite_task_id=selected.node_id
          AND NOT (d.dependent_task_id=ANY($3::uuid[]))
      )
    ) AS marker
    ORDER BY marker.node_id, marker.direction
    LIMIT $4`,
    [actor.workspaceId, projectId, ids, 101],
  );
  if (external.rows.length > 100) throw new DomainError('validation_failed');
  return { rows: internal.rows, markers: external.rows };
}

async function taskSubtree(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<TaskPlanRow[]> {
  const root = await client.query<TaskPlanRow>(
    `SELECT ${TASK_PLAN_COLUMNS} FROM public.tasks
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND trashed_at IS NULL`,
    [actor.workspaceId, projectId, taskId],
  );
  const first = root.rows[0];
  if (first === undefined) throw new DomainError('not_found');
  // The selected root is the top of the portable subtree even when the live
  // task sits under an ancestor outside the selection. Never copy the
  // ancestor id; descendants keep their internal parent refs.
  const nodes: TaskPlanRow[] = [{ ...first, parent_id: null }];
  let frontier = [first.id];
  let depth = 1;
  while (frontier.length > 0) {
    if (depth >= 8) {
      const extra = await children(client, actor, projectId, frontier, 1);
      if (extra.length > 0) throw new DomainError('validation_failed');
      break;
    }
    const remaining = 50 - nodes.length;
    const rows = await children(
      client,
      actor,
      projectId,
      frontier,
      remaining <= 0 ? 1 : remaining + 1,
    );
    if (rows.length > Math.max(remaining, 0))
      throw new DomainError('validation_failed');
    if (rows.length === 0) break;
    nodes.push(...rows);
    frontier = rows.map((row) => row.id);
    depth += 1;
  }
  return nodes;
}

function children(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  frontier: string[],
  limit: number,
): Promise<TaskPlanRow[]> {
  return client
    .query<TaskPlanRow>(
      `SELECT ${TASK_PLAN_COLUMNS} FROM public.tasks
      WHERE workspace_id=$1 AND project_id=$2 AND parent_id=ANY($3::uuid[])
        AND trashed_at IS NULL
      ORDER BY position, id
      LIMIT $4`,
      [actor.workspaceId, projectId, frontier, limit],
    )
    .then((result) => result.rows);
}

async function projectPlan(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<TaskPlanRow[]> {
  const result = await client.query<TaskPlanRow>(
    `SELECT ${TASK_PLAN_COLUMNS} FROM public.tasks
    WHERE workspace_id=$1 AND project_id=$2 AND trashed_at IS NULL
    ORDER BY position, id
    LIMIT $3`,
    [actor.workspaceId, projectId, 51],
  );
  if (result.rows.length > 50) throw new DomainError('validation_failed');
  const selected = new Set(result.rows.map((row) => row.id));
  for (const row of result.rows) {
    if (row.parent_id !== null && !selected.has(row.parent_id))
      throw new DomainError('validation_failed');
  }
  return result.rows;
}

async function buildPlan(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  nodes: TaskPlanRow[],
): Promise<Plan> {
  const selected = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    if (node.parent_id !== null && !selected.has(node.parent_id))
      throw new DomainError('validation_failed');
  }
  const { rows, markers } = await dependencyRows(
    client,
    actor,
    projectId,
    nodes,
  );
  const { dependencies, externalEdges } = dependencyPlan(nodes, rows, markers);
  const { labels, labelsByTask } = await labelPlan(
    client,
    actor,
    projectId,
    nodes,
  );
  return {
    nodes,
    dependencies,
    externalEdges,
    labels,
    labelsByTask,
  };
}

async function insertCaptured(
  client: PoolClient,
  actor: Actor,
  project: ProjectRow,
  kind: 'task' | 'project',
  document: TemplateDocument,
  event: string,
): Promise<TemplateRow> {
  const row = await insertTemplate(client, actor, project.id, kind, document);
  const saved = templateRecord(row);
  await audit(client, actor, event, saved.id, {
    project_id: project.id,
    kind,
    version: saved.version,
  });
  return row;
}

function assertHuman(actor: Actor): void {
  if (actor.proof.kind !== 'session') throw new DomainError('forbidden');
}

export async function captureTaskTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: TemplateTaskCaptureInput,
): Promise<WriteResult<TemplateRecord>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(templateTaskCaptureInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'template.capture',
      key,
      { project_id: projectId, ...input },
      201,
      templateRecordSchema,
      async () => {
        await currentProof(client, current);
        const nodes = await taskSubtree(
          client,
          current,
          projectId,
          input.task_id,
        );
        const plan = await buildPlan(client, current, projectId, nodes);
        const root = nodes[0] as TaskPlanRow;
        const document = parseDocument(
          planDocument(
            'task',
            input.name ?? root.title,
            input.description ?? '',
            null,
            plan,
          ),
        );
        const row = await insertCaptured(
          client,
          current,
          project,
          'task',
          document,
          'template_captured',
        );
        return templateRecord(row);
      },
    );
  });
}

export async function captureProjectTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: TemplateProjectCaptureInput,
): Promise<WriteResult<TemplateRecord>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(templateProjectCaptureInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'template.capture',
      key,
      { project_id: projectId, kind: 'project', ...input },
      201,
      templateRecordSchema,
      async () => {
        await currentProof(client, current);
        const nodes = await projectPlan(client, current, projectId);
        const plan = await buildPlan(client, current, projectId, nodes);
        const document = parseDocument(
          planDocument(
            'project',
            input.name ?? project.name,
            input.description ?? '',
            project,
            plan,
          ),
        );
        const row = await insertCaptured(
          client,
          current,
          project,
          'project',
          document,
          'template_captured',
        );
        return templateRecord(row);
      },
    );
  });
}

export async function importTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  supplied: { document: unknown },
): Promise<WriteResult<TemplateRecord>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(templateImportInputSchema, supplied);
  const document = parseDocument(input.document);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'template.import',
      key,
      { project_id: projectId, document },
      201,
      templateRecordSchema,
      async () => {
        await currentProof(client, current);
        const row = await insertCaptured(
          client,
          current,
          project,
          document.kind,
          document,
          'template_imported',
        );
        return templateRecord(row);
      },
    );
  });
}

export async function getTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedTemplateId: string,
): Promise<TemplateRecord> {
  const projectId = uuid(suppliedProjectId);
  const templateId = uuid(suppliedTemplateId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    return templateRecord(
      await templateRow(client, current, projectId, templateId),
    );
  });
}

export async function exportTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedTemplateId: string,
): Promise<TemplateDocument> {
  const projectId = uuid(suppliedProjectId);
  const templateId = uuid(suppliedTemplateId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const row = await templateRow(client, current, projectId, templateId);
    const stored = parsed(templateDocumentSchema, row.payload);
    const check = validateTemplateDocument(stored);
    if (!check.ok) throw new DomainError('service_unavailable');
    const overlaid = parsed(templateDocumentSchema, {
      ...stored,
      name: row.name,
      description: row.description,
    });
    const overlaidCheck = validateTemplateDocument(overlaid);
    if (!overlaidCheck.ok) throw new DomainError('service_unavailable');
    return overlaid;
  });
}

export async function listTemplates(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
): Promise<TemplateListResponse> {
  const projectId = uuid(suppliedProjectId);
  const page = pageInput(templateListQuerySchema, supplied);
  const archived = page.archived ?? false;
  const bound = fingerprint(actor, projectId, 'template-list', { archived });
  const after = cursor(page.cursor, bound, 'time');
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const result = await client.query<TemplateRow>(
      `SELECT ${TEMPLATE_SUMMARY_COLUMNS} FROM public.task_templates
      WHERE workspace_id=$1 AND project_id=$2 AND ($3::boolean OR state='active')
        AND ($4::timestamptz IS NULL OR (created_at,id)<($4,$5::uuid))
      ORDER BY created_at DESC NULLS LAST, id DESC NULLS LAST
      LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        archived,
        after !== null && 'at' in after ? after.at : null,
        after !== null && 'id' in after ? after.id : null,
        page.limit + 1,
      ],
    );
    const rows = result.rows.slice(0, page.limit);
    const last = rows[rows.length - 1];
    const next =
      result.rows.length > page.limit && last !== undefined
        ? encode({ f: bound, at: last.cursor_created_at, id: last.id })
        : null;
    return templateListResponseSchema.parse({
      templates: rows.map(templateSummary),
      returned: rows.length,
      next_cursor: next,
    });
  });
}

export async function updateTemplate(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedTemplateId: string,
  supplied: TemplatePatchInput,
): Promise<TemplateRecord> {
  const projectId = uuid(suppliedProjectId);
  const templateId = uuid(suppliedTemplateId);
  const input = parsed(templatePatchInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    await currentProof(client, current);
    const row = await templateRow(client, current, projectId, templateId, true);
    if (row.version !== input.expected_version)
      throw new DomainError('conflict_stale_version');
    if (row.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    const name = input.name ?? row.name;
    const description = input.description ?? row.description;
    // A metadata edit changes the standalone export overlay, so the exact
    // overlaid document must stay inside the portable size and graph bounds.
    const stored = parsed(templateDocumentSchema, row.payload);
    const storedCheck = validateTemplateDocument(stored);
    if (!storedCheck.ok) throw new DomainError('service_unavailable');
    const overlaid = parsed(templateDocumentSchema, {
      ...stored,
      name,
      description,
    });
    const overlaidCheck = validateTemplateDocument(overlaid);
    if (!overlaidCheck.ok) throw new DomainError('validation_failed');
    const updated = await client.query<TemplateRow>(
      `UPDATE public.task_templates
      SET name=$4, description=$5, version=version+1, updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$6
      RETURNING ${TEMPLATE_COLUMNS}`,
      [
        current.workspaceId,
        projectId,
        templateId,
        name,
        description,
        input.expected_version,
      ],
    );
    if (updated.rows[0] === undefined)
      throw new DomainError('conflict_stale_version');
    const saved = templateRecord(updated.rows[0]);
    await audit(client, current, 'template_metadata_updated', saved.id, {
      project_id: projectId,
      version: saved.version,
    });
    return saved;
  });
}

export async function setTemplateArchived(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedTemplateId: string,
  supplied: TemplateArchiveInput,
): Promise<TemplateRecord> {
  const projectId = uuid(suppliedProjectId);
  const templateId = uuid(suppliedTemplateId);
  const input = parsed(templateArchiveInputSchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    assertHuman(current);
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
    );
    writable(project);
    await currentProof(client, current);
    const row = await templateRow(client, current, projectId, templateId, true);
    if (row.version !== input.expected_version)
      throw new DomainError('conflict_stale_version');
    const desired = input.archived ? 'archived' : 'active';
    if (row.state === desired) return templateRecord(row);
    if (row.version === MAX_VERSION)
      throw new DomainError('service_unavailable');
    const updated = await client.query<TemplateRow>(
      `UPDATE public.task_templates
      SET state=$4, archived_at=$5, archived_by_id=$6, version=version+1,
        updated_at=clock_timestamp()
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$7
      RETURNING ${TEMPLATE_COLUMNS}`,
      [
        current.workspaceId,
        projectId,
        templateId,
        desired,
        input.archived ? new Date().toISOString() : null,
        input.archived ? current.principalId : null,
        input.expected_version,
      ],
    );
    if (updated.rows[0] === undefined)
      throw new DomainError('conflict_stale_version');
    const saved = templateRecord(updated.rows[0]);
    await audit(
      client,
      current,
      input.archived ? 'template_archived' : 'template_restored',
      saved.id,
      { project_id: projectId, version: saved.version },
    );
    return saved;
  });
}
