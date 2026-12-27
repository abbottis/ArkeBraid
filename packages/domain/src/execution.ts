import type { PoolClient } from 'pg';
import {
  taskClaimSchema,
  taskCompleteSchema,
  taskMoveSchema,
  taskRecoverSchema,
  taskReleaseSchema,
  taskSchema,
  type Task,
  type TaskClaim,
  type TaskComplete,
  type TaskMove,
  type TaskRecover,
  type TaskRelease,
} from '@arkebraid/contracts';
import {
  type Actor,
  type Pool,
  DomainError,
  MAX_VERSION,
  currentProof,
  uuid,
} from './context.js';
import {
  type WriteResult,
  audit,
  checkAttachment,
  parsed,
  taskRow,
  versioned,
} from './core.js';
import { bumpRelatedTasks, checkAncestors, unfinished } from './hierarchy.js';

import { taskCommand, liveTask } from './task-command.js';
import {
  checkWaitCycle,
  evaluateTaskReadiness,
  selectionReason,
} from './readiness.js';
import {
  acquireClaim,
  activeProject,
  applyTaskLifecycle,
  checkStructuredBlockers,
  closeClaim,
  enqueueReadyDependents,
  executableLeaf,
  insertCompletion,
  isReadyLeaf,
  noUnfinishedChildren,
  requireClaim,
  selectableForClaim,
  unblocked,
} from './execution-store.js';
import {
  assertClaimNotReviewBound,
  assertNoPendingReview,
  assertNoPendingReviewForParent,
  assertTaskNotReviewBound,
  claimReviewPin,
  pendingReviewExists,
  pinForNewClaim,
} from './reviews.js';
import { enqueueWebhookEvent } from './webhook-writer.js';
import { captureContextSnapshot } from './context-snapshots.js';

function versions(task: Task) {
  return {
    project_id: task.project_id,
    previous_version: task.version,
    version: task.version + 1,
  };
}

export async function claimTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskClaim,
): Promise<WriteResult<Task>> {
  const input = parsed(taskClaimSchema, supplied);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'claim',
    input,
    'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      // A pending review fences every execution command, including after the
      // policy is switched back to `direct`.
      await assertNoPendingReview(client, current, previous);
      let acknowledgedHandoffId: string | null = null;
      if (input.acknowledged_handoff_id !== undefined) {
        acknowledgedHandoffId = uuid(input.acknowledged_handoff_id);
        // task_progress is append-only and this command already holds the canonical
        // project lock, so a plain read suffices; FOR SHARE would require UPDATE
        // privilege the sanctioned runtime role deliberately does not hold.
        const receipt = await client.query(
          `SELECT id FROM public.task_progress
          WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4 AND kind='handoff'`,
          [current.workspaceId, project.id, previous.id, acknowledgedHandoffId],
        );
        if (receipt.rowCount !== 1) throw new DomainError('validation_failed');
      }
      activeProject(project);
      // A concurrent successful acquisition is reported even when it also advanced the version.
      if (previous.active_claim !== null)
        throw new DomainError('conflict_existing_claim');
      executableLeaf(previous);
      versioned(previous, expectedVersion);
      await selectableForClaim(client, current, previous);
      unblocked(previous);
      if (project.readiness_policy.mode === 'strict') {
        const readiness = evaluateTaskReadiness(previous, project);
        if (
          readiness.missing.includes('description') ||
          readiness.missing.includes('acceptance_criteria')
        )
          throw new DomainError('not_ready_for_handoff');
      }
      const generation = await acquireClaim(
        client,
        current,
        previous,
        await pinForNewClaim(client, current, previous),
        null,
        acknowledgedHandoffId,
      );
      // WP14: capture the bounded, immutable context snapshot for this fresh
      // claim before the outer transaction commits. The hook runs only on the
      // real claim path; the quick-completion, recovery and quick-review-submit
      // callers of `acquireClaim` never reach it.
      await captureContextSnapshot(client, current, {
        projectId: project.id,
        projectVersion: project.version,
        taskId: previous.id,
        taskVersion: previous.version,
        generation,
        workingRules: project.working_rules,
        acceptanceCriteria: previous.acceptance_criteria,
      });
      await applyTaskLifecycle(
        client,
        current,
        previous,
        'in_progress',
        current.principalId,
      );
      await audit(client, current, 'task_claimed', previous.id, {
        ...versions(previous),
        generation,
        previous_assignee_id: previous.assignee_id,
        assignee_id: current.principalId,
        selection_reason: selectionReason(current, previous),
        ...(acknowledgedHandoffId === null
          ? {}
          : { acknowledged_handoff_id: acknowledgedHandoffId }),
      });
      await enqueueWebhookEvent(client, {
        workspaceId: current.workspaceId,
        projectId: project.id,
        eventType: 'task.claimed',
        data: {
          task_id: previous.id,
          generation,
          assignee_id: current.principalId,
        },
      });
      return taskRow(client, current, previous.id, project.id);
    },
  );
}

