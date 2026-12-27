import type { PoolClient } from 'pg';
import {
  contextSnapshotMetadataSchema,
  contextSnapshotSectionLimit,
  contextSnapshotSchemaVersion,
  type ContextSnapshotSection,
} from '@arkebraid/contracts';
import { type Actor, DomainError } from './context.js';

/**
 * WP14: the single capture of bounded, immutable context-snapshot metadata.
 *
 * `captureContextSnapshot` runs inside the fresh-claim transaction, immediately
 * after the canonical project lock and the claim insert. It reads only
 * identifiers and revisions through existing scoped projections, bounds every
 * selection with `LIMIT + 1` before assembling, and inserts exactly one row.
 * It never reads or copies authored text, titles, descriptions, acceptance
 * criteria, URLs, peer/project identifiers, credentials or audit/outbox
 * content, and it never queries the legacy working-rule or acceptance-criteria
 * columns. Because the snapshot is assembled from bounded reads and written in
 * one statement, it cannot later continue a live query.
 */

export interface ContextSnapshotScope {
  projectId: string;
  projectVersion: number;
  taskId: string;
  taskVersion: number;
  generation: string;
}

interface ClaimRow {
  acknowledged_handoff_id: string | null;
}

interface Bounded<T> {
  refs: T[];
  truncated: boolean;
}

const sectionLimit = contextSnapshotSectionLimit;
const queryLimit = sectionLimit + 1;

function bounded<T>(rows: readonly T[]): Bounded<T> {
  return {
    refs: rows.slice(0, sectionLimit),
    truncated: rows.length > sectionLimit,
  };
}

async function readClaim(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
  generation: string,
  principalId: string,
): Promise<ClaimRow> {
  const { rows } = await client.query<ClaimRow>(
    `SELECT acknowledged_handoff_id
       FROM public.claims
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
        AND generation=$4 AND principal_id=$5`,
    [workspaceId, projectId, taskId, generation, principalId],
  );
  const claim = rows[0];
  // The caller acquired this exact generation as this principal in the same
  // locked transaction, so a missing row is an invariant violation and must
  // roll the claim back rather than fabricate an author or timestamp. The
  // insert's composite foreign key remains the independent database invariant.
  if (claim === undefined) throw new DomainError('validation_failed');
  return claim;
}

async function readDecisions(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<Bounded<{ id: string; revision: number }>> {
  const { rows } = await client.query<{ id: string; revision: number }>(
    `SELECT id, revision FROM public.decisions
      WHERE workspace_id=$1 AND project_id=$2 AND state='accepted'
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [workspaceId, projectId, queryLimit],
  );
  const { refs, truncated } = bounded(rows);
  return {
    refs: refs.map((row) => ({ id: row.id, revision: row.revision })),
    truncated,
  };
}

async function readDependencies(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
): Promise<Bounded<{ prerequisite_task_id: string; satisfied: boolean }>> {
  const { rows } = await client.query<{
    prerequisite_task_id: string;
    satisfied: boolean;
  }>(
    `SELECT d.prerequisite_task_id AS prerequisite_task_id,
            (p.lifecycle = 'done' AND p.trashed_at IS NULL) AS satisfied
       FROM public.task_dependencies d
       JOIN public.tasks p
         ON p.workspace_id = d.workspace_id
        AND p.project_id = d.prerequisite_project_id
        AND p.id = d.prerequisite_task_id
      WHERE d.workspace_id=$1 AND d.project_id=$2 AND d.dependent_task_id=$3
        AND d.prerequisite_project_id=$2
      ORDER BY d.prerequisite_task_id ASC
      LIMIT $4`,
    [workspaceId, projectId, taskId, queryLimit],
  );
  return bounded(rows);
}

async function hasCrossProjectDependency(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
): Promise<boolean> {
  // Only aggregate presence is retained: a bounded EXISTS with no peer id,
  // project id, version, lifecycle or title is read or stored.
  const { rows } = await client.query<{ present: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM public.task_dependencies
         WHERE workspace_id=$1 AND project_id=$2 AND dependent_task_id=$3
           AND prerequisite_project_id <> $2
      ) AS present`,
    [workspaceId, projectId, taskId],
  );
  return rows[0]?.present ?? false;
}

async function readHandoff(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
  handoffId: string | null,
): Promise<{ refs: { progress_id: string }[]; missing: boolean }> {
  if (handoffId === null) return { refs: [], missing: false };
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM public.task_progress
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4
        AND kind='handoff'`,
    [workspaceId, projectId, taskId, handoffId],
  );
  const row = rows[0];
  if (row === undefined) return { refs: [], missing: true };
  return { refs: [{ progress_id: row.id }], missing: false };
}

async function readArtifacts(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
): Promise<Bounded<{ artifact_id: string }>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM public.task_external_links
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
      ORDER BY created_at ASC, id ASC
      LIMIT $4`,
    [workspaceId, projectId, taskId, queryLimit],
  );
  const { refs, truncated } = bounded(rows);
  return { refs: refs.map((row) => ({ artifact_id: row.id })), truncated };
}

