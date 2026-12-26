import type { PoolClient } from 'pg';
import { DomainError, type Actor } from './context.js';

/**
 * WP09 slice 2: the shared scoped pending-review fence.
 *
 * A pending review is `in_progress` with no active claim and keeps its
 * assignee, so a re-claim, quick completion, recovery, PATCH, cancel, reopen,
 * trash, move or dependency write could otherwise bypass or strand the
 * immutable submission. Every sibling task transition and every Ready SQL
 * selection consults this one predicate instead of re-deriving it.
 *
 * It lives in its own module so the fence can be used by `core.ts` and
 * `execution.ts` without importing `reviews.ts` (which imports them back).
 */
export async function pendingReviewExists(
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<boolean> {
  const found = await client.query<{ request_id: string }>(
    `SELECT request_id FROM public.task_review_pending
    WHERE workspace_id=$1 AND task_id=$2 LIMIT 1`,
    [actor.workspaceId, taskId],
  );
  return found.rows[0] !== undefined;
}

/** Refuse a sibling transition while a review request is still pending. */
export async function assertNoPendingReview(
  client: PoolClient,
  actor: Actor,
  task: Pick<{ id: string }, 'id'>,
): Promise<void> {
  if (await pendingReviewExists(client, actor, task.id))
    throw new DomainError('review_required');
}

/**
 * Refuse a change to a child task while its parent has a live review request.
 * A grouping request is decided against the parent's child topology and
 * unfinished-child state, so reopening, trashing, restoring or moving a child
 * out would silently re-author what is being decided.
 */
export async function assertNoPendingReviewForParent(
  client: PoolClient,
  actor: Actor,
  task: { parent_id: string | null },
): Promise<void> {
  if (task.parent_id === null) return;
  if (await pendingReviewExists(client, actor, task.parent_id))
    throw new DomainError('review_required');
}
