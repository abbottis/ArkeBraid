import { randomUUID } from 'node:crypto';
import {
  notificationChannelSchema,
  notificationInboxQuerySchema,
  notificationItemSchema,
  notificationListResponseSchema,
  notificationPreferencePatchSchema,
  notificationPreferenceResponseSchema,
  notificationPreferencesResponseSchema,
  type NotificationChannel,
  type NotificationPreference,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import {
  asActor,
  currentProof,
  DomainError,
  MAX_VERSION,
  positiveVersion,
  transaction,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { cursor, encode, fingerprint, pageInput } from './pagination.js';

const inboxColumns = `n.id,n.project_id,p.name AS project_name,n.task_id,n.question_id,n.event,
  to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(n.read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS read_at`;
const defaultPreference: NotificationPreference = {
  enabled: false,
  verified: false,
  version: 0,
};
const preferenceColumns = 'enabled,binding_id IS NOT NULL AS verified,version';

function asHuman<T>(
  pool: Pool,
  actor: Actor,
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  return asActor(pool, actor, undefined, (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    return run(client, current);
  });
}

export async function listNotifications(
  pool: Pool,
  actor: Actor,
  supplied: unknown,
) {
  const input = pageInput(notificationInboxQuerySchema, supplied);
  return asHuman(pool, actor, async (client, current) => {
    const bound = fingerprint(
      current,
      current.workspaceId,
      'inbox',
      input.state,
    );
    const selected = cursor(input.cursor, bound, 'time');
    if (selected && !('at' in selected))
      throw new DomainError('validation_failed');
    const result = await client.query(
      `SELECT ${inboxColumns}
      FROM public.notifications n
      JOIN public.projects p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
      WHERE n.workspace_id=$1 AND n.recipient_id=$2
      AND (NOT $3::boolean OR n.read_at IS NULL)
      AND ($4::timestamptz IS NULL OR (n.created_at,n.id)<($4,$5::uuid))
      ORDER BY n.created_at DESC,n.id DESC LIMIT $6`,
      [
        current.workspaceId,
        current.principalId,
        input.state === 'unread',
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const notifications = result.rows
      .slice(0, input.limit)
      .map((row) => notificationItemSchema.parse(row));
    const last = notifications.at(-1);
    return notificationListResponseSchema.parse({
      notifications,
      returned: notifications.length,
      next_cursor:
        result.rows.length > input.limit && last
          ? encode({ f: bound, at: last.created_at, id: last.id })
          : null,
    });
  });
}

export async function markNotificationRead(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
) {
  const id = uuid(suppliedId);
  return asHuman(pool, actor, async (client, current) => {
    const select = `SELECT ${inboxColumns} FROM public.notifications n
      JOIN public.projects p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3`;
    const values = [current.workspaceId, current.principalId, id];
    const result = await client.query(`${select} FOR UPDATE OF n`, values);
    if (!result.rows[0]) throw new DomainError('not_found');
    const notification = notificationItemSchema.parse(result.rows[0]);
    if (notification.read_at !== null) return { notification };
    await currentProof(client, current);
    const saved = await client.query(
      `UPDATE public.notifications n SET read_at=clock_timestamp()
      FROM public.projects p
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3
        AND p.workspace_id=n.workspace_id AND p.id=n.project_id
      RETURNING ${inboxColumns}`,
      values,
    );
    return { notification: notificationItemSchema.parse(saved.rows[0]) };
  });
}

export async function getNotificationPreferences(pool: Pool, actor: Actor) {
  return asHuman(pool, actor, async (client, current) => {
    const { rows } = await client.query<
      NotificationPreference & { channel: NotificationChannel }
    >(
      `SELECT channel,${preferenceColumns} FROM public.notification_channels
      WHERE workspace_id=$1 AND principal_id=$2`,
      [current.workspaceId, current.principalId],
    );
    const channels = { email: defaultPreference, telegram: defaultPreference };
    for (const { channel, ...preference } of rows)
      channels[channel] = preference;
    return notificationPreferencesResponseSchema.parse({ channels });
  });
}

export async function updateNotificationPreference(
  pool: Pool,
  actor: Actor,
  suppliedChannel: unknown,
  expectedVersion: number,
  suppliedPatch: unknown,
) {
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  const patch = notificationPreferencePatchSchema.safeParse(suppliedPatch);
  if (
    !channel.success ||
    !patch.success ||
    (expectedVersion !== 0 && !positiveVersion(expectedVersion))
  )
    throw new DomainError('validation_failed');

  return asHuman(pool, actor, async (client, current) => {
    const values = [
      current.workspaceId,
      current.principalId,
      channel.data,
      patch.data.enabled,
    ];
    if (expectedVersion === MAX_VERSION) {
      const result = await client.query<{ version: number }>(
        `SELECT version FROM public.notification_channels
        WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3 FOR SHARE`,
        values.slice(0, 3),
      );
      throw new DomainError(
        result.rows[0]?.version === MAX_VERSION
          ? 'service_unavailable'
          : 'conflict_stale_version',
      );
    }
    const { rows } =
      expectedVersion === 0
        ? await client.query<NotificationPreference>(
            `INSERT INTO public.notification_channels(workspace_id,principal_id,channel,enabled)
            VALUES($1,$2,$3,$4)
            ON CONFLICT (workspace_id,principal_id,channel) DO NOTHING
            RETURNING ${preferenceColumns}`,
            values,
          )
        : await client.query<NotificationPreference>(
            `UPDATE public.notification_channels SET enabled=$4, version=version+1
            WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3 AND version=$5
            RETURNING ${preferenceColumns}`,
            [...values, expectedVersion],
          );
    const preference = rows[0];
    if (!preference) throw new DomainError('conflict_stale_version');
    await auditPreference(
      client,
      current.workspaceId,
      current.principalId,
      'notification_preference_updated',
      {
        channel: channel.data,
        previous_version: expectedVersion,
        version: preference.version,
      },
    );
    return notificationPreferenceResponseSchema.parse({
      channel: channel.data,
      preference,
    });
  });
}

async function auditPreference(
  client: PoolClient,
  workspace: string,
  principal: string,
  event: 'notification_preference_updated' | 'notification_binding_updated',
  metadata: object,
) {
  await client.query(
    `INSERT INTO public.activity_log(workspace_id,actor_id,subject_id,event,metadata)
    VALUES($1,$2,$2,$3,$4::jsonb)`,
    [workspace, principal, event, JSON.stringify(metadata)],
  );
}

/** Trusted local attestation of a separately verified destination. */
export async function attestNotificationBinding(
  pool: Pool,
  suppliedWorkspace: string,
  suppliedChannel: unknown,
  destination: string | null,
): Promise<boolean> {
  const workspace = uuid(suppliedWorkspace);
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  if (
    !channel.success ||
    (destination !== null &&
      (channel.data === 'email'
        ? Buffer.byteLength(destination, 'utf8') > 254 ||
          !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
            destination,
          )
        : !/^[1-9][0-9]{0,15}$/.test(destination)))
  )
    throw new DomainError('validation_failed');
  return transaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT p.id FROM public.principals p JOIN public.memberships m
      ON m.workspace_id=p.workspace_id AND m.principal_id=p.id
      WHERE p.workspace_id=$1 AND p.kind='human' AND p.status='active' AND m.role='owner'
      FOR SHARE OF p,m`,
      [workspace],
    );
    const owner = rows[0]?.id;
    if (!owner) throw new DomainError('not_found');
    const values = [workspace, owner, channel.data];
    const saved =
      destination === null
        ? await client.query<{ version: number }>(
            `UPDATE public.notification_channels SET
            destination=NULL,binding_id=NULL,verified_at=NULL,version=version+1
          WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3
            AND destination IS NOT NULL RETURNING version`,
            values,
          )
        : await client.query<{ version: number }>(
            `INSERT INTO public.notification_channels AS c
           (workspace_id,principal_id,channel,destination,binding_id,verified_at)
           VALUES($1,$2,$3,$4,$5,clock_timestamp())
           ON CONFLICT (workspace_id,principal_id,channel) DO UPDATE
           SET destination=EXCLUDED.destination,binding_id=EXCLUDED.binding_id,
              verified_at=EXCLUDED.verified_at,version=c.version+1
           WHERE c.destination IS DISTINCT FROM EXCLUDED.destination
           RETURNING version`,
            [...values, destination, randomUUID()],
          );
    const version = saved.rows[0]?.version;
    if (version === undefined) return false;
    await auditPreference(
      client,
      workspace,
      owner,
      'notification_binding_updated',
      {
        channel: channel.data,
        verified: destination !== null,
        source: 'local_admin',
        version,
      },
    );
    return true;
  });
}
