import type { PoolClient } from 'pg';
import {
  contextPolicyCommandSchema,
  contextPolicySchema,
  idempotencyKeySchema,
  type ContextPolicy,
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
  audit,
  idempotent,
  parsed,
  purgeExpired,
  writable,
} from './core.js';

/**
 * WP14: the separate, default-off per-project policy that decides whether a
 * fresh normal claim also retains the exact authored `working_rules` and
 * `acceptance_criteria` text.
 *
 * The policy is independent of the common snapshot metadata: turning it off
 * never removes an existing copy, and turning it on never backfills. Only the
 * current active human workspace-owner session may change it, under the
 * canonical project lock, with a strong revision fence and idempotency, exactly
 * like the project review policy it mirrors. A policy revision records only the
 * mode and its identifiers, never any authored text.
 */

interface ContextPolicyRow {
  id: string;
  mode: string;
  revision_version: number;
  actor_id: string;
  created_at: Date;
}

function policy(
  row: ContextPolicyRow | undefined,
  projectId: string,
): ContextPolicy {
  if (row === undefined)
    return contextPolicySchema.parse({
      project_id: projectId,
      mode: 'disabled',
      revision_id: null,
      revision_version: null,
      actor_id: null,
      changed_at: null,
    });
  return contextPolicySchema.parse({
    project_id: projectId,
    mode: row.mode,
    revision_id: row.id,
    revision_version: row.revision_version,
    actor_id: row.actor_id,
    changed_at: new Date(row.created_at).toISOString(),
  });
}

async function currentPolicyRow(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<ContextPolicyRow | undefined> {
  const found = await client.query<ContextPolicyRow>(
    `SELECT id,mode,revision_version,actor_id,created_at
       FROM public.project_context_policies
      WHERE workspace_id=$1 AND project_id=$2
      ORDER BY revision_version DESC,id DESC LIMIT 1`,
    [workspaceId, projectId],
  );
  return found.rows[0];
}

/** The current policy projection. No revision at all is the `disabled` default. */
export async function currentContextPolicy(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
): Promise<ContextPolicy> {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'read',
    );
    return policy(
      await currentPolicyRow(client, current.workspaceId, project.id),
      project.id,
    );
  });
}

/**
 * The current policy mode, read inside the claim transaction while the
 * canonical project lock is held. It never returns anything but the stored
 * mode, so a missing or unreadable revision fails closed to `disabled`.
 */
export async function currentContextPolicyMode(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<'disabled' | 'enabled'> {
  const row = await currentPolicyRow(client, workspaceId, projectId);
  return row?.mode === 'enabled' ? 'enabled' : 'disabled';
}

/**
 * Activate or deactivate the opt-in context policy. Only a current active
 * human workspace-owner session may call this; agents and project maintainers
 * are refused even with a full-write credential.
 */
export async function setContextPolicy(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedVersion: number | null,
  suppliedKey: string,
  suppliedInput: unknown,
): Promise<WriteResult<ContextPolicy>> {
  const projectId = uuid(suppliedProjectId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(contextPolicyCommandSchema, suppliedInput);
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
    writable(project);
    return idempotent(
      client,
      current,
      project.id,
      'project.context_policy',
      key,
      {
        project_id: project.id,
        mode: input.mode,
        expected_revision_version: suppliedVersion,
      },
      200,
      contextPolicySchema,
      async () => {
        const before = await currentPolicyRow(
          client,
          current.workspaceId,
          project.id,
        );
        const expected = suppliedVersion ?? 0;
        if ((before?.revision_version ?? 0) !== expected)
          throw new DomainError('conflict_stale_version');
        // The policy is excluded from interchange, so no imported row can
        // occupy an ordinal; the next revision is simply expected + 1.
        const revisionVersion = expected + 1;
        const inserted = await client.query<ContextPolicyRow>(
          `INSERT INTO public.project_context_policies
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
          'project_context_policy_changed',
          project.id,
          {
            project_id: project.id,
            mode: row.mode,
            previous_mode: before?.mode ?? 'disabled',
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