export async function releaseTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskRelease,
): Promise<WriteResult<Task>> {
  const input = parsed(taskReleaseSchema, supplied);
  input.generation = uuid(input.generation);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'release',
    input,
    'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      const claim = requireClaim(previous, current, input.generation);
      versioned(previous, expectedVersion);
      if (previous.lifecycle !== 'in_progress')
        throw new DomainError('invalid_transition');
      await closeClaim(client, current, previous, claim, 'released');
      await applyTaskLifecycle(
        client,
        current,
        previous,
        'in_progress',
        previous.assignee_id,
      );
      await audit(client, current, 'task_released', previous.id, {
        ...versions(previous),
        generation: claim.generation,
      });
      await enqueueWebhookEvent(client, {
        workspaceId: current.workspaceId,
        projectId: project.id,
        eventType: 'task.released',
        data: { task_id: previous.id, generation: claim.generation },
      });
      return taskRow(client, current, previous.id, project.id);
    },
  );
}

export async function completeTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskComplete,
): Promise<WriteResult<Task>> {
  const input = parsed(taskCompleteSchema, supplied);
  if (input.mode === 'claimed') input.generation = uuid(input.generation);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'complete',
    input,
    input.mode === 'quick' ? 'human' : 'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      // Review-required work is never completed by an ordinary completion: the
      // claim pin decides for the claimed mode and the current policy/rework
      // obligation decides for the claim-free quick and grouping modes. A
      // pending request fences all three modes until it is decided.
      await assertNoPendingReview(client, current, previous);
      if (input.mode === 'claimed')
        await assertClaimNotReviewBound(
          client,
          current,
          previous,
          input.generation,
        );
      else await assertTaskNotReviewBound(client, current, previous);
      let generation: string | null;
      let assignee: Task['assignee_id'] = current.principalId;
      if (input.mode === 'claimed') {
        const claim = requireClaim(previous, current, input.generation);
        activeProject(project);
        checkStructuredBlockers(previous);
        versioned(previous, expectedVersion);
        unblocked(previous);
        if (previous.lifecycle !== 'in_progress')
          throw new DomainError('invalid_transition');
        if (previous.assignee_id !== current.principalId)
          throw new DomainError('conflict_foreign_claim');
        generation = claim.generation;
        await closeClaim(client, current, previous, claim, 'completed');
      } else if (input.mode === 'quick') {
        activeProject(project);
        executableLeaf(previous);
        if (previous.active_claim !== null)
          throw new DomainError(
            previous.active_claim.principal_id === current.principalId
              ? 'claim_required'
              : 'conflict_foreign_claim',
          );
        checkStructuredBlockers(previous);
        versioned(previous, expectedVersion);
        await selectableForClaim(client, current, previous);
        unblocked(previous);
        generation = await acquireClaim(
          client,
          current,
          previous,
          await pinForNewClaim(client, current, previous),
        );
        await closeClaim(
          client,
          current,
          previous,
          { generation, principal_id: current.principalId },
          'completed',
        );
      } else {
        activeProject(project);
        checkStructuredBlockers(previous);
        versioned(previous, expectedVersion);
        if (!unfinished(previous.lifecycle) || previous.child_count === 0)
          throw new DomainError('invalid_transition');
        if (previous.active_claim !== null)
          throw new DomainError('conflict_existing_claim');
        noUnfinishedChildren(previous);
        unblocked(previous);
        generation = null;
        assignee = previous.assignee_id;
      }
      const resultId = await insertCompletion(
        client,
        current,
        previous,
        generation,
        input.result,
      );
      await applyTaskLifecycle(client, current, previous, 'done', assignee);
      await audit(client, current, 'task_completed', previous.id, {
        ...versions(previous),
        generation,
        completion_id: resultId,
        mode: input.mode,
        previous_assignee_id: previous.assignee_id,
        assignee_id: assignee,
      });
      await enqueueWebhookEvent(client, {
        workspaceId: current.workspaceId,
        projectId: project.id,
        eventType: 'task.completed',
        data: {
          task_id: previous.id,
          generation,
          mode: input.mode,
        },
      });
      await enqueueReadyDependents(client, current, project, previous.id);
      return taskRow(client, current, previous.id, project.id);
    },
    // Quick completion is a human-only decision; the capability gate must not
    // treat it as the agent-reachable `complete` action.
    input.mode === 'quick' ? 'task.quick-complete' : undefined,
  );
}

