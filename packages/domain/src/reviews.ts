import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  projectReviewPolicyCommandSchema,
  projectReviewPolicySchema,
  taskReviewAcceptanceSchema,
  taskReviewChangeRequestSchema,
  taskReviewDecisionSchema,
  taskReviewRequestSchema,
  taskReviewSchema,
  taskReviewSubmitSchema,
  type ProjectReviewPolicy,
  type Task,
  type TaskReview,
  type TaskReviewAcceptance,
  type TaskReviewChangeRequest,
  type TaskReviewDecision,
  type TaskReviewRequest,
  type TaskReviewSubmit,
} from '@arkebraid/contracts';
import {
  type Actor,
  type Pool,
  DomainError,
  asActor,
  authorizedProject,
  positiveVersion,
  uuid,
} from './context.js';
import {
  type WriteResult,
  asTask,
  audit,
  idempotent,
  parsed,
  purgeExpired,
  versioned,
  writable,
} from './core.js';
import { liveTask, taskCommand } from './task-command.js';
import { insertSubmission } from './evidence.js';
import {
  type ClaimReviewPin,
  DIRECT_CLAIM_PIN,
  acquireClaim,
  activeProject,
  applyTaskLifecycle,
  checkStructuredBlockers,
  closeClaim,
  enqueueReadyDependents,
  executableLeaf,
  insertCompletion,
  noUnfinishedChildren,
  requireClaim,
  selectableForClaim,
  unblocked,
} from './execution-store.js';
import { unfinished } from './hierarchy.js';
import { enqueueWebhookEvent } from './webhook-writer.js';

/**
 * WP09 slice 1: the local review kernel.
 *
 * Review is an opt-in project policy. An absent policy revision is `direct`,
 * which is the unchanged default. In `review` mode an explicit submission
 * closes the claim without completing, opens one immutable pending request and
 * keeps the task in `in_progress` with no active claim, so it stays out of the
 * ready queue and dependents stay blocked. A different current active human
 * owner or project maintainer then accepts (which completes the task) or
 * requests changes (which returns the task to a claimable `open` state).
 *
 * Nothing here is reachable from HTTP, MCP or the browser yet: the opt-in stays
 * inaccessible outside internal tests until the transport slices land.
 */

interface PolicyRow {
  id: string;
  mode: 'direct' | 'review';
  revision_version: number;
  actor_id: string;
  created_at: string;
}

interface RequestRow {
  id: string;
  workspace_id: string;
  project_id: string;
  task_id: string;
  submission_id: string;
  mode: 'claimed' | 'quick' | 'grouping';
  request_version: number;
  task_version: number;
  expected_task_version: number;
  criterion_ref: string;
  criterion_version: string;
  criterion_digest: string;
  criterion_text: string;
  criteria_missing: boolean;
  generation: string | null;
  requested_by_id: string;
  created_at: string;
  restored: boolean;
}

interface DecisionRow {
  id: string;
  workspace_id: string;
  project_id: string;
  task_id: string;
  request_id: string;
  decision: 'accepted' | 'changes_requested';
  reviewer_id: string;
  reason: string;
  created_at: string;
}

interface SubmissionRow {
  id: string;
  submitter_id: string;
  task_version: number;
  criterion_ref: string;
  criterion_version: string;
  criterion_digest: string;
  result: string;
}

interface ClaimRow {
  principal_id: string;
  review_required: boolean;
  state: string;
}

const REQUEST_COLUMNS = `id,workspace_id,project_id,task_id,submission_id,mode,request_version,
  task_version,expected_task_version,criterion_ref,criterion_version,criterion_digest,
  criterion_text,criteria_missing,generation,requested_by_id,created_at,restored`;

const DECISION_COLUMNS = `id,workspace_id,project_id,task_id,request_id,decision,reviewer_id,reason,created_at`;

function policy(
  row: PolicyRow | undefined,
  projectId: string,
): ProjectReviewPolicy {
  if (row === undefined)
    return projectReviewPolicySchema.parse({
      project_id: projectId,
      mode: 'direct',
      revision_id: null,
      revision_version: null,
      actor_id: null,
      changed_at: null,
    });
  return projectReviewPolicySchema.parse({
    project_id: projectId,
    mode: row.mode,
    revision_id: row.id,
    revision_version: row.revision_version,
    actor_id: row.actor_id,
    changed_at: new Date(row.created_at).toISOString(),
  });
}

