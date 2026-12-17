import { randomUUID } from 'node:crypto';
import type { WebhookEventType } from '@arkebraid/contracts';
import type { PoolClient } from 'pg';

/**
 * Queue every matching endpoint delivery inside the source mutation's
 * transaction, so endpoint visibility and delivery creation commit atomically.
 */
export async function enqueueWebhookEvent(
  client: PoolClient,
  input: {
    workspaceId: string;
    projectId: string | null;
    eventType: WebhookEventType;
    data: Record<string, unknown>;
    endpointId?: string;
  },
): Promise<string | null> {
  const eventId = randomUUID();
  const occurredAt = new Date().toISOString();
  const payload = {
    event_id: eventId,
    event_type: input.eventType,
    occurred_at: occurredAt,
    workspace_id: input.workspaceId,
    project_id: input.projectId,
    data: input.data,
  };

  const endpoints =
    input.endpointId === undefined
      ? await client.query<{ id: string }>(
          `SELECT id FROM public.webhook_endpoints
          WHERE workspace_id=$1 AND enabled
            AND ($2::uuid IS NULL OR project_id IS NULL OR project_id=$2)
            AND $3::text = ANY(event_types)
          ORDER BY id FOR SHARE`,
          [input.workspaceId, input.projectId, input.eventType],
        )
      : await client.query<{ id: string }>(
          `SELECT id FROM public.webhook_endpoints
          WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
          [input.workspaceId, input.endpointId],
        );

  let firstDeliveryId: string | null = null;
  for (const endpoint of endpoints.rows) {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.webhook_deliveries
        (workspace_id,project_id,endpoint_id,event_id,event_type,idempotency_key,payload,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,clock_timestamp())
      RETURNING id`,
      [
        input.workspaceId,
        input.projectId,
        endpoint.id,
        eventId,
        input.eventType,
        randomUUID(),
        JSON.stringify(payload),
      ],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('webhook delivery insert failed');
    if (firstDeliveryId === null) firstDeliveryId = id;
  }
  return firstDeliveryId;
}