async function readEvidence(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
): Promise<Bounded<{ evidence_id: string }>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM public.task_evidence
      WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
      ORDER BY task_version ASC, id ASC
      LIMIT $4`,
    [workspaceId, projectId, taskId, queryLimit],
  );
  const { refs, truncated } = bounded(rows);
  return { refs: refs.map((row) => ({ evidence_id: row.id })), truncated };
}

/**
 * Capture one immutable metadata record for a freshly acquired claim. The
 * caller must already hold the canonical project lock and must invoke this
 * inside the same transaction and idempotency boundary as the claim insert.
 */
export async function captureContextSnapshot(
  client: PoolClient,
  actor: Actor,
  scope: ContextSnapshotScope,
): Promise<void> {
  const workspaceId = actor.workspaceId;
  const claim = await readClaim(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
    scope.generation,
    actor.principalId,
  );
  const decisions = await readDecisions(client, workspaceId, scope.projectId);
  const dependencies = await readDependencies(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
  );
  const redactedCrossProject = await hasCrossProjectDependency(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
  );
  const handoff = await readHandoff(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
    claim.acknowledged_handoff_id,
  );
  const artifacts = await readArtifacts(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
  );
  const evidence = await readEvidence(
    client,
    workspaceId,
    scope.projectId,
    scope.taskId,
  );

  const truncatedSections: ContextSnapshotSection[] = [];
  if (decisions.truncated) truncatedSections.push('decisions');
  if (dependencies.truncated) truncatedSections.push('dependencies');
  if (artifacts.truncated) truncatedSections.push('artifacts');
  if (evidence.truncated) truncatedSections.push('evidence');

  const metadata = contextSnapshotMetadataSchema.parse({
    decisions: decisions.refs,
    dependencies: dependencies.refs,
    handoffs: handoff.refs,
    artifacts: artifacts.refs,
    evidence: evidence.refs,
    redacted_cross_project: redactedCrossProject,
    truncated_sections: truncatedSections,
    missing_sections: handoff.missing ? ['handoffs'] : [],
  });

  const inserted = await client.query(
    // The author and capture time are read from the same fully scoped claims
    // row in the insert itself, so PostgreSQL keeps the exact claim timestamp
    // (microseconds) instead of a JS Date round-trip.
    `INSERT INTO public.context_snapshots
       (workspace_id, project_id, task_id, generation, schema_version,
        author_id, captured_at, project_version, task_version, metadata)
     SELECT $1, $2, $3, $4, $5, c.principal_id, c.acquired_at, $7, $8,
            $9::jsonb
       FROM public.claims c
      WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.task_id=$3
        AND c.generation=$4 AND c.principal_id=$6
     RETURNING id`,
    [
      workspaceId,
      scope.projectId,
      scope.taskId,
      scope.generation,
      contextSnapshotSchemaVersion,
      actor.principalId,
      scope.projectVersion,
      scope.taskVersion,
      JSON.stringify(metadata),
    ],
  );
  if (inserted.rowCount !== 1) throw new DomainError('validation_failed');
}