export async function recoverTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskRecover,
): Promise<WriteResult<Task>> {
  const input = parsed(taskRecoverSchema, supplied);
  if (input.generation !== null) input.generation = uuid(input.generation);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'recover',
    input,
    'owner',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      const old = previous.active_claim;
      if ((old?.generation ?? null) !== input.generation)
        throw new DomainError('claim_invalid_generation');
      if (input.action === 'complete' && project.status === 'active')
        checkStructuredBlockers(previous);
      versioned(previous, expectedVersion);
      if (previous.lifecycle !== 'open' && previous.lifecycle !== 'in_progress')
        throw new DomainError('invalid_transition');
      if (input.action === 'release') {
        if (old === null) throw new DomainError('claim_invalid_generation');
        if (previous.lifecycle !== 'in_progress')
          throw new DomainError('invalid_transition');
      } else {
        activeProject(project);
        executableLeaf(previous);
        unblocked(previous);
        // Owner takeover keeps its operational purpose but must not bypass a
        // pending review.
        await assertNoPendingReview(client, current, previous);
      }
      if (old !== null)
        await closeClaim(
          client,
          current,
          previous,
          old,
          'invalidated',
          input.reason,
        );
      let generation: string | null = null;
      let resultId: string | null = null;
      if (input.action !== 'release') {
        // A superseding generation on review work retains the obligation: it
        // inherits the old claim's pin, or resolves the current policy and any
        // retained rework requirement when there was no live claim.
        const pin =
          old === null
            ? await pinForNewClaim(client, current, previous)
            : await claimReviewPin(client, current, previous, old.generation);
        // Review-required recover-complete is refused; owner release and
        // takeover keep their existing operational purpose.
        if (input.action === 'complete' && pin.reviewRequired)
          throw new DomainError('review_required');
        generation = await acquireClaim(
          client,
          current,
          previous,
          pin,
          input.reason,
        );
        if (input.action === 'complete') {
          await closeClaim(
            client,
            current,
            previous,
            { generation, principal_id: current.principalId },
            'completed',
          );
          resultId = await insertCompletion(
            client,
            current,
            previous,
            generation,
            input.result,
          );
        }
      }
      await applyTaskLifecycle(
        client,
        current,
        previous,
        input.action === 'complete' ? 'done' : 'in_progress',
        input.action === 'release' ? previous.assignee_id : current.principalId,
      );
      // An explicit owner reason is the sole authored-text audit exception. Keeping every
      // intervention in the append-only log preserves it even if its claim is later recovered.
      await audit(client, current, 'task_recovered', previous.id, {
        ...versions(previous),
        action: input.action,
        reason: input.reason,
        invalidated_generation: old?.generation ?? null,
        generation,
        completion_id: resultId,
        previous_assignee_id: previous.assignee_id,
        assignee_id:
          input.action === 'release'
            ? previous.assignee_id
            : current.principalId,
      });
      return taskRow(client, current, previous.id, project.id);
    },
  );
}

