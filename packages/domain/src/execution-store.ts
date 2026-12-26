import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Task } from '@arkebraid/contracts';
import {
  type Actor,
  type ProjectRow,
  DomainError,
  currentProof,
} from './context.js';
import { agentPullEnabled, taskRow, writable } from './core.js';
import { bumpRelatedTasks, unfinished } from './hierarchy.js';
import { bumpDependentTasks, dependentTaskTargets } from './readiness.js';
import { enqueueWebhookEvent } from './webhook-writer.js';

/**
 * Low-level execution primitives shared by the completion commands and the
 * WP09 review kernel.
 *
 * These carry the holder-bound claim fence, the optimistic task version, the
 * parent/dependent re-versioning and the outbox rules. They are deliberately
 * free of command orchestration so the review kernel reuses them instead of
 * re-implementing them.
 */

export type ActiveClaim = NonNullable<Task['active_claim']>;

/** The review pin recorded on one claim generation. */
export interface ClaimReviewPin {
  reviewRequired: boolean;
  reviewPolicyRevisionId: string | null;
}

export const DIRECT_CLAIM_PIN: ClaimReviewPin = {
  reviewRequired: false,
  reviewPolicyRevisionId: null,
};

export function isReadyLeaf(
  project: Pick<ProjectRow, 'status'>,
  task: Task,
): boolean {
  return (
    project.status === 'active' &&
    task.trashed_at === null &&
    task.lifecycle === 'open' &&
    task.active_claim === null &&
    task.child_count === 0 &&
    task.blocking_question_count === 0 &&
    task.blocking_prerequisite_count === 0 &&
    task.manual_blocker === null
  );
}

export function activeProject(project: ProjectRow): void {
  writable(project);
  if (project.status === 'paused') throw new DomainError('project_paused');
}

export function checkStructuredBlockers(task: Task): void {
  if (task.manual_blocker !== null) throw new DomainError('blocked_manual');
  if (task.blocking_prerequisite_count > 0)
    throw new DomainError('blocked_prerequisite');
}

export function unblocked(task: Task): void {
  checkStructuredBlockers(task);
  if (task.blocking_question_count > 0)
    throw new DomainError('blocked_question');
}

export function executableLeaf(task: Task): void {
  if (task.child_count > 0) throw new DomainError('task_grouping');
}

export function noUnfinishedChildren(task: Task): void {
  if (task.open_child_count > 0)
    throw new DomainError('conflict_open_children');
}

/** The active claim must exist, match the generation and belong to the actor. */
export function requireClaim(
  task: Task,
  actor: Actor,
  generation: string,
): ActiveClaim {
  const claim = task.active_claim;
  if (
    claim === null ||
    claim.generation !== generation ||
    claim.principal_id !== actor.principalId
  )
    throw new DomainError('claim_invalid_generation');
  return claim;
}

/** Selection for a new flat execution; claimed completion rechecks ownership. */
export async function selectableForClaim(
  client: PoolClient,
  actor: Actor,
  task: Task,
): Promise<void> {
  if (task.lifecycle !== 'open' && task.lifecycle !== 'in_progress')
    throw new DomainError('invalid_transition');
  if (task.assignee_id !== null && task.assignee_id !== actor.principalId)
    throw new DomainError('conflict_foreign_claim');
  if (
    task.lifecycle === 'in_progress' &&
    task.assignee_id !== actor.principalId
  )
    throw new DomainError('invalid_transition');
  if (
    task.assignee_id === null &&
    actor.proof.kind === 'api_token' &&
    (!task.pull_enabled ||
      !(await agentPullEnabled(client, actor, task.project_id)))
  )
    throw new DomainError('forbidden');
}

