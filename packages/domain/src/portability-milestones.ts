import type { PoolClient } from 'pg';
import type {
  ExportMilestone,
  ExportTaskMilestoneLink,
  ProjectExportBundle,
  ProjectImportV7Counts,
} from '@arkebraid/contracts';
import { DomainError, MAX_VERSION } from './context.js';
import type {
  ExportMilestoneRow,
  ExportTaskMilestoneLinkRow,
} from './portability-export.js';

/**
 * V7 milestone graph: the authored project milestones and their optional
 * one-per-task memberships, transferred with deterministic scoped identity.
 *
 * Only authored planning content crosses the boundary: name, description,
 * date-only target and archived state. The importing principal is the real
 * local author of every restored milestone and membership row, and the local
 * import instant is its local creation time; a bundle never supplies an actor,
 * a credential or a synthetic user. Source ids are carried only as the
 * deterministic target identity, and the scoped id pairs are disclosed in the
 * project import audit, never authored content.
 *
 * A membership is resolved from the actual source-task-to-target-task map that
 * the create and merge paths already built. A task number alone is never an
 * identity, so a number-only match is refused instead of attaching a milestone
 * to an unrelated local task. Two distinct source tasks that resolve to one
 * target task are ambiguous and refused, exactly like two links for one task.
 *
 * A target task that already carries a different milestone conflicts and is
 * never overwritten. A repeated import, a self-export and an exact repeat
 * merge are no-ops: identical authored content is compared before any write,
 * and the local actor metadata is never part of the comparison.
 *
 * Every row is planned and compared before the first write, so a dry run
 * reports the same additions and a rejection leaves no milestone, membership
 * or audit change behind. Restored memberships are plain scoped rows: they
 * grant no authority and run no work, alert or readiness.
 */

export interface MilestoneGraphArgs {
  client: PoolClient;
  workspaceId: string;
  projectId: string;
  bundle:
    | Extract<ProjectExportBundle, { schema_version: 7 }>
    | Extract<ProjectExportBundle, { schema_version: 8 }>;
  write: boolean;
  detId: (kind: string, oldId: string) => string;
  taskIdOf: Map<string, string>;
  numberMappedTaskIds: Set<string>;
  /**
   * Target task ids this import plans to insert. A link to one of them is the
   * task's initial membership, so it must not bump a version; a link to any
   * other target task is a change to an already-local task.
   */
  plannedTaskIds: Set<string>;
  /**
   * The current importing principal. It is the real local author of every
   * restored milestone and membership row; it is never taken from the bundle.
   */
  authorizerId: string;
  created: ProjectImportV7Counts;
  skipped: ProjectImportV7Counts;
}

interface PlannedMilestone {
  id: string;
  entry: ExportMilestone;
}

interface PlannedLink {
  milestoneId: string;
  taskId: string;
}

/**
 * Bounded source provenance. The milestone table carries no source columns, so
 * the only durable record of where a restored milestone came from is the
 * private `project_imported` audit entry. Source actor and time are
 * observational only: they are never re-applied as local authority, never
 * turned into synthetic users and never copied into authored content.
 */
export const MILESTONE_PROVENANCE_LIMIT = 200;

export interface MilestoneProvenanceEntry {
  source_id: string;
  target_id: string;
  source_created_by_id: string;
  source_created_at: string;
  source_archived_by_id: string | null;
  source_archived_at: string | null;
}

export interface MilestoneLinkProvenanceEntry {
  source_task_id: string;
  target_task_id: string;
  source_milestone_id: string;
  target_milestone_id: string;
  source_created_by_id: string;
  source_created_at: string;
}

export interface MilestoneProvenance {
  milestones: MilestoneProvenanceEntry[];
  task_milestone_links: MilestoneLinkProvenanceEntry[];
  truncated: boolean;
}

/**
 * Authored content only. Revision, actor and archive timestamps are local
 * import metadata and are deliberately not compared, so a repeated import of
 * the same authored milestone is an exact no-op.
 */
function milestoneMatches(
  stored: ExportMilestoneRow,
  entry: ExportMilestone,
): boolean {
  return (
    stored.name === entry.name &&
    stored.description === entry.description &&
    stored.target_date === entry.target_date &&
    stored.state === entry.state
  );
}