type RelativeSibling = Pick<
  Task,
  'id' | 'position' | 'version' | 'parent_id' | 'lifecycle'
> & { order_key: string; claimed: boolean; live: boolean };
type PositionChange = { task: RelativeSibling; position: number };
type Placement = { position: number; shifted: PositionChange[] };
type PlacementFailure = 'conflict_existing_claim' | 'service_unavailable';

function pushSiblings(
  source: RelativeSibling,
  position: number,
  neighbors: RelativeSibling[],
  direction: 'left' | 'right',
): Placement | PlacementFailure {
  if (position < 0 || position > MAX_VERSION) return 'service_unavailable';
  const shifted: PositionChange[] = [];
  let boundary = { ...source, position };
  for (const task of neighbors) {
    // Equal positions are valid when the exact database tie order still
    // matches the intended order. Only shift as far as the collision lasts.
    const next =
      direction === 'right'
        ? boundary.position + Number(boundary.order_key >= task.order_key)
        : boundary.position - Number(task.order_key >= boundary.order_key);
    if (direction === 'right' ? task.position >= next : task.position <= next)
      break;
    if (task.claimed) return 'conflict_existing_claim';
    if (task.version === MAX_VERSION || next < 0 || next > MAX_VERSION)
      return 'service_unavailable';
    shifted.push({ task, position: next });
    boundary = { ...task, position: next };
  }
  return { position, shifted };
}

/** Compute order under the same project lock used by every task command. */
async function relativePlacement(
  client: PoolClient,
  actor: Actor,
  previous: Task,
  parentId: string | null,
  anchor: NonNullable<TaskMove['relative']>,
): Promise<Placement | null> {
  if (anchor.task_id === previous.id)
    throw new DomainError('conflict_hierarchy');
  const { rows } = await client.query<RelativeSibling>(
    `SELECT t.id,t.position,t.version,t.parent_id,t.lifecycle,
      to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || t.id::text AS order_key,
      t.trashed_at IS NULL AS live,
      EXISTS(SELECT 1 FROM public.claims c
        WHERE c.workspace_id=t.workspace_id AND c.project_id=t.project_id
        AND c.task_id=t.id AND c.state='active') AS claimed
    FROM public.tasks t
    WHERE t.workspace_id=$1 AND t.project_id=$2
      AND (t.id IN ($3,$4) OR (t.parent_id IS NOT DISTINCT FROM $5::uuid
        AND t.lifecycle=$6 AND t.trashed_at IS NULL))
    ORDER BY t.position,t.created_at,t.id`,
    [
      actor.workspaceId,
      previous.project_id,
      previous.id,
      anchor.task_id,
      parentId,
      previous.lifecycle,
    ],
  );
  const target = rows.find((row) => row.id === anchor.task_id);
  if (!target) throw new DomainError('not_found');
  if (target.version !== anchor.version)
    throw new DomainError('conflict_stale_version');
  if (
    !target.live ||
    target.parent_id !== parentId ||
    target.lifecycle !== previous.lifecycle
  )
    throw new DomainError('conflict_hierarchy');
  const sourceIndex = rows.findIndex((row) => row.id === previous.id);
  const source = rows[sourceIndex];
  if (!source) throw new DomainError('service_unavailable');
  const siblings = rows.filter((row) => row.id !== previous.id);
  const insertion = siblings.indexOf(target) + Number(anchor.side === 'after');
  if (previous.parent_id === parentId && sourceIndex === insertion) return null;

  const left = siblings[insertion - 1];
  const right = siblings[insertion];
  const lower = left
    ? left.position + Number(left.order_key >= source.order_key)
    : 0;
  const upper = right
    ? right.position - Number(source.order_key >= right.order_key)
    : MAX_VERSION;
  if (lower <= upper)
    return {
      position: Math.min(upper, Math.max(lower, previous.position)),
      shifted: [],
    };
  const moveRight = pushSiblings(
    source,
    lower,
    siblings.slice(insertion),
    'right',
  );
  const moveLeft = pushSiblings(
    source,
    upper,
    siblings.slice(0, insertion).reverse(),
    'left',
  );
  if (typeof moveLeft !== 'string') {
    if (
      typeof moveRight === 'string' ||
      moveLeft.shifted.length < moveRight.shifted.length
    )
      return moveLeft;
  }
  if (typeof moveRight !== 'string') return moveRight;
  throw new DomainError(
    moveLeft === 'conflict_existing_claim' ||
      moveRight === 'conflict_existing_claim'
      ? 'conflict_existing_claim'
      : 'service_unavailable',
  );
}

