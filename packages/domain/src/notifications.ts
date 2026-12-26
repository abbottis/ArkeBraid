import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  notificationChannelSchema,
  notificationInboxQuerySchema,
  notificationItemSchema,
  notificationListResponseSchema,
  notificationPreferencePatchSchema,
  notificationPreferenceResponseSchema,
  notificationPreferencesResponseSchema,
  notificationVerificationConfirmSchema,
  notificationVerificationStartResponseSchema,
  notificationVerificationStartSchema,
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

/**
 * Live project ACL for the two review events, applied before any projection.
 *
 * A `task_review_requested` row belongs to the reviewer audience, so a
 * demoted maintainer or a removed member loses it immediately. The
 * `task_review_decided` row is the ordinary authorized read of the submitter,
 * which only needs live project access.
 */
const reviewReadAcl = `(
  (
    n.event = 'task_review_requested'
    AND (
      EXISTS (SELECT 1 FROM public.memberships rm
        WHERE rm.workspace_id=n.workspace_id AND rm.principal_id=n.recipient_id
          AND rm.role='owner')
      OR EXISTS (SELECT 1 FROM public.project_access rpa
        WHERE rpa.workspace_id=n.workspace_id AND rpa.project_id=n.project_id
          AND rpa.principal_id=n.recipient_id AND rpa.level='write'
          AND rpa.role='maintainer')
    )
  )
  OR
  (
    n.event = 'task_review_decided'
    AND (
      EXISTS (SELECT 1 FROM public.memberships rm
        WHERE rm.workspace_id=n.workspace_id AND rm.principal_id=n.recipient_id
          AND rm.role='owner')
      OR EXISTS (SELECT 1 FROM public.project_access rpa
        WHERE rpa.workspace_id=n.workspace_id AND rpa.project_id=n.project_id
          AND rpa.principal_id=n.recipient_id)
    )
  )
)`;

/**
 * A destination is acceptable when it fits the channel's stored shape: an
 * email within 254 UTF-8 bytes matching the local@domain form, or a Telegram
 * chat id of 1-16 significant digits.
 */
function validNotificationDestination(
  channel: NotificationChannel,
  destination: string,
): boolean {
  return channel === 'email'
    ? Buffer.byteLength(destination, 'utf8') <= 254 &&
        /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
          destination,
        )
    : /^[1-9][0-9]{0,15}$/.test(destination);
}

