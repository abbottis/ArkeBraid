import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import {
  idempotencyKeySchema,
  projectReviewPolicyCommandSchema,
  projectReviewPolicySchema,
  reviewHistoryQuerySchema,
  reviewQueueItemSchema,
  reviewQueueQuerySchema,
  reviewQueueSchema,
  taskReviewAcceptanceSchema,
  taskReviewChangeRequestSchema,
  taskReviewDecisionSchema,
  taskReviewHistorySchema,
  taskReviewRequestDetailSchema,
  taskReviewRequestSchema,
  taskReviewSchema,
  taskReviewStatusViewSchema,
  taskReviewSubmitSchema,
  type ProjectReviewPolicy,
  type ReviewQueue,
  type Task,
  type TaskReview,
  type TaskReviewAcceptance,
  type TaskReviewBinding,
  type TaskReviewChangeRequest,
  type TaskReviewDecision,
  type TaskReviewEligibility,
  type TaskReviewHistory,
  type TaskReviewRequest,
  type TaskReviewRequestDetail,
  type TaskReviewStatusView,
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
import {
  writeReviewDecisionNotification,
  writeReviewRequestNotifications,
} from './notification-writer.js';
import { cursor as decodeCursor, encode, fingerprint } from './pagination.js';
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
  created_at: string;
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

/** The same server-derived criterion digest used by the submission snapshot. */
function criterionDigest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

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

/**
 * The newest *live* request. Restored requests are historical records only, so
 * they are never the current review state of a task.
 */
async function latestRequest(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<RequestRow | undefined> {
  const found = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM public.task_reviews
    WHERE workspace_id=$1 AND task_id=$2 AND restored = false
    ORDER BY request_version DESC,id DESC LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  return found.rows[0];
}

/**
 * The newest request regardless of provenance, used only to expose restored
 * history as a frozen record when a task has no live review at all.
 */
async function latestRestoredRequest(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<RequestRow | undefined> {
  const found = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM public.task_reviews
    WHERE workspace_id=$1 AND task_id=$2 AND restored = true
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

/** The immutable decision of the newest request, if that request is decided. */
async function latestDecisionRow(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<DecisionRow | undefined> {
  const found = await client.query<DecisionRow>(
    `SELECT d.id,d.workspace_id,d.project_id,d.task_id,d.request_id,d.decision,
       d.reviewer_id,d.reason,d.created_at
    FROM public.task_reviews AS r
    JOIN public.task_review_decisions AS d ON d.request_id = r.id
    WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.restored = false
    ORDER BY r.request_version DESC,r.id DESC LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  return found.rows[0];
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
    `SELECT id,submitter_id,task_version,criterion_ref,criterion_version,criterion_digest,result,created_at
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
 * The shared fence lives in `review-fence.ts` so `core.ts` and `execution.ts`
 * can consult it without a module cycle; it is re-exported here so existing
 * callers and the public domain surface keep working.
 */
export {
  assertNoPendingReview,
  assertNoPendingReviewForParent,
  pendingReviewExists,
} from './review-fence.js';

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
        /**
         * A restored revision keeps its original source ordinal, which may sit
         * above the live head. The next revision therefore takes the first
         * ordinal no row of this project occupies, so activating a policy can
         * never collide with imported history.
         */
        const occupied = await client.query<{ revision_version: number }>(
          `SELECT revision_version FROM public.project_review_policies
          WHERE workspace_id=$1 AND project_id=$2`,
          [current.workspaceId, project.id],
        );
        const used = new Set(occupied.rows.map((row) => row.revision_version));
        let revisionVersion = expected + 1;
        while (used.has(revisionVersion)) revisionVersion += 1;
        const inserted = await client.query<PolicyRow>(
          `INSERT INTO public.project_review_policies
          (workspace_id,project_id,mode,revision_version,actor_id)
          VALUES ($1,$2,$3,$4,$5)
          RETURNING id,mode,revision_version,actor_id,created_at`,
          [
            current.workspaceId,
            project.id,
            input.mode,
            revisionVersion,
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
      // Tell the human reviewers inside the same transaction, so a committed
      // request and its queued notifications cannot diverge.
      await writeReviewRequestNotifications(client, current, previous, saved);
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
          // The caller's strong If-Match must match the *current* task
          // version, not the frozen post-submit version: pause/resume, labels
          // and links legitimately bump the ETag while the review is pending.
          // Equating the two would permanently strand a legitimate request.
          versioned(previous, suppliedVersion);
          activeProject(project);
          // The frozen submission is provenance. What must still hold under
          // the lock is that the authoritative acceptance criterion is
          // byte-for-byte the one that was submitted.
          if (
            criterionDigest(previous.acceptance_criteria) !==
            target.criterion_digest
          )
            throw new DomainError('review_stale_criterion');
          // A grouping request is still bound to a grouping shape: it remains
          // decidable only while the task still has children and every child
          // is finished. The sibling fences prevent those changes; this
          // re-check under the canonical lock is the authoritative guard.
          if (target.mode === 'grouping') {
            if (previous.child_count === 0)
              throw new DomainError('invalid_transition');
            noUnfinishedChildren(previous);
          }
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
          // The human submitter learns the outcome inside the same
          // transaction; the payload is the ordinary immutable snapshot and
          // never carries the reason or the reviewed result.
          await writeReviewDecisionNotification(
            client,
            current,
            previous,
            target,
            submission.submitter_id,
          );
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
    async (client, current, project, previous) => {
      /**
       * The scoped live pending pointer wins over any newer restored request:
       * a restored record is history and can never be the current review.
       */
      const pending = await pendingRequest(client, current, previous.id);
      const target =
        pending === undefined
          ? await latestRequest(client, current, previous.id)
          : ((await requestById(
              client,
              current,
              project.id,
              previous.id,
              pending.id,
            )) ?? (await latestRequest(client, current, previous.id)));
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

/**
 * Bounded, append-only review history for one task. Ordering is explicit and
 * the continuation is scoped to the caller, task and order so a filtered page
 * never mixes with another scope.
 */
export async function getTaskReviewHistory(
  pool: Pool,
  actor: Actor,
  taskId: string,
  supplied: unknown,
): Promise<TaskReviewHistory> {
  const input = parsed(reviewHistoryQuerySchema, supplied);
  return asTask(
    pool,
    actor,
    uuid(taskId),
    'read',
    'read',
    async (client, current, project, previous) => {
      const newest = input.order === 'newest';
      const bound = fingerprint(actor, project.id, 'task.review.history', [
        previous.id,
        input.order,
      ]);
      const selected = decodeCursor(input.cursor, bound, 'time');
      if (selected !== null && !('at' in selected))
        throw new DomainError('validation_failed');
      const found = await client.query<RequestRow & { cursor_at: string }>(
        `SELECT ${REQUEST_COLUMNS},
          to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
        FROM public.task_reviews
        WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
          AND ($4::timestamptz IS NULL OR (created_at,id)${newest ? '<' : '>'}($4,$5::uuid))
        ORDER BY created_at ${newest ? 'DESC' : 'ASC'},id ${newest ? 'DESC' : 'ASC'}
        LIMIT $6`,
        [
          current.workspaceId,
          project.id,
          previous.id,
          selected?.at ?? null,
          selected?.id ?? null,
          input.limit + 1,
        ],
      );
      const page = found.rows.slice(0, input.limit);
      const ids = page.map((row) => row.id);
      const decided =
        ids.length === 0
          ? new Map<string, DecisionRow>()
          : new Map(
              (
                await client.query<DecisionRow>(
                  `SELECT ${DECISION_COLUMNS} FROM public.task_review_decisions
                  WHERE workspace_id=$1 AND request_id = ANY($2::uuid[])`,
                  [current.workspaceId, ids],
                )
              ).rows.map((row) => [row.request_id, row]),
            );
      const last = page.at(-1);
      const hasMore = found.rows.length > input.limit;
      return taskReviewHistorySchema.parse({
        items: page.map((row) => {
          const saved = decided.get(row.id);
          return taskReviewSchema.parse({
            request: request(row),
            decision: saved === undefined ? null : decision(saved),
            status: saved?.decision ?? (row.restored ? null : 'pending'),
          });
        }),
        next_cursor:
          hasMore && last !== undefined
            ? encode({ f: bound, at: last.cursor_at, id: last.id })
            : null,
        has_more: hasMore,
      });
    },
  );
}

/**
 * The additive task-scoped review read used by the human UI.
 *
 * It returns the server's own binding decision for this task (never a value a
 * client could infer from the project policy or from an unrelated submission
 * list), the current pending request together with the immutable result it
 * points at, the latest decision and the caller's own eligibility. Mutable
 * preconditions stay with the kernel: `can_decide` is only the authority half,
 * and every decision re-checks the live state under the project lock.
 */
export async function getTaskReviewStatus(
  pool: Pool,
  actor: Actor,
  taskId: string,
): Promise<TaskReviewStatusView> {
  return asTask(
    pool,
    actor,
    uuid(taskId),
    'read',
    'read',
    async (client, current, project, previous, owner) => {
      const policyRow = await currentPolicyRow(client, current, project.id);
      const pending = await pendingRequest(client, current, previous.id);
      /**
       * The scoped live pending pointer is the current review; a newer
       * restored request is history and must never displace it. Only when the
       * task has no live review at all does a restored request appear, as a
       * frozen record with no status.
       */
      const live = await latestRequest(client, current, previous.id);
      const latest =
        pending === undefined
          ? live
          : ((await requestById(
              client,
              current,
              project.id,
              previous.id,
              pending.id,
            )) ?? live);
      const historical =
        latest === undefined
          ? await latestRestoredRequest(client, current, previous.id)
          : undefined;
      const savedDecision = await latestDecisionRow(
        client,
        current,
        previous.id,
      );
      /**
       * A frozen restored record keeps its own historical decision; the live
       * projection above deliberately ignores restored requests, so the
       * decision is read for that request directly.
       */
      const restoredDecision =
        historical === undefined
          ? undefined
          : (
              await client.query<DecisionRow>(
                `SELECT ${DECISION_COLUMNS} FROM public.task_review_decisions
                WHERE workspace_id=$1 AND request_id=$2`,
                [current.workspaceId, historical.id],
              )
            ).rows[0];
      const record = latest ?? historical;
      const shownDecision =
        latest !== undefined ? savedDecision : restoredDecision;
      let detail: TaskReviewRequestDetail | null = null;
      if (record !== undefined) {
        const submission = await submissionRow(
          client,
          current,
          project.id,
          record.submission_id,
        );
        if (submission !== undefined)
          detail = taskReviewRequestDetailSchema.parse({
            ...request(record),
            result: submission.result,
            submitter_id: submission.submitter_id,
            submitted_at: new Date(submission.created_at).toISOString(),
          });
      }
      const pin =
        previous.active_claim === null
          ? DIRECT_CLAIM_PIN
          : await claimReviewPin(
              client,
              current,
              previous,
              previous.active_claim.generation,
            );
      // The binding is the server's answer, never a value a client could
      // infer from the project policy or from another projection. A pending
      // request wins outright; a live claim's stored pin is decisive (a
      // pre-toggle direct claim stays direct after activation, and a claim
      // created under `review` stays bound after deactivation); only the
      // claim-free case consults the current policy or a retained rework
      // obligation.
      const binding: TaskReviewBinding =
        pending !== undefined
          ? 'review'
          : previous.active_claim !== null
            ? pin.reviewRequired
              ? 'review'
              : 'direct'
            : (await reviewRequiredForTask(client, current, previous))
              ? 'review'
              : 'direct';
      const access = owner
        ? { level: 'write' as const, role: 'owner' as const }
        : (
            await client.query<{ level: string; role: string | null }>(
              `SELECT level, role FROM public.project_access
                WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3`,
              [current.workspaceId, project.id, current.principalId],
            )
          ).rows[0];
      const canWrite = owner || access?.level === 'write';
      const projectRole: TaskReviewEligibility['project_role'] = owner
        ? 'owner'
        : access !== undefined &&
            access.level === 'write' &&
            access.role === 'maintainer'
          ? 'maintainer'
          : null;
      const human = current.proof.kind === 'session';
      const distinct =
        detail !== null &&
        detail.requested_by_id !== current.principalId &&
        detail.submitter_id !== current.principalId;
      const blocked =
        previous.manual_blocker !== null ||
        previous.blocking_prerequisite_count > 0 ||
        previous.blocking_question_count > 0;
      // Authority alone is not enough: a paused or archived project, a
      // trashed task or a currently blocked task cannot be decided. The
      // history stays readable either way, so this only suppresses the
      // affordance.
      const available =
        project.status === 'active' && previous.trashed_at === null && !blocked;
      const canDecide =
        human &&
        projectRole !== null &&
        pending !== undefined &&
        distinct &&
        available;
      const decisionBlockedReason: TaskReviewEligibility['decision_blocked_reason'] =
        canDecide
          ? null
          : pending === undefined
            ? 'not_pending'
            : !human
              ? 'not_human'
              : !available
                ? 'unavailable'
                : projectRole === null
                  ? 'not_reviewer'
                  : 'submitter';
      // Mirror the kernel's three submission forms so the surface never
      // offers a form the kernel would refuse: claimed needs the actor's own
      // live claim on an in-progress task, quick needs a claim-free
      // executable leaf with no foreign assignee (and is human-only, like the
      // existing quick completion), grouping needs a claim-free unfinished
      // parent whose children are all finished.
      const open =
        previous.lifecycle === 'open' || previous.lifecycle === 'in_progress';
      const ownClaim =
        previous.active_claim !== null &&
        previous.active_claim.principal_id === current.principalId;
      const foreignAssignee =
        previous.assignee_id !== null &&
        previous.assignee_id !== current.principalId;
      const formEligible = ownClaim
        ? previous.lifecycle === 'in_progress' &&
          previous.assignee_id === current.principalId
        : previous.active_claim !== null
          ? false
          : previous.child_count > 0
            ? open && previous.open_child_count === 0
            : open && !foreignAssignee && human;
      const canSubmit =
        binding === 'review' &&
        pending === undefined &&
        project.status === 'active' &&
        previous.trashed_at === null &&
        !blocked &&
        canWrite &&
        formEligible;
      return taskReviewStatusViewSchema.parse({
        task_id: previous.id,
        task_version: previous.version,
        request: detail,
        decision: shownDecision === undefined ? null : decision(shownDecision),
        status:
          pending !== undefined ? 'pending' : (shownDecision?.decision ?? null),
        eligibility: {
          binding,
          pinned: pin.reviewRequired,
          review_policy_revision_id: policyRow?.id ?? null,
          can_submit: canSubmit,
          can_decide: canDecide,
          project_role: projectRole,
          decision_blocked_reason: decisionBlockedReason,
        },
      });
    },
  );
}

/**
 * Principal-scoped reviewer queue: the live pending requests the caller may
 * decide. Self-submissions are excluded because the kernel refuses them, and
 * only active projects are listed so every entry is actually decidable. The
 * caller's role is uniform per workspace (owner) or maintainer.
 */
export async function listReviewQueue(
  pool: Pool,
  actor: Actor,
  supplied: unknown,
): Promise<ReviewQueue> {
  const input = parsed(reviewQueueQuerySchema, supplied);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    const newest = input.order === 'newest';
    const bound = fingerprint(current, 'workspace', 'review.queue', [
      input.order,
    ]);
    const selected = decodeCursor(input.cursor, bound, 'time');
    if (selected !== null && !('at' in selected))
      throw new DomainError('validation_failed');
    const found = await client.query<{
      request_id: string;
      submission_id: string;
      task_id: string;
      project_id: string;
      project_name: string;
      mode: 'claimed' | 'quick' | 'grouping';
      task_version: number;
      expected_task_version: number;
      criterion_ref: string;
      criterion_version: string;
      criterion_digest: string;
      criteria_missing: boolean;
      generation: string | null;
      requested_by_id: string;
      requested_at: string;
      cursor_at: string;
    }>(
      `SELECT q.request_id,r.submission_id,r.task_id,r.project_id,p.name AS project_name,
         r.mode,r.task_version,r.expected_task_version,r.criterion_ref,
         r.criterion_version,r.criterion_digest,r.criteria_missing,r.generation,
         r.requested_by_id,
         to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS requested_at,
         to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM public.task_review_pending AS q
       JOIN public.task_reviews AS r
         ON r.workspace_id=q.workspace_id AND r.id=q.request_id
       JOIN public.projects AS p
         ON p.workspace_id=q.workspace_id AND p.id=q.project_id
       WHERE q.workspace_id=$1 AND r.requested_by_id <> $2 AND p.status='active'
         AND ($3::boolean OR EXISTS (
           SELECT 1 FROM public.project_access AS pa
           WHERE pa.workspace_id=q.workspace_id AND pa.project_id=q.project_id
             AND pa.principal_id=$2 AND pa.level='write' AND pa.role='maintainer'
         ))
         AND ($4::timestamptz IS NULL OR (q.created_at,q.request_id)${newest ? '<' : '>'}($4,$5::uuid))
       ORDER BY q.created_at ${newest ? 'DESC' : 'ASC'},q.request_id ${newest ? 'DESC' : 'ASC'}
       LIMIT $6`,
      [
        current.workspaceId,
        current.principalId,
        owner,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = found.rows.slice(0, input.limit);
    const last = page.at(-1);
    const hasMore = found.rows.length > input.limit;
    return reviewQueueSchema.parse({
      items: page.map((row) =>
        reviewQueueItemSchema.parse({
          request_id: row.request_id,
          submission_id: row.submission_id,
          task_id: row.task_id,
          project_id: row.project_id,
          project_name: row.project_name,
          project_role: owner ? 'owner' : 'maintainer',
          mode: row.mode,
          task_version: row.task_version,
          expected_task_version: row.expected_task_version,
          criterion_ref: row.criterion_ref,
          criterion_version: row.criterion_version,
          criterion_digest: row.criterion_digest,
          criteria_missing: row.criteria_missing,
          generation: row.generation,
          requested_by_id: row.requested_by_id,
          requested_at: row.requested_at,
        }),
      ),
      next_cursor:
        hasMore && last !== undefined
          ? encode({ f: bound, at: last.cursor_at, id: last.request_id })
          : null,
      has_more: hasMore,
    });
  });
}

/**
 * Bounded pending-review page for the opt-in project-context `review` section.
 * The caller has already authorized project read; the caller's decision
 * authority is checked by the context projection before this runs. Ordering is
 * newest first with a caller-, project- and time-scoped continuation so a
 * concurrent submission cannot shift the page.
 */
export async function listProjectReviewsForContext(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  input: { limit: number; cursor?: string | undefined },
): Promise<{
  reviews: ContextReviewRow[];
  returned: number;
  total: number;
  next_cursor: string | null;
}> {
  const bound = fingerprint(actor, projectId, 'context_reviews', null);
  const selected = decodeCursor(input.cursor, bound, 'time') as {
    f: string;
    at: string;
    id: string;
  } | null;
  const found = await client.query<ContextReviewRow & { cursor_at: string }>(
    `SELECT q.request_id,r.submission_id,r.task_id,t.number AS task_number,
       t.title AS task_title,r.mode,r.task_version,r.expected_task_version,
       r.criterion_ref,r.criterion_version,r.criterion_digest,r.criteria_missing,
       r.generation,r.requested_by_id,
       to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS requested_at,
       to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
     FROM public.task_review_pending AS q
     JOIN public.task_reviews AS r
       ON r.workspace_id=q.workspace_id AND r.id=q.request_id
     JOIN public.tasks AS t
       ON t.workspace_id=q.workspace_id AND t.project_id=q.project_id
      AND t.id=q.task_id
     WHERE q.workspace_id=$1 AND q.project_id=$2
       AND ($3::timestamptz IS NULL OR (q.created_at,q.request_id)<($3,$4::uuid))
     ORDER BY q.created_at DESC,q.request_id DESC
     LIMIT $5`,
    [
      actor.workspaceId,
      projectId,
      selected?.at ?? null,
      selected?.id ?? null,
      input.limit + 1,
    ],
  );
  const page = found.rows.slice(0, input.limit);
  const last = page.at(-1);
  const hasMore = found.rows.length > input.limit;
  const total = await client
    .query<{ total: number }>(
      `SELECT count(*)::int AS total FROM public.task_review_pending
       WHERE workspace_id=$1 AND project_id=$2`,
      [actor.workspaceId, projectId],
    )
    .then((result) => result.rows[0]?.total ?? 0);
  return {
    reviews: page.map(({ cursor_at, ...row }) => {
      // `cursor_at` is the opaque keyset key, not part of the review payload.
      void cursor_at;
      return row;
    }),
    returned: page.length,
    total,
    next_cursor:
      hasMore && last !== undefined
        ? encode({ f: bound, at: last.cursor_at, id: last.request_id })
        : null,
  };
}

export interface ContextReviewRow {
  request_id: string;
  submission_id: string;
  task_id: string;
  task_number: number;
  task_title: string;
  mode: 'claimed' | 'quick' | 'grouping';
  task_version: number;
  expected_task_version: number;
  criterion_ref: string;
  criterion_version: string;
  criterion_digest: string;
  criteria_missing: boolean;
  generation: string | null;
  requested_by_id: string;
  requested_at: string;
}