async function shiftSiblingPositions(
  client: PoolClient,
  actor: Actor,
  previous: Task,
  shifted: PositionChange[],
): Promise<void> {
  if (shifted.length === 0) return;
  // A relative move changes every affected task and its activity together.
  // The project lock serializes all domain writes, including claim changes.
  const result = await client.query(
    `WITH shifted AS (
      SELECT * FROM unnest($4::uuid[],$5::integer[],$6::integer[],$7::integer[])
        AS s(id,expected_version,previous_position,position)
    ), updated AS (
      UPDATE public.tasks t
      SET position=s.position,version=t.version+1,updated_at=clock_timestamp()
      FROM shifted s
      WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id=s.id
        AND t.version=s.expected_version
      RETURNING t.id,t.parent_id,t.version,s.expected_version,s.previous_position,t.position
    )
    INSERT INTO public.activity_log(workspace_id,actor_id,event,subject_id,metadata)
    SELECT $1,$3,'task_moved',u.id,jsonb_build_object(
      'project_id',$2,'previous_version',u.expected_version,'version',u.version,
      'previous_parent_id',u.parent_id,'parent_id',u.parent_id,
      'previous_position',u.previous_position,'position',u.position,
      'reordered_for_task_id',$8::uuid
    ) FROM updated u`,
    [
      actor.workspaceId,
      previous.project_id,
      actor.principalId,
      shifted.map(({ task }) => task.id),
      shifted.map(({ task }) => task.version),
      shifted.map(({ task }) => task.position),
      shifted.map(({ position }) => position),
      previous.id,
    ],
  );
  if (result.rowCount !== shifted.length)
    throw new DomainError('conflict_stale_version');
}