function request(row: RequestRow): TaskReviewRequest {
  return taskReviewRequestSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    task_id: row.task_id,
    submission_id: row.submission_id,
    mode: row.mode,
    request_version: row.request_version,
    task_version: row.task_version,
    expected_task_version: row.expected_task_version,
    criterion_ref: row.criterion_ref,
    criterion_version: row.criterion_version,
    criterion_digest: row.criterion_digest,
    criterion_text: row.criterion_text,
    criteria_missing: row.criteria_missing,
    generation: row.generation,
    requested_by_id: row.requested_by_id,
    requested_at: new Date(row.created_at).toISOString(),
    restored: row.restored,
  });
}

function decision(row: DecisionRow): TaskReviewDecision {
  return taskReviewDecisionSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    task_id: row.task_id,
    request_id: row.request_id,
    decision: row.decision,
    reviewer_id: row.reviewer_id,
    reason: row.reason,
    decided_at: new Date(row.created_at).toISOString(),
    restored: false,
  });
}

async function currentPolicyRow(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<PolicyRow | undefined> {
  const found = await client.query<PolicyRow>(
    `SELECT id,mode,revision_version,actor_id,created_at
    FROM public.project_review_policies
    WHERE workspace_id=$1 AND project_id=$2 AND restored = false
    ORDER BY revision_version DESC,id DESC LIMIT 1`,
    [actor.workspaceId, projectId],
  );
  return found.rows[0];
}

/** The current policy projection. No revision at all is the `direct` default. */
export async function currentReviewPolicy(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<ProjectReviewPolicy> {
  return policy(await currentPolicyRow(client, actor, projectId), projectId);
}

async function latestRequest(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<RequestRow | undefined> {
  const found = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM public.task_reviews
    WHERE workspace_id=$1 AND task_id=$2
    ORDER BY request_version DESC,id DESC LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  return found.rows[0];
}

async function latestDecision(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<'accepted' | 'changes_requested' | null> {
  const found = await client.query<{ decision: string }>(
    `SELECT d.decision FROM public.task_reviews AS r
    LEFT JOIN public.task_review_decisions AS d ON d.request_id = r.id
    WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.restored = false
    ORDER BY r.request_version DESC,r.id DESC LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  const value = found.rows[0]?.decision;
  return value === 'accepted' || value === 'changes_requested' ? value : null;
}

async function pendingRequest(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<{ id: string; expected_task_version: number } | undefined> {
  const found = await client.query<{
    id: string;
    expected_task_version: number;
  }>(
    `SELECT request_id AS id,expected_task_version FROM public.task_review_pending
    WHERE workspace_id=$1 AND task_id=$2`,
    [actor.workspaceId, taskId],
  );
  return found.rows[0];
}

async function requestById(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
  requestId: string,
): Promise<RequestRow | undefined> {
  const found = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM public.task_reviews
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4`,
    [actor.workspaceId, projectId, taskId, requestId],
  );
  return found.rows[0];
}

async function submissionRow(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  submissionId: string,
): Promise<SubmissionRow | undefined> {
  const found = await client.query<SubmissionRow>(
    `SELECT id,submitter_id,task_version,criterion_ref,criterion_version,criterion_digest,result
    FROM public.task_submissions
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
    [actor.workspaceId, projectId, submissionId],
  );
  return found.rows[0];
}

/**
 * A bindable claimed or quick request must resolve the exact scoped retired
 * claim of its submitter: the holder, the review pin and a non-active state.
 * Grouping has no generation at all.
 */
async function retiredReviewClaim(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
  generation: string,
): Promise<ClaimRow | undefined> {
  const found = await client.query<ClaimRow>(
    `SELECT principal_id,review_required,state FROM public.claims
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4`,
    [actor.workspaceId, projectId, taskId, generation],
  );
  return found.rows[0];
}

/**
 * Whether the task is bound to review right now: the current policy is
 * `review`, or the latest request asked for changes and the rework series has
 * not been reviewed yet. A rework series stays review-bound even if the policy
 * is switched back to `direct`.
 */
export async function reviewRequiredForTask(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
): Promise<boolean> {
  const current = await currentPolicyRow(client, actor, task.project_id);
  if (current !== undefined && current.mode === 'review') return true;
  return (await latestDecision(client, actor, task.id)) === 'changes_requested';
}

/** The pin a fresh claim generation must carry. */
export async function pinForNewClaim(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
): Promise<ClaimReviewPin> {
  const current = await currentPolicyRow(client, actor, task.project_id);
  if (current !== undefined && current.mode === 'review')
    return { reviewRequired: true, reviewPolicyRevisionId: current.id };
  if (await reviewRequiredForTask(client, actor, task))
    return { reviewRequired: true, reviewPolicyRevisionId: null };
  return DIRECT_CLAIM_PIN;
}

/** The pin recorded on one claim generation. */
export async function claimReviewPin(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
  generation: string,
): Promise<ClaimReviewPin> {
  const found = await client.query<{
    review_required: boolean;
    review_policy_revision_id: string | null;
  }>(
    `SELECT review_required,review_policy_revision_id FROM public.claims
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4`,
    [actor.workspaceId, task.project_id, task.id, generation],
  );
  const row = found.rows[0];
  if (row === undefined) return DIRECT_CLAIM_PIN;
  return {
    reviewRequired: row.review_required,
    reviewPolicyRevisionId: row.review_policy_revision_id,
  };
}

/** Refuse a completion whose claim generation is pinned to review. */
export async function assertClaimNotReviewBound(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
  generation: string,
): Promise<void> {
  const pin = await claimReviewPin(client, actor, task, generation);
  if (pin.reviewRequired) throw new DomainError('review_required');
}

/** Refuse a claim-free completion on review-required work. */
export async function assertTaskNotReviewBound(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
): Promise<void> {
  if (await reviewRequiredForTask(client, actor, task))
    throw new DomainError('review_required');
}

/**
 * Refuse any execution command while a review request is still pending.
 *
 * A pending task is `in_progress` with no active claim and keeps its assignee,
 * so without this fence a re-claim, a quick completion or an owner recovery
 * could bypass the review after the policy is switched back to `direct`.
 */
export async function assertNoPendingReview(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'id'>,
): Promise<void> {
  if ((await pendingRequest(client, actor, task.id)) !== undefined)
    throw new DomainError('review_required');
}

/** A review submission is only valid on review-bound work. */
async function assertClaimReviewBound(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
  generation: string,
): Promise<void> {
  const pin = await claimReviewPin(client, actor, task, generation);
  if (!pin.reviewRequired) throw new DomainError('review_not_required');
}

async function assertTaskReviewBound(
  client: PoolClient,
  actor: Actor,
  task: Pick<Task, 'project_id' | 'id'>,
): Promise<void> {
  if (!(await reviewRequiredForTask(client, actor, task)))
    throw new DomainError('review_not_required');
}

/**
 * Owner-only activation of the optional project policy.
 *
 * `suppliedVersion` is the strong version fence: `null` expects the absent
 * (`direct`) state, otherwise it must equal the current revision. A stale
 * expectation is refused before anything is written.
 */
export async function setProjectReviewPolicy(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedVersion: number | null,
  suppliedKey: string,
  suppliedInput: unknown,
): Promise<WriteResult<ProjectReviewPolicy>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectReviewPolicyCommandSchema, suppliedInput);
  if (
    suppliedVersion !== null &&
    (!Number.isInteger(suppliedVersion) || !positiveVersion(suppliedVersion))
  )
    throw new DomainError('validation_failed');
  await purgeExpired(pool);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'read',
      true,
    );
    // The existing project guard: a new policy revision is a project mutation,
    // so an archived project refuses it while a legitimate replay still works.
    writable(project);
    return idempotent(
      client,
      current,
      project.id,
      'project.review_policy',
      key,
      {
        project_id: project.id,
        mode: input.mode,
        expected_revision_version: suppliedVersion,
      },
      200,
      projectReviewPolicySchema,
      async () => {
        const before = await currentPolicyRow(client, current, project.id);
        const expected = suppliedVersion ?? 0;
        if ((before?.revision_version ?? 0) !== expected)
          throw new DomainError('conflict_stale_version');
        const inserted = await client.query<PolicyRow>(
          `INSERT INTO public.project_review_policies
          (workspace_id,project_id,mode,revision_version,actor_id)
          VALUES ($1,$2,$3,$4,$5)
          RETURNING id,mode,revision_version,actor_id,created_at`,
          [
            current.workspaceId,
            project.id,
            input.mode,
            expected + 1,
            current.principalId,
          ],
        );
        const row = inserted.rows[0];
        if (row === undefined) throw new DomainError('service_unavailable');
        await audit(
          client,
          current,
          'project_review_policy_changed',
          project.id,
          {
            project_id: project.id,
            mode: row.mode,
            previous_mode: before?.mode ?? 'direct',
            revision_id: row.id,
            revision_version: row.revision_version,
          },
        );
        return policy(row, project.id);
      },
      (value) => value.revision_id ?? value.project_id,
    );
  });
}

async function nextRequestVersion(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<number> {
  const found = await client.query<{ next: number }>(
    `SELECT COALESCE(max(request_version),0)+1 AS next FROM public.task_reviews
    WHERE workspace_id=$1 AND task_id=$2`,
    [actor.workspaceId, taskId],
  );
  const next = found.rows[0]?.next;
  if (next === undefined) throw new DomainError('service_unavailable');
  return next;
}

/**
 * Explicit review submission.
 *
 * It reuses the exact completion eligibility of its mode, records the immutable
 * WP08 submission, closes the claim without writing a completion, keeps the
 * former assignee, opens one pending request and bumps the task version. The
 * task stays `in_progress` with no active claim, so it is neither ready nor
 * re-claimable while the review is pending.
 */
export async function submitTaskForReview(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: TaskReviewSubmit,
): Promise<WriteResult<TaskReview>> {
  const input = parsed(taskReviewSubmitSchema, supplied);
  if (input.mode === 'claimed') input.generation = uuid(input.generation);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  return taskCommand(
    pool,
    actor,
    id,
    expectedVersion,
    key,
    'submit_review',
    input,
    input.mode === 'quick' ? 'human' : 'writer',
    taskReviewSchema,
    async (client, current, project, previous) => {
      liveTask(project, previous);
      let generation: string | null;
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
      }
      // A review submission is only valid on review-bound work. The claim pin
      // decides for the claimed mode (so a pre-toggle direct claim is refused),
      // and the current policy or retained rework obligation decides for the
      // claim-free quick and grouping modes.
      if (input.mode === 'claimed')
        await assertClaimReviewBound(
          client,
          current,
          previous,
          input.generation,
        );
      else await assertTaskReviewBound(client, current, previous);
      if ((await pendingRequest(client, current, previous.id)) !== undefined)
        throw new DomainError('invalid_transition');
      const submission = await insertSubmission(
        client,
        current,
        previous,
        input.result,
      );
      if (generation !== null)
        await closeClaim(
          client,
          current,
          previous,
          { generation, principal_id: current.principalId },
          'released',
        );
      // The quick path assigns its authenticated submitter, exactly like the
      // existing quick completion, so a change request has a legitimate
      // assigned rework owner.
      await applyTaskLifecycle(
        client,
        current,
        previous,
        'in_progress',
        input.mode === 'quick' ? current.principalId : previous.assignee_id,
      );
      const inserted = await client.query<RequestRow>(
        `INSERT INTO public.task_reviews
        (workspace_id,project_id,task_id,submission_id,mode,request_version,task_version,
          expected_task_version,criterion_ref,criterion_version,criterion_digest,
          criterion_text,criteria_missing,generation,requested_by_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        RETURNING ${REQUEST_COLUMNS}`,
        [
          current.workspaceId,
          project.id,
          previous.id,
          submission.id,
          input.mode,
          await nextRequestVersion(client, current, previous.id),
          previous.version,
          previous.version + 1,
          submission.criterion_ref,
          submission.criterion_version,
          submission.criterion_digest,
          submission.criterion_text,
          submission.criteria_missing,
          generation,
          current.principalId,
        ],
      );
      const saved = inserted.rows[0];
      if (saved === undefined) throw new DomainError('service_unavailable');
      await client.query(
        `INSERT INTO public.task_review_pending
        (workspace_id,project_id,task_id,request_id,expected_task_version)
        VALUES ($1,$2,$3,$4,$5)`,
        [
          current.workspaceId,
          project.id,
          previous.id,
          saved.id,
          saved.expected_task_version,
        ],
      );
      await audit(client, current, 'task_review_requested', previous.id, {
        project_id: project.id,
        request_id: saved.id,
        submission_id: saved.submission_id,
        generation,
        task_version: saved.task_version,
        expected_task_version: saved.expected_task_version,
        mode: input.mode,
      });
      return taskReviewSchema.parse({
        request: request(saved),
        decision: null,
        status: 'pending',
      });
    },
    // Quick submission is a human-only decision; the capability gate must not
    // treat it as the agent-reachable `complete` action.
    input.mode === 'quick' ? 'task.quick-complete' : undefined,
    (value) => value.request.id,
  );
}

async function insertDecision(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
  requestId: string,
  kind: 'accepted' | 'changes_requested',
  reason: string,
): Promise<DecisionRow> {
  const inserted = await client.query<DecisionRow>(
    `INSERT INTO public.task_review_decisions
    (workspace_id,project_id,task_id,request_id,decision,reviewer_id,reason)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    RETURNING ${DECISION_COLUMNS}`,
    [
      actor.workspaceId,
      projectId,
      taskId,
      requestId,
      kind,
      actor.principalId,
      reason,
    ],
  );
  const saved = inserted.rows[0];
  if (saved === undefined) throw new DomainError('service_unavailable');
  return saved;
}

async function decideTaskReview(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedVersion: number,
  suppliedKey: string,
  suppliedRequestId: string,
  reason: string,
  kind: 'accepted' | 'changes_requested',
): Promise<WriteResult<TaskReview>> {
  const key = parsed(idempotencyKeySchema, suppliedKey);
  if (!positiveVersion(suppliedVersion))
    throw new DomainError('validation_failed');
  const requestId = uuid(suppliedRequestId);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'maintain',
    // The human-only verification action: no agent preset grants it, and the
    // domain additionally requires a live human session.
    'evidence.verify',
    async (client, current, project, previous) => {
      if (current.proof.kind !== 'session') throw new DomainError('forbidden');
      liveTask(project, previous);
      // The caller's request id is never authority: it only selects the row,
      // which is then re-validated against the scoped immutable submission and
      // the live pending pointer.
      const target = await requestById(
        client,
        current,
        project.id,
        previous.id,
        requestId,
      );
      if (target === undefined) throw new DomainError('review_not_pending');
      const submission = await submissionRow(
        client,
        current,
        project.id,
        target.submission_id,
      );
      if (submission === undefined) throw new DomainError('not_found');
      // No self-review, even across two tokens of the same principal, and no
      // authority resurrected from imported history.
      if (
        target.requested_by_id === current.principalId ||
        submission.submitter_id === current.principalId
      )
        throw new DomainError('forbidden');
      if (target.restored) throw new DomainError('forbidden');
      // The persisted request must mirror the scoped immutable submission
      // exactly, and its generation must match its frozen mode.
      if (
        submission.task_version !== target.task_version ||
        submission.criterion_ref !== target.criterion_ref ||
        submission.criterion_version !== target.criterion_version ||
        submission.criterion_digest !== target.criterion_digest
      )
        throw new DomainError('validation_failed');
      if (target.mode === 'grouping') {
        if (target.generation !== null)
          throw new DomainError('validation_failed');
      } else {
        if (target.generation === null)
          throw new DomainError('validation_failed');
        const claim = await retiredReviewClaim(
          client,
          current,
          project.id,
          previous.id,
          target.generation,
        );
        if (
          claim === undefined ||
          claim.principal_id !== submission.submitter_id ||
          !claim.review_required ||
          claim.state === 'active'
        )
          throw new DomainError('validation_failed');
      }
      return idempotent(
        client,
        current,
        project.id,
        `task.review.${kind}`,
        key,
        {
          project_id: project.id,
          task_id: previous.id,
          request_id: target.id,
          submission_id: target.submission_id,
          expected_task_version: target.expected_task_version,
          criterion_digest: target.criterion_digest,
          decision: kind,
          reason,
          supplied_version: suppliedVersion,
        },
        200,
        taskReviewSchema,
        async () => {
          // Mutable checks live inside the replay closure, so a legitimate
          // retry replays the committed outcome instead of failing here.
          const pending = await client.query<{
            request_id: string;
            expected_task_version: number;
          }>(
            `SELECT request_id,expected_task_version FROM public.task_review_pending
            WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 FOR UPDATE`,
            [current.workspaceId, project.id, previous.id],
          );
          const pendingRow = pending.rows[0];
          if (pendingRow === undefined || pendingRow.request_id !== target.id)
            throw new DomainError('review_not_pending');
          if (pendingRow.expected_task_version !== target.expected_task_version)
            throw new DomainError('validation_failed');
          // New intent requires the actual pending state: in progress, no live
          // claim, and no current blocker that would make the decision stale.
          if (
            previous.lifecycle !== 'in_progress' ||
            previous.active_claim !== null
          )
            throw new DomainError('invalid_transition');
          unblocked(previous);
          versioned(previous, suppliedVersion);
          if (previous.version !== target.expected_task_version)
            throw new DomainError('conflict_stale_version');
          activeProject(project);
          const saved = await insertDecision(
            client,
            current,
            project.id,
            previous.id,
            target.id,
            kind,
            reason,
          );
          await client.query(
            `DELETE FROM public.task_review_pending
            WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND request_id=$4`,
            [current.workspaceId, project.id, previous.id, target.id],
          );
          if (kind === 'accepted') {
            const completionId = await insertCompletion(
              client,
              current,
              previous,
              target.generation,
              submission.result,
            );
            await applyTaskLifecycle(
              client,
              current,
              previous,
              'done',
              previous.assignee_id,
            );
            await audit(client, current, 'task_review_accepted', previous.id, {
              project_id: project.id,
              request_id: target.id,
              decision_id: saved.id,
              submission_id: target.submission_id,
              generation: target.generation,
              completion_id: completionId,
              mode: target.mode,
              task_version: previous.version,
              version: previous.version + 1,
              reviewer_id: current.principalId,
              previous_assignee_id: previous.assignee_id,
              assignee_id: previous.assignee_id,
            });
            await enqueueWebhookEvent(client, {
              workspaceId: current.workspaceId,
              projectId: project.id,
              eventType: 'task.completed',
              data: {
                task_id: previous.id,
                generation: target.generation,
                // Reuse the frozen completion mode values; the review slice
                // must not invent a new value in the old payload.
                mode: target.mode,
              },
            });
            await enqueueReadyDependents(client, current, project, previous.id);
          } else {
            await applyTaskLifecycle(
              client,
              current,
              previous,
              'open',
              previous.assignee_id,
            );
            await audit(
              client,
              current,
              'task_review_changes_requested',
              previous.id,
              {
                project_id: project.id,
                request_id: target.id,
                decision_id: saved.id,
                submission_id: target.submission_id,
                task_version: previous.version,
                version: previous.version + 1,
                reviewer_id: current.principalId,
                assignee_id: previous.assignee_id,
              },
            );
          }
          return taskReviewSchema.parse({
            request: request(target),
            decision: decision(saved),
            status: kind,
          });
        },
        (value) => value.request.id,
      );
    },
  );
}

/** Accept the pending review: the task completes and dependents unblock. */
export async function acceptTaskReview(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedVersion: number,
  suppliedKey: string,
  suppliedInput: TaskReviewAcceptance,
): Promise<WriteResult<TaskReview>> {
  const input = parsed(taskReviewAcceptanceSchema, suppliedInput);
  return decideTaskReview(
    pool,
    actor,
    taskId,
    suppliedVersion,
    suppliedKey,
    input.request_id,
    input.reason ?? '',
    'accepted',
  );
}

/** Request changes: history is preserved and the task returns to `open`. */
export async function requestReviewChanges(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedVersion: number,
  suppliedKey: string,
  suppliedInput: TaskReviewChangeRequest,
): Promise<WriteResult<TaskReview>> {
  const input = parsed(taskReviewChangeRequestSchema, suppliedInput);
  return decideTaskReview(
    pool,
    actor,
    taskId,
    suppliedVersion,
    suppliedKey,
    input.request_id,
    input.reason,
    'changes_requested',
  );
}

/** Read the bounded review projection for one task. */
export async function getTaskReview(
  pool: Pool,
  actor: Actor,
  taskId: string,
): Promise<TaskReview | null> {
  const id = uuid(taskId);
  return asTask(
    pool,
    actor,
    id,
    'read',
    'read',
    async (client, current, _project, previous) => {
      const target = await latestRequest(client, current, previous.id);
      if (target === undefined) return null;
      const found = await client.query<DecisionRow>(
        `SELECT ${DECISION_COLUMNS} FROM public.task_review_decisions
        WHERE request_id=$1`,
        [target.id],
      );
      const saved = found.rows[0];
      return taskReviewSchema.parse({
        request: request(target),
        decision: saved === undefined ? null : decision(saved),
        status: saved?.decision ?? 'pending',
      });
    },
  );
}
