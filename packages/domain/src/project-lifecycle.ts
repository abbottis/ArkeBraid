import {
  projectLifecycleCommandSchema,
  type AgentAction,
  type ProjectLifecycleCommand,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  COLUMNS,
  DomainError,
  MAX_VERSION,
  positiveVersion,
  project,
  uuid,
  type Actor,
  type Pool,
  type Project,
  type ProjectRow,
} from './context.js';
import { audit, parsed } from './core.js';

const transitions = {
  pause: { from: ['active'], to: 'paused', event: 'project_paused' },
  resume: { from: ['paused'], to: 'active', event: 'project_resumed' },
  archive: {
    from: ['active', 'paused'],
    to: 'archived',
    event: 'project_archived',
  },
  unarchive: { from: ['archived'], to: null, event: 'project_unarchived' },
} satisfies Record<
  ProjectLifecycleCommand['action'],
  { from: Project['status'][]; to: Project['status'] | null; event: string }
>;

/** Each lifecycle command fixes its own authorizing action. */
const LIFECYCLE_ACTION: Record<ProjectLifecycleCommand['action'], AgentAction> =
  {
    pause: 'project.pause',
    resume: 'project.resume',
    archive: 'project.archive',
    unarchive: 'project.unarchive',
  };

export async function transitionProject(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  expectedVersion: number,
  input: ProjectLifecycleCommand,
): Promise<Project> {
  const id = uuid(suppliedId);
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const command = parsed(projectLifecycleCommandSchema, input);
  const transition = transitions[command.action];
  const target =
    command.action === 'unarchive'
      ? command.status
      : transitions[command.action].to;
  return asActor(pool, actor, id, async (client, current, owner) => {
    const previous = await authorizedProject(
      client,
      current,
      owner,
      id,
      'maintain',
      true,
      LIFECYCLE_ACTION[command.action],
    );
    if (previous.version !== expectedVersion)
      throw new DomainError('conflict_stale_version');
    const allowedSources: readonly Project['status'][] = transition.from;
    if (!allowedSources.includes(previous.status))
      throw new DomainError('invalid_transition');
    if (previous.version === MAX_VERSION)
      throw new DomainError('service_unavailable');

    const scope = [current.workspaceId, id];
    if (command.action === 'archive') {
      const claim = await client.query(
        `SELECT 1 FROM public.claims
         WHERE workspace_id=$1 AND project_id=$2 AND state='active' LIMIT 1`,
        scope,
      );
      if (claim.rowCount) throw new DomainError('conflict_existing_claim');
      // Archiving would strand a live immutable submission. Pausing and
      // resuming stay allowed: they bump every task ETag, but the review
      // decision re-reads the current criterion and blockers under the lock,
      // so a legitimate pending request survives that revision churn.
      const pending = await client.query(
        `SELECT 1 FROM public.task_review_pending
         WHERE workspace_id=$1 AND project_id=$2 LIMIT 1`,
        scope,
      );
      if (pending.rowCount) throw new DomainError('review_required');
    }

    const updated = await client.query<ProjectRow>(
      `UPDATE public.projects AS p
       SET status=$3, version=version+1, updated_at=clock_timestamp()
       WHERE p.workspace_id=$1 AND p.id=$2 RETURNING ${COLUMNS}`,
      [...scope, target],
    );
    const row = updated.rows[0];
    if (row === undefined) throw new DomainError('service_unavailable');

    // Project state is part of every task's write eligibility, including restore.
    const tasks = await client.query<{
      versions_available: boolean;
      changed: string;
    }>(
      `WITH locked AS MATERIALIZED (
         SELECT id, version FROM public.tasks
         WHERE workspace_id=$1 AND project_id=$2 ORDER BY id FOR UPDATE
       ), bumped AS (
         UPDATE public.tasks AS t SET version=t.version+1, updated_at=p.updated_at
         FROM locked, public.projects AS p
         WHERE t.id=locked.id AND locked.version<$3
           AND p.workspace_id=$1 AND p.id=$2
         RETURNING t.id
       )
       SELECT NOT EXISTS (SELECT 1 FROM locked WHERE version >= $3) AS versions_available,
              (SELECT count(*) FROM bumped) AS changed`,
      [...scope, MAX_VERSION],
    );
    const taskVersions = tasks.rows[0];
    if (!taskVersions?.versions_available)
      throw new DomainError('service_unavailable');
    await audit(client, current, transition.event, id, {
      previous_status: previous.status,
      status: row.status,
      previous_version: previous.version,
      version: row.version,
      affected_task_count: Number(taskVersions.changed),
    });
    return project({ ...row, current_role: previous.current_role });
  });
}