export async function moveTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  supplied: TaskMove,
): Promise<WriteResult<Task>> {
  const input = parsed(taskMoveSchema, supplied);
  if (input.parent_id !== null) input.parent_id = uuid(input.parent_id);
  if (input.relative) input.relative.task_id = uuid(input.relative.task_id);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'move',
    input,
    'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      versioned(previous, expectedVersion);
      if (input.parent_id === previous.id)
        throw new DomainError('conflict_hierarchy');
      if (input.parent_id !== null)
        await checkAttachment(
          client,
          current,
          project.id,
          input.parent_id,
          previous.lifecycle,
          input.parent_version,
          previous.id,
        );
      const placement = input.relative
        ? await relativePlacement(
            client,
            current,
            previous,
            input.parent_id,
            input.relative,
          )
        : { position: input.position ?? previous.position, shifted: [] };
      if (placement === null) return previous;
      const { position, shifted } = placement;
      if (
        input.parent_id === previous.parent_id &&
        position === previous.position &&
        shifted.length === 0
      )
        return previous;
      // A real hierarchy change would re-author what is under review; a
      // no-op move above returns before this fence and never strands it.
      await assertNoPendingReview(client, current, previous);
      // Reparenting a child changes its parent's grouping topology. A pure
      // reorder inside the same parent is not topology and stays allowed.
      if (input.parent_id !== previous.parent_id) {
        if (
          input.parent_id !== null &&
          (await pendingReviewExists(client, current, input.parent_id))
        )
          throw new DomainError('review_required');
        await assertNoPendingReviewForParent(client, current, previous);
      }
      if (previous.active_claim !== null)
        throw new DomainError('conflict_existing_claim');
      await currentProof(client, current);
      const updated = await client.query(
        `UPDATE public.tasks SET parent_id=$5, position=$6, version=version+1, updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4 RETURNING id`,
        [
          current.workspaceId,
          project.id,
          previous.id,
          expectedVersion,
          input.parent_id,
          position,
        ],
      );
      if (updated.rowCount !== 1)
        throw new DomainError('conflict_stale_version');
      await shiftSiblingPositions(client, current, previous, shifted);
      if (
        input.parent_id !== null &&
        input.parent_id !== previous.parent_id &&
        unfinished(previous.lifecycle)
      )
        await checkWaitCycle(client, current, project.id, previous.id);
      const shiftedIds = new Set(shifted.map(({ task }) => task.id));
      await bumpRelatedTasks(
        client,
        current,
        project.id,
        [previous.parent_id, input.parent_id].filter(
          (id) => id === null || !shiftedIds.has(id),
        ),
      );
      await audit(client, current, 'task_moved', previous.id, {
        ...versions(previous),
        previous_parent_id: previous.parent_id,
        parent_id: input.parent_id,
        previous_position: previous.position,
        position,
        ...(input.relative
          ? {
              relative_to_task_id: input.relative.task_id,
              relative_side: input.relative.side,
              shifted_sibling_count: shifted.length,
            }
          : {}),
      });
      return taskRow(client, current, previous.id, project.id);
    },
  );
}

function changeClosedState(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  key: string,
  operation: 'cancel' | 'reopen',
): Promise<WriteResult<Task>> {
  const reopen = operation === 'reopen';
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    operation,
    {},
    'writer',
    taskSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      versioned(previous, expectedVersion);
      // A pending review freezes the decision surface: cancelling or
      // reopening the task would discard the immutable submission. A child's
      // lifecycle change also re-authors its pending parent's grouping shape.
      await assertNoPendingReview(client, current, previous);
      await assertNoPendingReviewForParent(client, current, previous);
      if (previous.active_claim !== null)
        throw new DomainError('conflict_existing_claim');
      if (unfinished(previous.lifecycle) === reopen)
        throw new DomainError('invalid_transition');
      if (reopen)
        await checkAncestors(
          client,
          current,
          project.id,
          previous.parent_id,
          'open',
          previous.id,
        );
      else noUnfinishedChildren(previous);
      const lifecycle = reopen ? 'open' : 'cancelled';
      await applyTaskLifecycle(
        client,
        current,
        previous,
        lifecycle,
        previous.assignee_id,
      );
      if (reopen)
        await checkWaitCycle(client, current, project.id, previous.id);
      await audit(
        client,
        current,
        reopen ? 'task_reopened' : 'task_cancelled',
        previous.id,
        {
          ...versions(previous),
          previous_lifecycle: previous.lifecycle,
          lifecycle,
        },
      );
      if (reopen && project.status === 'active') {
        const reopened = await taskRow(
          client,
          current,
          previous.id,
          project.id,
        );
        if (isReadyLeaf(project, reopened))
          await enqueueWebhookEvent(client, {
            workspaceId: current.workspaceId,
            projectId: project.id,
            eventType: 'task.ready',
            data: { task_id: reopened.id, number: reopened.number },
          });
      }
      return taskRow(client, current, previous.id, project.id);
    },
  );
}

export const cancelTask = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => changeClosedState(pool, actor, id, version, key, 'cancel');

export const reopenTask = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
) => changeClosedState(pool, actor, id, version, key, 'reopen');
