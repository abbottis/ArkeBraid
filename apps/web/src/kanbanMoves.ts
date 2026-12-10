import type { Task, TaskMove } from '@arkebraid/contracts';
import type { BoardCommand, TaskListView } from './drafts.js';
import type { KanbanDestination } from './KanbanBoard.js';
import { taskExecutionAvailability } from './taskExecutionAvailability.js';

type Lifecycle = Task['lifecycle'];
type ProjectStatus = 'active' | 'paused' | 'archived';

const targetLifecycle = {
  claim: 'in_progress',
  complete: 'done',
  cancel: 'cancelled',
  reopen: 'open',
} as const;

function unfinished(task: Task) {
  return task.lifecycle === 'open' || task.lifecycle === 'in_progress';
}

function makeMove(
  parent: Task | null,
  relative?: TaskMove['relative'],
): BoardCommand {
  return {
    kind: 'move',
    body: {
      parent_id: parent?.id ?? null,
      ...(parent ? { parent_version: parent.version } : {}),
      ...(relative ? { relative } : {}),
    },
  };
}

export function kanbanCommands(
  tasks: Task[],
  status: ProjectStatus,
  sort: TaskListView['boardSort'],
  actorId: string,
  actorKind: 'human' | 'agent',
) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  function lifecycle(task: Task, destination: Lifecycle): BoardCommand | null {
    if (status === 'archived' || task.lifecycle === destination) return null;
    const { canStart, canClaimDone, canUnclaimedDone } =
      taskExecutionAvailability(task, actorId, actorKind, status);
    if (destination === 'in_progress' && canStart)
      return { kind: 'claim', body: {} };
    if (destination === 'done' && canClaimDone && task.active_claim)
      return {
        kind: 'complete',
        body: {
          mode: 'claimed',
          generation: task.active_claim.generation,
          result: '',
        },
      };
    if (destination === 'done' && canUnclaimedDone)
      return {
        kind: 'complete',
        body: { mode: task.child_count ? 'grouping' : 'quick', result: '' },
      };
    if (task.active_claim) return null;
    if (
      destination === 'cancelled' &&
      unfinished(task) &&
      task.open_child_count === 0
    )
      return { kind: 'cancel', body: {} };
    if (destination === 'open' && !unfinished(task))
      return { kind: 'reopen', body: {} };
    return null;
  }

  function placement(
    task: Task,
    destination: KanbanDestination,
  ): BoardCommand | null {
    if (destination.lifecycle !== task.lifecycle)
      return lifecycle(task, destination.lifecycle);
    if (status === 'archived' || sort !== 'manual' || task.active_claim)
      return null;
    if (!destination.anchor) return null;
    const anchor = byId.get(destination.anchor.id);
    if (
      !anchor ||
      anchor.id === task.id ||
      anchor.parent_id !== task.parent_id ||
      anchor.lifecycle !== task.lifecycle
    )
      return null;
    const parent = task.parent_id ? byId.get(task.parent_id) : null;
    if (task.parent_id && !parent) return null;
    return makeMove(parent ?? null, {
      task_id: anchor.id,
      version: anchor.version,
      side: destination.anchor.side,
    });
  }

  function actions(task: Task) {
    const siblings = tasks.filter(
      (candidate) => candidate.parent_id === task.parent_id,
    );
    const peers = siblings.filter(
      (candidate) => candidate.lifecycle === task.lifecycle,
    );
    const peerIndex = peers.findIndex(({ id }) => id === task.id);
    const previous = peers[peerIndex - 1];
    const next = peers[peerIndex + 1];
    const previousSibling =
      siblings[siblings.findIndex(({ id }) => id === task.id) - 1];
    const parent = task.parent_id && byId.get(task.parent_id);
    const grandparent =
      parent && parent.parent_id && byId.get(parent.parent_id);
    const movable = status !== 'archived' && task.active_claim === null;
    return {
      up: previous
        ? placement(task, {
            lifecycle: task.lifecycle,
            anchor: { id: previous.id, side: 'before' },
          })
        : null,
      down: next
        ? placement(task, {
            lifecycle: task.lifecycle,
            anchor: { id: next.id, side: 'after' },
          })
        : null,
      indent:
        movable &&
        previousSibling &&
        !previousSibling.active_claim &&
        (!unfinished(task) || unfinished(previousSibling))
          ? makeMove(previousSibling)
          : null,
      outdent:
        movable && parent && (!parent.parent_id || grandparent)
          ? makeMove(grandparent || null)
          : null,
    };
  }
  return { placement, lifecycle, actions };
}

export function previewBoardMove(
  tasks: Task[],
  id: string,
  command: BoardCommand,
): Task[] {
  const task = tasks.find((candidate) => candidate.id === id);
  if (!task) return tasks;
  if (command.kind !== 'move') {
    const lifecycle = targetLifecycle[command.kind];
    return tasks.map((candidate) =>
      candidate.id === id ? { ...task, lifecycle } : candidate,
    );
  }

  const update = { ...task, parent_id: command.body.parent_id };
  const relative = command.body.relative;
  if (!relative)
    return tasks.map((candidate) => (candidate.id === id ? update : candidate));

  const remaining = tasks.filter((candidate) => candidate.id !== id);
  const anchor = remaining.findIndex(
    (candidate) => candidate.id === relative.task_id,
  );
  if (anchor < 0) return tasks;
  const index = anchor + (relative.side === 'after' ? 1 : 0);
  return [...remaining.slice(0, index), update, ...remaining.slice(index)];
}
