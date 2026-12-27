import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  notificationChannelSchema,
  notificationInboxQuerySchema,
  notificationItemSchema,
  notificationListResponseSchema,
  notificationProjectionItemSchema,
  notificationReadResponseSchema,
  notificationReminderListResponseSchema,
  notificationReminderReadResponseSchema,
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
  authorizedProject,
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
/**
 * Live ACL for the reminder projection. The row's recipient must still be an
 * active human member, the project must be active, and the category's audience
 * must still hold its current authority: due/question rows need project read
 * access, while review/stale rows need owner or a current write maintainer.
 * This is evaluated before the cursor/limit and before an already-read replay.
 */
const reminderReadAcl = `(
  p.status='active'
  AND EXISTS (SELECT 1 FROM public.memberships rm
    JOIN public.principals rp ON rp.workspace_id=rm.workspace_id
      AND rp.id=rm.principal_id
    WHERE rm.workspace_id=n.workspace_id AND rm.principal_id=n.recipient_id
      AND rp.kind='human' AND rp.status='active')
  AND (
    (
      n.event IN ('task_due_reminder','question_unanswered_reminder')
      AND (
        EXISTS (SELECT 1 FROM public.memberships ro
          WHERE ro.workspace_id=n.workspace_id
            AND ro.principal_id=n.recipient_id AND ro.role='owner')
        OR EXISTS (SELECT 1 FROM public.project_access rpa
          WHERE rpa.workspace_id=n.workspace_id
            AND rpa.project_id=n.project_id
            AND rpa.principal_id=n.recipient_id)
      )
    )
    OR (
      n.event IN ('task_review_pending_reminder','task_progress_stale_reminder')
      AND (
        EXISTS (SELECT 1 FROM public.memberships ro
          WHERE ro.workspace_id=n.workspace_id
            AND ro.principal_id=n.recipient_id AND ro.role='owner')
        OR EXISTS (SELECT 1 FROM public.project_access rpa
          WHERE rpa.workspace_id=n.workspace_id
            AND rpa.project_id=n.project_id
            AND rpa.principal_id=n.recipient_id AND rpa.level='write'
            AND rpa.role='maintainer')
      )
    )
  )
)`;
const reminderEvents = [
  'task_due_reminder',
  'question_unanswered_reminder',
  'task_review_pending_reminder',
  'task_progress_stale_reminder',
] as const;

/**
 * The preliminary selector is never trusted as decisive state. It only finds
 * the notification's exact project so the real read can take the canonical
 * project lock and re-check current authority before any replay or mutation.
 */
