import type { PoolClient } from 'pg';
import {
  contextSnapshotMetadataSchema,
  contextSnapshotReadSchema,
  contextSnapshotSectionLimit,
  contextSnapshotSchemaVersion,
  contextSnapshotTextPairByteLimit,
  contextSnapshotTextProjectByteLimit,
  contextSnapshotTextProjectLimit,
  type ContextSnapshotRead,
  type ContextSnapshotSection,
  type ContextSnapshotText,
} from '@arkebraid/contracts';
import { type Actor, type Pool, DomainError, uuid } from './context.js';
import { currentContextPolicyMode } from './context-policy.js';
import { asTask } from './core.js';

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
  /** The exact authored project working rules at claim time. */
  workingRules: string;
  /** The exact authored task acceptance criteria at claim time. */
  acceptanceCriteria: string;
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
  await captureSnapshotText(client, workspaceId, actor.principalId, scope);
}

/**
 * Retain the exact authored working rules and acceptance criteria when the
 * project policy is enabled. The policy is read under the same canonical
 * project lock that serialized the claim, so a concurrent toggle cannot race
 * this capture. When a conservative bound would be exceeded, an explicit
 * `capacity` marker is recorded instead of a partial copy, and the ordinary
 * claim still succeeds. When the policy is off, no row is written at all.
 */
async function captureSnapshotText(
  client: PoolClient,
  workspaceId: string,
  principalId: string,
  scope: ContextSnapshotScope,
): Promise<void> {
  const mode = await currentContextPolicyMode(
    client,
    workspaceId,
    scope.projectId,
  );
  if (mode !== 'enabled') return;
  const workingBytes = Buffer.byteLength(scope.workingRules, 'utf8');
  const acceptanceBytes = Buffer.byteLength(scope.acceptanceCriteria, 'utf8');
  const pairBytes = workingBytes + acceptanceBytes;
  const used = await client.query<{ copies: number; bytes: string }>(
    `SELECT count(*)::int AS copies,
            coalesce(sum(working_rules_bytes + acceptance_criteria_bytes),0)::bigint AS bytes
       FROM public.context_snapshot_texts
      WHERE workspace_id=$1 AND project_id=$2 AND state='captured'`,
    [workspaceId, scope.projectId],
  );
  const copies = used.rows[0]?.copies ?? 0;
  const bytes = Number(used.rows[0]?.bytes ?? 0);
  const withinBounds =
    copies < contextSnapshotTextProjectLimit &&
    pairBytes <= contextSnapshotTextPairByteLimit &&
    bytes + pairBytes <= contextSnapshotTextProjectByteLimit;
  if (!withinBounds) {
    const marked = await client.query(
      `INSERT INTO public.context_snapshot_texts
         (workspace_id, project_id, task_id, generation, state, created_at)
       SELECT $1, $2, $3, $4, 'capacity', c.acquired_at
         FROM public.claims c
        WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.task_id=$3
          AND c.generation=$4 AND c.principal_id=$5
       RETURNING id`,
      [
        workspaceId,
        scope.projectId,
        scope.taskId,
        scope.generation,
        principalId,
      ],
    );
    if (marked.rowCount !== 1) throw new DomainError('validation_failed');
    return;
  }
  const inserted = await client.query(
    `INSERT INTO public.context_snapshot_texts
       (workspace_id, project_id, task_id, generation, state,
        working_rules, acceptance_criteria, working_rules_bytes,
        acceptance_criteria_bytes, created_at)
     SELECT $1, $2, $3, $4, 'captured', $5, $6, $7, $8, c.acquired_at
       FROM public.claims c
      WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.task_id=$3
        AND c.generation=$4 AND c.principal_id=$9
     RETURNING id`,
    [
      workspaceId,
      scope.projectId,
      scope.taskId,
      scope.generation,
      scope.workingRules,
      scope.acceptanceCriteria,
      workingBytes,
      acceptanceBytes,
      principalId,
    ],
  );
  if (inserted.rowCount !== 1) throw new DomainError('validation_failed');
}

interface ClaimContextRow {
  snapshot_id: string | null;
  schema_version: number | null;
  captured_at: Date | null;
  author_id: string | null;
  project_version: number | null;
  task_version: number | null;
  metadata: unknown;
  claim_principal_id: string;
}

/**
 * Read one exact claim generation of a task. A generation that is not a claim
 * of this task is a normal `not_found`; a real claim without a snapshot is
 * `legacy`. The copied text is selected only after the caller is authorized for
 * it, so an unauthorized reader receives a deterministic `restricted` state
 * with no size or content.
 */
export async function getClaimContext(
  pool: Pool,
  actor: Actor,
  suppliedTaskId: string,
  suppliedGeneration: string,
): Promise<ContextSnapshotRead> {
  const taskId = uuid(suppliedTaskId);
  const generation = uuid(suppliedGeneration);
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, _task, owner) => {
      const found = await client.query<ClaimContextRow>(
        `SELECT s.id AS snapshot_id, s.schema_version AS schema_version,
                s.captured_at AS captured_at, s.author_id AS author_id,
                s.project_version AS project_version,
                s.task_version AS task_version, s.metadata,
                c.principal_id AS claim_principal_id
           FROM public.claims c
           LEFT JOIN public.context_snapshots s
             ON s.workspace_id=c.workspace_id
            AND s.project_id=c.project_id
            AND s.task_id=c.task_id
            AND s.generation=c.generation
          WHERE c.workspace_id=$1 AND c.project_id=$2
            AND c.task_id=$3 AND c.generation=$4`,
        [current.workspaceId, project.id, taskId, generation],
      );
      const row = found.rows[0];
      if (row === undefined) throw new DomainError('not_found');
      if (row.snapshot_id === null) {
        return contextSnapshotReadSchema.parse({
          state: 'legacy',
          task_id: taskId,
          generation,
        });
      }
      const metadata = contextSnapshotMetadataSchema.parse(row.metadata);
      // The claimant principal, a live human workspace owner and a live human
      // maintainer of this exact project may read the copied text. Agent
      // credentials never reach the role shortcuts, and the text columns are
      // not selected unless this predicate holds.
      const entitled =
        current.principalId === row.claim_principal_id ||
        (current.proof.kind === 'session' &&
          (owner || project.current_role === 'maintainer'));
      let text: ContextSnapshotText;
      if (!entitled) {
        text = { state: 'restricted' };
      } else {
        const captured = await client.query<{
          state: string;
          working_rules: string | null;
          acceptance_criteria: string | null;
        }>(
          `SELECT state, working_rules, acceptance_criteria
             FROM public.context_snapshot_texts
            WHERE workspace_id=$1 AND project_id=$2
              AND task_id=$3 AND generation=$4`,
          [current.workspaceId, project.id, taskId, generation],
        );
        const textRow = captured.rows[0];
        if (textRow === undefined) {
          text = { state: 'disabled' };
        } else if (
          textRow.state === 'captured' &&
          textRow.working_rules !== null &&
          textRow.acceptance_criteria !== null
        ) {
          text = {
            state: 'captured',
            working_rules: textRow.working_rules,
            acceptance_criteria: textRow.acceptance_criteria,
          };
        } else if (textRow.state === 'capacity') {
          text = { state: 'capacity' };
        } else {
          text = { state: 'disabled' };
        }
      }
      return contextSnapshotReadSchema.parse({
        state: 'captured',
        task_id: taskId,
        generation,
        schema_version: row.schema_version,
        captured_at: new Date(row.captured_at as Date).toISOString(),
        author_id: row.author_id,
        project_version: row.project_version,
        task_version: row.task_version,
        metadata,
        text,
      });
    },
  );
}