function asHuman<T>(
  pool: Pool,
  actor: Actor,
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  return asActor(pool, actor, undefined, (client, current) => {
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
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
    // The review projection gets a stable distinct selector; an omitted
    // selector keeps the exact legacy cursor fingerprint, so an old
    // continuation never mixes with the review projection.
    const bound = input.review
      ? fingerprint(current, current.workspaceId, 'review-inbox', input.state)
      : fingerprint(current, current.workspaceId, 'inbox', input.state);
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
      AND (
        n.event IN ('question_created','question_reopened',
          'question_reassigned','question_answered','task_assigned')
        OR ($7::boolean AND ${reviewReadAcl})
      )
      ORDER BY n.created_at DESC,n.id DESC LIMIT $6`,
      [
        current.workspaceId,
        current.principalId,
        input.state === 'unread',
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
        // Legacy default: the two review events stay out of the unchanged
        // inbox unless the caller explicitly opts in to the review projection.
        input.review,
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
  review = false,
) {
  const id = uuid(suppliedId);
  return asHuman(pool, actor, async (client, current) => {
    const select = `SELECT ${inboxColumns}, ${reviewReadAcl} AS review_visible
      FROM public.notifications n
      JOIN public.projects p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3`;
    const values = [current.workspaceId, current.principalId, id];
    const result = await client.query(`${select} FOR UPDATE OF n`, values);
    const row = result.rows[0] as
      | (Record<string, unknown> & { event: string; review_visible: boolean })
      | undefined;
    if (!row) throw new DomainError('not_found');
    const reviewEvent =
      row.event === 'task_review_requested' ||
      row.event === 'task_review_decided';
    // A review row is reachable only through the explicit opt-in, and only
    // while the recipient still holds the authority its audience requires.
    // Without the selector it is indistinguishable from a missing record, so
    // a strict legacy parser never sees a review event here.
    if (reviewEvent && (!review || row.review_visible !== true))
      throw new DomainError('not_found');
    const { review_visible: _reviewVisible, ...item } = row;
    void _reviewVisible;
    const notification = notificationItemSchema.parse(item);
    if (notification.read_at !== null) return { notification };
    await currentProof(client, current);
    const saved = await client.query(
      `UPDATE public.notifications n SET read_at=clock_timestamp()
      FROM public.projects p
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3
        AND p.workspace_id=n.workspace_id AND p.id=n.project_id
        AND (
          n.event IN ('question_created','question_reopened',
            'question_reassigned','question_answered','task_assigned')
          OR ($4::boolean AND ${reviewReadAcl})
        )
      RETURNING ${inboxColumns}`,
      [...values, review],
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
  suppliedPrincipalId?: string,
): Promise<boolean> {
  const workspace = uuid(suppliedWorkspace);
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  if (
    !channel.success ||
    (destination !== null &&
      !validNotificationDestination(channel.data, destination))
  )
    throw new DomainError('validation_failed');
  // An explicit principal targets that human member; otherwise the single
  // workspace owner is attested, preserving the original admin behaviour.
  const targetId =
    suppliedPrincipalId === undefined ? null : uuid(suppliedPrincipalId);
  return transaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT p.id FROM public.principals p JOIN public.memberships m
      ON m.workspace_id=p.workspace_id AND m.principal_id=p.id
      WHERE p.workspace_id=$1 AND p.kind='human' AND p.status='active'
        AND m.role IN ('owner','member')
        AND ($2::uuid IS NULL OR p.id=$2)
      FOR SHARE OF p,m`,
      [workspace, targetId],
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

/**
 * Self-service unbinding of one channel. Any active human session may clear
 * its own verified destination; the channel is left disabled and unverified.
 */
export async function unbindNotificationChannel(
  pool: Pool,
  actor: Actor,
  suppliedChannel: unknown,
) {
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  if (!channel.success) throw new DomainError('validation_failed');
  return asHuman(pool, actor, async (client, current) => {
    const cleared = await client.query<{ version: number }>(
      `UPDATE public.notification_channels SET
        destination=NULL,binding_id=NULL,verified_at=NULL,enabled=false,
        version=version+1
      WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3
      RETURNING version`,
      [current.workspaceId, current.principalId, channel.data],
    );
    const row = cleared.rows[0];
    let preference: NotificationPreference;
    if (row === undefined) {
      const inserted = await client.query<NotificationPreference>(
        `INSERT INTO public.notification_channels(workspace_id,principal_id,channel,enabled)
        VALUES($1,$2,$3,false)
        ON CONFLICT (workspace_id,principal_id,channel) DO NOTHING
        RETURNING ${preferenceColumns}`,
        [current.workspaceId, current.principalId, channel.data],
      );
      preference = inserted.rows[0] ?? defaultPreference;
    } else {
      preference = { enabled: false, verified: false, version: row.version };
    }
    await auditPreference(
      client,
      current.workspaceId,
      current.principalId,
      'notification_binding_updated',
      {
        channel: channel.data,
        verified: false,
        source: 'self_service',
        version: preference.version,
      },
    );
    return notificationPreferenceResponseSchema.parse({
      channel: channel.data,
      preference,
    });
  });
}

/**
 * Start self-service verification of a channel destination. A fresh 6-digit
 * code is stored hashed with a 15 minute expiry, and any previous open
 * challenge for the same channel is consumed first. The delivery callback runs
 * inside the transaction, so a failed hand-off rolls the challenge back.
 */
export async function startNotificationVerification(
  pool: Pool,
  actor: Actor,
  suppliedChannel: unknown,
  suppliedInput: unknown,
  deliverCode: (input: {
    channel: NotificationChannel;
    destination: string;
    code: string;
  }) => Promise<void>,
) {
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  const input = notificationVerificationStartSchema.safeParse(suppliedInput);
  if (
    !channel.success ||
    !input.success ||
    !validNotificationDestination(channel.data, input.data.destination)
  )
    throw new DomainError('validation_failed');

  const destination = input.data.destination;
  return asHuman(pool, actor, async (client, current) => {
    const code = randomInt(100_000, 1_000_000).toString();
    const codeHash = createHash('sha256').update(code).digest('hex');
    await client.query(
      `UPDATE public.notification_channel_challenges SET consumed_at=clock_timestamp()
      WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3
        AND consumed_at IS NULL`,
      [current.workspaceId, current.principalId, channel.data],
    );
    const started = await client.query<{ expires_at: string }>(
      `INSERT INTO public.notification_channel_challenges
        (workspace_id,principal_id,channel,destination,code_hash,expires_at)
      VALUES($1,$2,$3,$4,$5,clock_timestamp() + interval '15 minutes')
      RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at`,
      [
        current.workspaceId,
        current.principalId,
        channel.data,
        destination,
        codeHash,
      ],
    );
    const expiresAt = started.rows[0]?.expires_at;
    if (expiresAt === undefined) throw new DomainError('service_unavailable');
    await deliverCode({ channel: channel.data, destination, code });
    return notificationVerificationStartResponseSchema.parse({
      channel: channel.data,
      expires_at: expiresAt,
    });
  });
}

/**
 * Confirm a self-service verification code. A wrong code increments the
 * bounded attempt counter and is committed (locking the challenge at five
 * attempts) before the caller is told the code was rejected.
 */
export async function confirmNotificationVerification(
  pool: Pool,
  actor: Actor,
  suppliedChannel: unknown,
  suppliedInput: unknown,
) {
  const channel = notificationChannelSchema.safeParse(suppliedChannel);
  const input = notificationVerificationConfirmSchema.safeParse(suppliedInput);
  if (!channel.success || !input.success)
    throw new DomainError('validation_failed');

  const confirmed = await asHuman(pool, actor, async (client, current) => {
    const locked = await client.query<{
      id: string;
      destination: string;
      code_hash: string;
      attempts: number;
      expired: boolean;
    }>(
      `SELECT id,destination,code_hash,attempts,
          (expires_at <= clock_timestamp()) AS expired
      FROM public.notification_channel_challenges
      WHERE workspace_id=$1 AND principal_id=$2 AND channel=$3
        AND consumed_at IS NULL
      FOR UPDATE`,
      [current.workspaceId, current.principalId, channel.data],
    );
    const challenge = locked.rows[0];
    if (challenge === undefined || challenge.expired || challenge.attempts >= 5)
      throw new DomainError('validation_failed');

    const codeHash = createHash('sha256').update(input.data.code).digest('hex');
    if (challenge.code_hash !== codeHash) {
      const attempts = challenge.attempts + 1;
      await client.query(
        `UPDATE public.notification_channel_challenges
        SET attempts=$2,
          consumed_at = CASE WHEN $2 >= 5 THEN clock_timestamp() ELSE consumed_at END
        WHERE id=$1`,
        [challenge.id, attempts],
      );
      return { ok: false as const };
    }

    await client.query(
      `UPDATE public.notification_channel_challenges SET consumed_at=clock_timestamp()
      WHERE id=$1`,
      [challenge.id],
    );
    const saved = await client.query<NotificationPreference>(
      `INSERT INTO public.notification_channels AS c
        (workspace_id,principal_id,channel,destination,binding_id,verified_at)
      VALUES($1,$2,$3,$4,$5,clock_timestamp())
      ON CONFLICT (workspace_id,principal_id,channel) DO UPDATE
        SET destination=EXCLUDED.destination,binding_id=EXCLUDED.binding_id,
           verified_at=EXCLUDED.verified_at,version=c.version+1
      RETURNING ${preferenceColumns}`,
      [
        current.workspaceId,
        current.principalId,
        channel.data,
        challenge.destination,
        randomUUID(),
      ],
    );
    const preference = saved.rows[0];
    if (preference === undefined) throw new DomainError('service_unavailable');
    await auditPreference(
      client,
      current.workspaceId,
      current.principalId,
      'notification_binding_updated',
      {
        channel: channel.data,
        verified: true,
        source: 'self_service',
        version: preference.version,
      },
    );
    return { ok: true as const, preference };
  });

  if (!confirmed.ok) throw new DomainError('validation_failed');
  return notificationPreferenceResponseSchema.parse({
    channel: channel.data,
    preference: confirmed.preference,
  });
}
