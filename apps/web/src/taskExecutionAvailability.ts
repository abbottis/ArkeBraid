import type { Task } from '@arkebraid/contracts';
import { blockingReasons } from './TaskHierarchy.js';

export function taskExecutionAvailability(
  task: Task,
  actorId: string,
  actorKind: 'human' | 'agent',
  status: 'active' | 'paused' | 'archived',
) {
  const available =
    status === 'active' &&
    task.trashed_at === null &&
    blockingReasons(task).length === 0;
  const isOwnOrUnassigned =
    task.assignee_id === null || task.assignee_id === actorId;
  const executable =
    task.lifecycle === 'open' ||
    (task.lifecycle === 'in_progress' && task.assignee_id === actorId);
  const grouping = task.child_count > 0;
  const unfinished =
    task.lifecycle === 'open' || task.lifecycle === 'in_progress';
  const ownClaim = task.active_claim?.principal_id === actorId;
  const leafWithoutClaim =
    task.active_claim === null && isOwnOrUnassigned && executable;

  return {
    canStart: available && !grouping && leafWithoutClaim,
    canClaimDone: available && ownClaim,
    canUnclaimedDone:
      available &&
      task.active_claim === null &&
      actorKind === 'human' &&
      (grouping ? unfinished && task.open_child_count === 0 : leafWithoutClaim),
  };
}