async function reminderScope(
  pool: Pool,
  actor: Actor,
  id: string,
): Promise<string | undefined> {
  try {
    const result = await transaction(pool, async (client) =>
      client.query<{ project_id: string; event: string }>(
        `SELECT project_id,event FROM public.notifications
        WHERE workspace_id=$1 AND recipient_id=$2 AND id=$3`,
        [actor.workspaceId, actor.principalId, id],
      ),
    );
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return reminderEvents.includes(row.event as (typeof reminderEvents)[number])
      ? row.project_id
      : undefined;
  } catch {
    throw new DomainError('service_unavailable');
  }
}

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
    // The fingerprint names the exact explicit projection, so an old cursor
    // for the legacy or review inbox can never continue a mixed page.
    const projection = input.review
      ? input.reminders
        ? 'review-reminder-inbox'
        : 'review-inbox'
      : input.reminders
        ? 'reminder-inbox'
        : 'inbox';
    const bound = fingerprint(
      current,
      current.workspaceId,
      projection,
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
      AND (
        n.event IN ('question_created','question_reopened',
          'question_reassigned','question_answered','task_assigned')
        OR ($7::boolean AND ${reviewReadAcl})
        OR ($8::boolean AND ${reminderReadAcl})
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
        // The reminder projection is independent of the review selector; both
        // may be requested, and an omitted selector never enables either.
        input.reminders,
      ],
    );
    const notifications = result.rows
      .slice(0, input.limit)
      .map((row) =>
        (input.reminders
          ? notificationProjectionItemSchema
          : notificationItemSchema
        ).parse(row),
      );
    const last = notifications.at(-1);
    const responseSchema = input.reminders
      ? notificationReminderListResponseSchema
      : notificationListResponseSchema;
    return responseSchema.parse({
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
  reminders = false,
) {
  const id = uuid(suppliedId);
  if (reminders) {
    const projectId = await reminderScope(pool, actor, id);
    if (projectId !== undefined)
      return markReminderRead(pool, actor, id, projectId);
  }
  return asHuman(pool, actor, async (client, current) => {
    const select = `SELECT ${inboxColumns}, ${reviewReadAcl} AS review_visible,
      ${reminderReadAcl} AS reminder_visible
      FROM public.notifications n
      JOIN public.projects p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3`;
    const values = [current.workspaceId, current.principalId, id];
    const result = await client.query(`${select} FOR UPDATE OF n`, values);
    const row = result.rows[0] as
      | (Record<string, unknown> & {
          event: string;
          review_visible: boolean;
          reminder_visible: boolean;
        })
      | undefined;
    if (!row) throw new DomainError('not_found');
    const reviewEvent =
      row.event === 'task_review_requested' ||
      row.event === 'task_review_decided';
    const reminderEvent = reminderEvents.includes(
      row.event as (typeof reminderEvents)[number],
    );
    // A review row is reachable only through the explicit opt-in, and only
    // while the recipient still holds the authority its audience requires.
    // Without the selector it is indistinguishable from a missing record, so
    // a strict legacy parser never sees a review event here.
    if (reviewEvent && (!review || row.review_visible !== true))
      throw new DomainError('not_found');
    // The reminder selector is necessary but not sufficient: the live ACL is
    // checked before an already-read replay or any mutation.
    if (reminderEvent && (!reminders || row.reminder_visible !== true))
      throw new DomainError('not_found');
    const {
      review_visible: _reviewVisible,
      reminder_visible: _reminderVisible,
      ...item
    } = row;
    void _reviewVisible;
    void _reminderVisible;
    const itemSchema = reminders
      ? notificationProjectionItemSchema
      : notificationItemSchema;
    const responseSchema = reminders
      ? notificationReminderReadResponseSchema
      : notificationReadResponseSchema;
    const notification = itemSchema.parse(item);
    if (notification.read_at !== null)
      return responseSchema.parse({ notification });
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
          OR ($5::boolean AND ${reminderReadAcl})
        )
      RETURNING ${inboxColumns}`,
      [...values, review, reminders],
    );
    return responseSchema.parse({
      notification: itemSchema.parse(saved.rows[0]),
    });
  });
}

/**
 * Reminder reads use the same scoped pattern as task commands: find the exact
 * project without authority, then lock that project, re-check the session and
 * current project access, and only then replay or mutate the exact row.
 */
async function markReminderRead(
  pool: Pool,
  actor: Actor,
  id: string,
  projectId: string,
) {
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    await authorizedProject(client, current, owner, projectId, 'read');
    const select = `SELECT ${inboxColumns}, ${reminderReadAcl} AS reminder_visible
      FROM public.notifications n
      JOIN public.projects p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3
        AND n.project_id=$4
        AND n.event IN ('task_due_reminder','question_unanswered_reminder',
          'task_review_pending_reminder','task_progress_stale_reminder')`;
    const values = [current.workspaceId, current.principalId, id, projectId];
    const result = await client.query(`${select} FOR UPDATE OF n`, values);
    const row = result.rows[0] as
      (Record<string, unknown> & { reminder_visible: boolean }) | undefined;
    if (row === undefined || row.reminder_visible !== true)
      throw new DomainError('not_found');
    const { reminder_visible: _reminderVisible, ...item } = row;
    void _reminderVisible;
    const notification = notificationProjectionItemSchema.parse(item);
    // A live ACL miss is not an already-read replay: visibility was checked
    // before this return, so only an exact authorized row reaches it.
    if (notification.read_at !== null)
      return notificationReminderReadResponseSchema.parse({ notification });
    await currentProof(client, current);
    const saved = await client.query(
      `UPDATE public.notifications n SET read_at=clock_timestamp()
      FROM public.projects p
      WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.id=$3
        AND n.project_id=$4
        AND p.workspace_id=n.workspace_id AND p.id=n.project_id
        AND ${reminderReadAcl}
      RETURNING ${inboxColumns}`,
      values,
    );
    if (saved.rows[0] === undefined) throw new DomainError('not_found');
    return notificationReminderReadResponseSchema.parse({
      notification: notificationProjectionItemSchema.parse(saved.rows[0]),
    });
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
