import type { PoolClient } from 'pg';
import {
  idempotencyKeySchema,
  taskSchema,
  type AgentAction,
  type Task,
} from '@arkebraid/contracts';
import {
  DomainError,
  positiveVersion,
  type Actor,
  type Pool,
  type ProjectRow,
} from './context.js';
import {
  asTask,
  idempotent,
  parsed,
  purgeExpired,
  writable,
  type WriteResult,
} from './core.js';

type Permission = 'writer' | 'human' | 'owner';
type Command =
  | 'claim'
  | 'release'
  | 'complete'
  | 'recover'
  | 'move'
  | 'cancel'
  | 'reopen'
  | 'dependency.add'
  | 'dependency.remove'
  | 'blocker.set'
  | 'blocker.clear'
  | 'labels.set'
  | 'links.add'
  | 'links.remove';

/**
 * Each command fixes its own authorizing action. The mapped type keeps this
 * exhaustive: a new command without an action is a compile error.
 */
const COMMAND_ACTION: Record<Command, AgentAction> = {
  claim: 'claim',
  release: 'release',
  complete: 'complete',
  recover: 'recover',
  move: 'task.move',
  cancel: 'task.cancel',
  reopen: 'task.reopen',
  'dependency.add': 'dependency.add',
  'dependency.remove': 'dependency.remove',
  'blocker.set': 'dependency.add',
  'blocker.clear': 'dependency.remove',
  'labels.set': 'task.label.set',
  'links.add': 'link.create',
  'links.remove': 'link.delete',
};

/** The shared fence precedes replay; only a new intent rechecks mutable execution state. */
export async function taskCommand(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  operation: Command,
  input: unknown,
  permission: Permission,
  execute: (
    client: PoolClient,
    current: Actor,
    project: ProjectRow,
    previous: Task,
    owner: boolean,
  ) => Promise<Task>,
  // Overrides the authorizing action for one call (quick completion uses the
  // human-only `task.quick-complete` action while keeping the `complete`
  // idempotency namespace and replay behavior).
  action: AgentAction = COMMAND_ACTION[operation],
): Promise<WriteResult<Task>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    id,
    'write',
    action,
    async (client, current, project, previous, owner) => {
      if (
        (permission === 'owner' && !owner) ||
        (permission === 'human' && current.proof.kind !== 'session')
      )
        throw new DomainError('forbidden');
      return idempotent(
        client,
        current,
        project.id,
        `task.${operation}`,
        key,
        {
          task_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        200,
        taskSchema,
        () => execute(client, current, project, previous, owner),
      );
    },
  );
}

export function liveTask(project: ProjectRow, task: Task): void {
  writable(project);
  if (task.trashed_at !== null) throw new DomainError('task_trashed');
}