export async function acquireClaim(
  client: PoolClient,
  actor: Actor,
  task: Task,
  pin: ClaimReviewPin,
  reason: string | null = null,
  acknowledgedHandoffId: string | null = null,
): Promise<string> {
  const generation = randomUUID();
  await client.query(
    `INSERT INTO public.claims
    (generation,workspace_id,project_id,task_id,principal_id,acquired_at,recovery_reason,recovered_by_id,
      acknowledged_handoff_id,review_required,review_policy_revision_id)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp(),$6,$7,$8,$9,$10)`,
    [
      generation,
      actor.workspaceId,
      task.project_id,
      task.id,
      actor.principalId,
      reason,
      reason === null ? null : actor.principalId,
      acknowledgedHandoffId,
      pin.reviewRequired,
      pin.reviewPolicyRevisionId,
    ],
  );
  return generation;
}

export async function closeClaim(
  client: PoolClient,
  actor: Actor,
  task: Task,
  claim: Pick<ActiveClaim, 'generation' | 'principal_id'>,
  state: 'released' | 'completed' | 'invalidated',
  reason: string | null = null,
): Promise<void> {
  const result = await client.query(
    `UPDATE public.claims SET state=$6,closed_at=clock_timestamp(),closed_by_id=$7,
      recovery_reason=COALESCE($8::text,recovery_reason),
      recovered_by_id=CASE WHEN $8::text IS NULL THEN recovered_by_id ELSE $7::uuid END
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4
      AND principal_id=$5 AND state='active' RETURNING generation`,
    [
      actor.workspaceId,
      task.project_id,
      task.id,
      claim.generation,
      claim.principal_id,
      state,
      actor.principalId,
      reason,
    ],
  );
  if (result.rowCount !== 1) throw new DomainError('claim_invalid_generation');
}

export async function insertCompletion(
  client: PoolClient,
  actor: Actor,
  task: Task,
  generation: string | null,
  result: string,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.task_completions
    (workspace_id,project_id,task_id,generation,author_id,result,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()) RETURNING id`,
    [
      actor.workspaceId,
      task.project_id,
      task.id,
      generation,
      actor.principalId,
      result,
    ],
  );
  const id = inserted.rows[0]?.id;
  if (!id) throw new DomainError('service_unavailable');
  return id;
}

/**
 * Move a task to a lifecycle state under the optimistic version fence and
 * re-version its parent and dependents exactly once.
 */
export async function applyTaskLifecycle(
  client: PoolClient,
  actor: Actor,
  task: Task,
  lifecycle: Task['lifecycle'],
  assignee: string | null,
): Promise<void> {
  await currentProof(client, actor);
  const result = await client.query(
    `UPDATE public.tasks SET lifecycle=$4,assignee_id=$5,version=version+1,updated_at=clock_timestamp()
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$6 RETURNING id`,
    [
      actor.workspaceId,
      task.project_id,
      task.id,
      lifecycle,
      assignee,
      task.version,
    ],
  );
  if (result.rowCount !== 1) throw new DomainError('conflict_stale_version');
  const parentId =
    unfinished(lifecycle) === unfinished(task.lifecycle)
      ? null
      : task.parent_id;
  await bumpRelatedTasks(client, actor, task.project_id, [parentId]);
  if ((lifecycle === 'done') !== (task.lifecycle === 'done'))
    await bumpDependentTasks(client, actor, task.project_id, task.id);
}

/**
 * Reuse the existing outbox rule for dependents that became ready, exactly
 * once per completion. Archived and paused projects stay silent.
 */
export async function enqueueReadyDependents(
  client: PoolClient,
  actor: Actor,
  project: ProjectRow,
  taskId: string,
): Promise<void> {
  if (project.status !== 'active') return;
  const targets = await dependentTaskTargets(client, actor, project.id, taskId);
  for (const target of targets) {
    if (target.project_status !== 'active') continue;
    const dependent = await taskRow(
      client,
      actor,
      target.task_id,
      target.project_id,
    );
    if (isReadyLeaf({ status: target.project_status }, dependent))
      await enqueueWebhookEvent(client, {
        workspaceId: actor.workspaceId,
        projectId: target.project_id,
        eventType: 'task.ready',
        data: {
          task_id: dependent.id,
          number: dependent.number,
          unblocked_by_task_id: taskId,
        },
      });
  }
}