export async function importMilestoneGraph(
  args: MilestoneGraphArgs,
): Promise<MilestoneProvenance> {
  const {
    client,
    workspaceId,
    projectId,
    bundle,
    write,
    detId,
    taskIdOf,
    numberMappedTaskIds,
  } = args;

  // ---- validate the incoming graph before anything is planned or written --
  const bundleTaskIds = new Set(bundle.tasks.map((task) => task.id));
  const milestoneIds = new Set<string>();
  for (const milestone of bundle.milestones) {
    if (milestoneIds.has(milestone.id))
      throw new DomainError('validation_failed');
    milestoneIds.add(milestone.id);
  }
  const bundleLinkedTasks = new Set<string>();
  for (const link of bundle.task_milestone_links) {
    if (!milestoneIds.has(link.milestone_id))
      throw new DomainError('validation_failed');
    if (!bundleTaskIds.has(link.task_id))
      throw new DomainError('validation_failed');
    if (bundleLinkedTasks.has(link.task_id))
      throw new DomainError('validation_failed');
    bundleLinkedTasks.add(link.task_id);
  }

  // ---- load the exact target rows the bundle may match against ------------
  const storedMilestones = new Map<string, ExportMilestoneRow>();
  const milestoneRows = await client.query<ExportMilestoneRow>(
    `SELECT id, name, description, target_date::text AS target_date, state,
            version, created_by_id, archived_by_id,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
            to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at_iso
     FROM public.project_milestones
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  for (const row of milestoneRows.rows) storedMilestones.set(row.id, row);

  /** Resolved target task id -> the milestone it already carries. */
  const existingLinkTask = new Map<string, string>();
  const linkRows = await client.query<ExportTaskMilestoneLinkRow>(
    `SELECT milestone_id, task_id, created_by_id,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
     FROM public.task_milestone_links
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  for (const row of linkRows.rows)
    existingLinkTask.set(row.task_id, row.milestone_id);

  // ---- plan every row before the first write ------------------------------
  const plannedMilestones: PlannedMilestone[] = [];
  const plannedLinks: PlannedLink[] = [];
  const resolvedMilestoneId = new Map<string, string>();
  const reservedMilestoneIds = new Set<string>();
  const provenance: MilestoneProvenance = {
    milestones: [],
    task_milestone_links: [],
    truncated: false,
  };
  const recordMilestoneProvenance = (
    entry: ExportMilestone,
    targetId: string,
  ): void => {
    if (provenance.milestones.length >= MILESTONE_PROVENANCE_LIMIT) {
      provenance.truncated = true;
      return;
    }
    provenance.milestones.push({
      source_id: entry.id,
      target_id: targetId,
      source_created_by_id: entry.created_by_id,
      source_created_at: entry.created_at,
      source_archived_by_id: entry.archived_by_id,
      source_archived_at: entry.archived_at,
    });
  };

  for (const entry of bundle.milestones) {
    const candidate = detId('milestone', entry.id);
    const stored =
      storedMilestones.get(entry.id) ?? storedMilestones.get(candidate);
    if (stored !== undefined) {
      if (reservedMilestoneIds.has(stored.id))
        throw new DomainError('validation_failed');
      if (!milestoneMatches(stored, entry))
        throw new DomainError('validation_failed');
      reservedMilestoneIds.add(stored.id);
      resolvedMilestoneId.set(entry.id, stored.id);
      recordMilestoneProvenance(entry, stored.id);
      args.skipped.milestones += 1;
      continue;
    }
    if (reservedMilestoneIds.has(candidate))
      throw new DomainError('validation_failed');
    reservedMilestoneIds.add(candidate);
    resolvedMilestoneId.set(entry.id, candidate);
    recordMilestoneProvenance(entry, candidate);
    plannedMilestones.push({ id: candidate, entry });
    args.created.milestones += 1;
  }

  const assignedTasks = new Set<string>();
  /** Already-local target tasks whose membership representation changes. */
  const changedTasks = new Set<string>();
  const recordLinkProvenance = (
    entry: ExportTaskMilestoneLink,
    targetTaskId: string,
    targetMilestoneId: string,
  ): void => {
    if (provenance.task_milestone_links.length >= MILESTONE_PROVENANCE_LIMIT) {
      provenance.truncated = true;
      return;
    }
    provenance.task_milestone_links.push({
      source_task_id: entry.task_id,
      target_task_id: targetTaskId,
      source_milestone_id: entry.milestone_id,
      target_milestone_id: targetMilestoneId,
      source_created_by_id: entry.created_by_id,
      source_created_at: entry.created_at,
    });
  };
  for (const entry of bundle.task_milestone_links) {
    const mappedTask = taskIdOf.get(entry.task_id);
    if (mappedTask === undefined || numberMappedTaskIds.has(entry.task_id))
      throw new DomainError('validation_failed');
    const milestoneId = resolvedMilestoneId.get(entry.milestone_id);
    if (milestoneId === undefined) throw new DomainError('service_unavailable');
    // Two distinct source tasks may resolve to one target task; that is an
    // ambiguous assignment and must never silently pick one.
    if (assignedTasks.has(mappedTask))
      throw new DomainError('validation_failed');
    assignedTasks.add(mappedTask);
    const existing = existingLinkTask.get(mappedTask);
    if (existing !== undefined) {
      if (existing !== milestoneId) throw new DomainError('validation_failed');
      args.skipped.task_milestone_links += 1;
      recordLinkProvenance(entry, mappedTask, milestoneId);
      continue;
    }
    plannedLinks.push({ milestoneId, taskId: mappedTask });
    args.created.task_milestone_links += 1;
    // A newly applied link to an already-local target task changes the scoped
    // membership representation (GET /tasks/{task_id}/milestone), so its task
    // version must advance once. A task this import inserts already begins
    // with its initial membership and is never bumped.
    if (!args.plannedTaskIds.has(mappedTask)) changedTasks.add(mappedTask);
    recordLinkProvenance(entry, mappedTask, milestoneId);
  }

  // The established max-version guard runs in preview and apply alike: an
  // already-local task cannot be bumped past the version ceiling.
  for (const taskId of changedTasks) {
    const current = await client.query<{ version: number }>(
      `SELECT version FROM public.tasks
       WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
      [workspaceId, projectId, taskId],
    );
    const row = current.rows[0];
    if (row === undefined) throw new DomainError('not_found');
    if (row.version >= MAX_VERSION)
      throw new DomainError('service_unavailable');
  }

  if (!write) return provenance;

  // ---- apply ---------------------------------------------------------------
  // Milestones first so the membership rows satisfy their scoped composite
  // foreign key inside this same locked transaction. An archived milestone
  // carries the local import archive metadata, never a bundle actor.
  const importedAt = new Date().toISOString();
  for (const planned of plannedMilestones) {
    const archived = planned.entry.state === 'archived';
    await client.query(
      `INSERT INTO public.project_milestones
       (id, workspace_id, project_id, name, description, target_date, state,
        version, created_by_id, created_at, archived_at, archived_by_id)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7,1,$8,$9,$10,$11)`,
      [
        planned.id,
        workspaceId,
        projectId,
        planned.entry.name,
        planned.entry.description,
        planned.entry.target_date,
        planned.entry.state,
        args.authorizerId,
        importedAt,
        archived ? importedAt : null,
        archived ? args.authorizerId : null,
      ],
    );
  }

  for (const planned of plannedLinks) {
    await client.query(
      `INSERT INTO public.task_milestone_links
       (workspace_id, project_id, task_id, milestone_id, created_by_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        workspaceId,
        projectId,
        planned.taskId,
        planned.milestoneId,
        args.authorizerId,
        importedAt,
      ],
    );
  }

  // Exactly one version/updated_at advance per changed already-local target
  // task, in the same project transaction. Lifecycle, active claim generation,
  // acceptance criteria and pending review are untouched.
  for (const taskId of changedTasks) {
    const bumped = await client.query(
      `UPDATE public.tasks SET version = version + 1, updated_at = clock_timestamp()
       WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version < $4`,
      [workspaceId, projectId, taskId, MAX_VERSION],
    );
    if ((bumped.rowCount ?? 0) !== 1)
      throw new DomainError('service_unavailable');
  }

  return provenance;
}
