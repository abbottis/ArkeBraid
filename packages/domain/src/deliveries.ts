import {
  notificationDeliveryItemSchema,
  type NotificationDeliveryItem,
  type NotificationDeliveryListResponse,
  type NotificationDeliveryRetryResponse,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import {
  asActor,
  DomainError,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { audit } from './core.js';
import { isReminderEvent, reminderSuppressionCode } from './reminders.js';

/**
 * Human-session delivery visibility and explicit manual retry (P5.2/P5.5).
 *
 * Every active human session sees and retries only its own obligations. A
 * retry only revives jobs in a terminal delivery state and only when the
 * recipient still holds the exact verified binding captured when the delivery
 * was created: an owner may retry any obligation, a member only within a
 * project they still have access to. The stored locale/template version are
 * preserved unchanged.
 */
export interface DeliveryListQuery {
  readonly limit: number;
  readonly state?: string;
}

const DELIVERY_STATES = [
  'pending',
  'processing',
  'sent',
  'failed',
  'dead_letter',
] as const;

const deliveryViewSelect = `d.id,d.notification_id,d.channel,d.state,d.locale,
  d.template_version,d.attempts,
  to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(d.last_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_attempt_at,
  to_char(d.next_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next_attempt_at,
  to_char(d.sent_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sent_at,
  d.last_error_code`;

function parseDelivery(row: unknown): NotificationDeliveryItem {
  return notificationDeliveryItemSchema.parse(row);
}

async function asHumanSession<T>(
  pool: Pool,
  actor: Actor,
  run: (client: PoolClient, current: Actor) => Promise<T>,
): Promise<T> {
  return asActor(pool, actor, undefined, async (client, current) => {
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    return run(client, current);
  });
}

export async function listNotificationDeliveries(
  pool: Pool,
  actor: Actor,
  query: DeliveryListQuery,
): Promise<NotificationDeliveryListResponse> {
  return asHumanSession(pool, actor, async (client) => {
    const limit = Math.max(1, Math.min(100, query.limit));
    const state =
      query.state === undefined || query.state === 'all'
        ? null
        : (DELIVERY_STATES.find((value) => value === query.state) ?? null);
    const values: unknown[] = [actor.workspaceId, actor.principalId];
    let stateClause = '';
    if (state !== null) {
      values.push(state);
      stateClause = 'AND d.state=$3';
    }
    const result = await client.query(
      `SELECT ${deliveryViewSelect}
       FROM public.notification_deliveries d
       JOIN public.notifications n
         ON n.workspace_id=d.workspace_id AND n.project_id=d.project_id
        AND n.id=d.notification_id
       WHERE d.workspace_id=$1 AND n.recipient_id=$2 ${stateClause}
       ORDER BY d.created_at DESC,d.id DESC
       LIMIT $${values.length + 1}`,
      [...values, limit],
    );
    return {
      deliveries: result.rows.map(parseDelivery),
      returned: result.rowCount ?? 0,
    };
  });
}

export async function retryNotificationDelivery(
  pool: Pool,
  actor: Actor,
  suppliedDeliveryId: string,
): Promise<NotificationDeliveryRetryResponse> {
  const deliveryId = uuid(suppliedDeliveryId);
  return asHumanSession(pool, actor, async (client, current) => {
    const selected = await client.query<
      Record<string, unknown> & {
        binding_id: string | null;
        recipient_id: string;
      }
    >(
      `SELECT ${deliveryViewSelect},d.binding_id,n.recipient_id
       FROM public.notification_deliveries d
       JOIN public.notifications n
         ON n.workspace_id=d.workspace_id AND n.project_id=d.project_id
        AND n.id=d.notification_id
       WHERE d.workspace_id=$1 AND n.recipient_id=$2 AND d.id=$3
         AND d.state IN ('failed','dead_letter')
       FOR UPDATE OF d`,
      [current.workspaceId, current.principalId, deliveryId],
    );
    const delivery = selected.rows[0];
    if (delivery === undefined) throw new DomainError('not_found');

    // Re-check the exact binding rather than silently switching targets.
    const binding = await client.query<{
      binding_id: string;
      event: string;
    }>(
      `SELECT c.binding_id,n.event
       FROM public.notification_channels c
       JOIN public.notifications n
         ON n.workspace_id=c.workspace_id
        AND n.recipient_id=c.principal_id AND n.id=$5
       JOIN public.principals rp
         ON rp.workspace_id=c.workspace_id AND rp.id=c.principal_id
        AND rp.kind='human' AND rp.status='active'
       JOIN public.memberships m
         ON m.workspace_id=c.workspace_id AND m.principal_id=c.principal_id
        AND m.role IN ('owner','member')
       WHERE c.workspace_id=$1 AND c.principal_id=$2 AND c.channel=$3
         AND (m.role='owner'
           OR EXISTS (SELECT 1 FROM public.project_access pa
               WHERE pa.workspace_id=n.workspace_id
                 AND pa.project_id=n.project_id
                 AND pa.principal_id=rp.id))
         AND c.enabled AND c.verified_at IS NOT NULL AND c.destination IS NOT NULL
         AND c.binding_id=$4
       FOR SHARE OF c,m`,
      [
        current.workspaceId,
        delivery.recipient_id as string,
        delivery.channel,
        delivery.binding_id,
        delivery.notification_id as string,
      ],
    );
    if (binding.rows[0]?.binding_id === undefined)
      throw new DomainError('notification_binding_unavailable');
    // A manual retry of a reminder repeats the same live scope recheck the
    // outbox applies, so an opted-out or stale reminder cannot be revived.
    if (isReminderEvent(binding.rows[0].event)) {
      const suppressed = await reminderSuppressionCode(
        client,
        current.workspaceId,
        String(delivery.notification_id),
      );
      if (suppressed !== null)
        throw new DomainError('notification_binding_unavailable');
    }

    const updated = await client.query(
      `UPDATE public.notification_deliveries AS d
       SET state='pending', attempts=0, next_attempt_at=NULL,
         last_error_code=NULL, lease_token=NULL, lease_owner=NULL, lease_until=NULL
       WHERE id=$1 AND state IN ('failed','dead_letter')
       RETURNING ${deliveryViewSelect}`,
      [deliveryId],
    );
    const saved = updated.rows[0];
    if (saved === undefined) throw new DomainError('not_found');
    await audit(client, current, 'notification_delivery_retried', deliveryId, {
      channel: String(delivery.channel),
      notification_id: String(delivery.notification_id),
    });
    return { delivery: parseDelivery(saved) };
  });
}
