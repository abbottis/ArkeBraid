import type {
  NotificationChannel,
  NotificationDeliveryPayload,
} from '@arkebraid/contracts';
import type { Pool } from './context.js';
import { isReminderEvent, reminderSuppressionCode } from './reminders.js';

/**
 * P5.2 outbox execution.
 *
 * The engine claims deliveries in one short PostgreSQL transaction, commits,
 * and only then makes provider calls. No database lock is retained while a
 * transport is called. Every state change after the provider call is fenced
 * by that claim's lease token, so a crashed or slow worker cannot overwrite a
 * newer owner's decision. Delivery is at-least-once by design: a crash after
 * the provider accepted a message can produce one duplicate retry.
 */
export type OutboxDatabase = { pool: Pool };

export const OUTBOX_DEFAULT_MAX_CLAIM = 100;
export const OUTBOX_DEFAULT_MAX_ATTEMPTS = 8;
export const OUTBOX_DEFAULT_BASE_BACKOFF_MS = 30_000;
export const OUTBOX_DEFAULT_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
export const OUTBOX_DEFAULT_LEASE_MS = 5 * 60 * 1000;

export type OutboxTransportErrorCode =
  | 'transport_unconfigured'
  | 'transport_rejected'
  | 'transport_timeout'
  | 'transport_failed';

export type OutboxBindingErrorCode =
  | 'binding_unverified'
  | 'binding_missing'
  | 'binding_changed'
  | 'binding_disabled'
  | 'recipient_inactive'
  // WP10 reminder scope rechecks. These suppress a queued system reminder
  // without a send when the opt-in, project state or exact source changed.
  | 'reminder_optout'
  | 'reminder_recipient_inactive'
  | 'reminder_project_inactive'
  | 'reminder_source_ineligible';

export class OutboxTransportError extends Error {
  constructor(
    readonly code: OutboxTransportErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'OutboxTransportError';
  }
}

export interface OutboxMessage {
  readonly deliveryId: string;
  readonly notificationId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly recipientPrincipalId: string;
  readonly channel: NotificationChannel;
  /** Provider destination captured with the verified binding. Never logged. */
  readonly destination: string;
  readonly locale: string;
  readonly templateVersion: number;
  /** Immutable rendering snapshot captured when the delivery was created. */
  readonly payload: NotificationDeliveryPayload | null;
  readonly event: string;
  readonly createdAt: Date;
}

export interface OutboxTransport {
  send(message: OutboxMessage): Promise<void>;
}

export type OutboxTransports = Partial<
  Record<NotificationChannel, OutboxTransport>
>;

export interface OutboxLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface OutboxEngineOptions {
  readonly database: OutboxDatabase;
  readonly transports: OutboxTransports;
  readonly logger?: OutboxLogger;
  readonly workerId?: string;
  readonly maxClaim?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly leaseMs?: number;
  readonly stopSignal?: AbortSignal;
  /**
   * Lease duration applied when a claimed delivery is about to dispatch.
   * Keep it longer than the transport's worst-case timeout so a slow
   * provider call cannot be reclaimed by another worker. Defaults to
   * `leaseMs`.
   */
  readonly dispatchLeaseMs?: number;
  /**
   * Test/diagnostic hook invoked after the claim transaction commits and
   * before any pre-call binding check or provider call. Production callers
   * omit it.
   */
  readonly onClaimed?: (claimed: ClaimedDelivery[]) => Promise<void>;
}

export interface ClaimedDelivery {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly notificationId: string;
  readonly channel: NotificationChannel;
  readonly bindingId: string;
  readonly locale: string;
  readonly templateVersion: number;
  readonly attempts: number;
  readonly recipientPrincipalId: string;
  readonly payload: NotificationDeliveryPayload | null;
  readonly event: string;
  readonly destination: string;
  readonly createdAt: Date;
}

interface ClaimedJob extends ClaimedDelivery {
  readonly leaseToken: string;
}

interface ClaimResult {
  readonly jobs: ClaimedJob[];
  readonly failed: number;
  readonly deadLetter: number;
}

export interface OutboxOutcome {
  claimed: number;
  sent: number;
  scheduled: number;
  failed: number;
  deadLetter: number;
  stale: number;
}

const defaultLogger: OutboxLogger = {
  info: () => {},
  error: () => {},
};

function positiveInteger(value: number, fallback: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Bounded exponential backoff without jitter, so retries stay deterministic. */
export function outboxBackoffDelayMs(
  attempts: number,
  baseBackoffMs = OUTBOX_DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = OUTBOX_DEFAULT_MAX_BACKOFF_MS,
): number {
  if (!Number.isSafeInteger(attempts) || attempts < 1)
    return Math.max(1, baseBackoffMs);
  const exponent = Math.min(attempts - 1, 30);
  const scaled = baseBackoffMs * 2 ** exponent;
  return Math.max(1, Math.min(maxBackoffMs, scaled));
}

function transportErrorCode(error: unknown): OutboxTransportErrorCode {
  if (error instanceof OutboxTransportError) return error.code;
  return 'transport_failed';
}

const bindingError = `CASE
  WHEN d.binding_id IS NULL THEN 'binding_unverified'
  WHEN c.workspace_id IS NULL THEN 'binding_missing'
  WHEN c.binding_id <> d.binding_id THEN 'binding_changed'
  WHEN NOT c.enabled OR c.verified_at IS NULL OR c.destination IS NULL
    THEN 'binding_disabled'
  WHEN rp.kind <> 'human' OR rp.status <> 'active' OR m.workspace_id IS NULL
    OR (
      m.role <> 'owner'
      AND (
        (
          n.event = 'task_review_requested'
          AND (COALESCE(pa.level,'') <> 'write' OR COALESCE(pa.role,'') <> 'maintainer')
        )
        OR
        (n.event <> 'task_review_requested' AND pa.principal_id IS NULL)
      )
    )
    THEN 'recipient_inactive'
  ELSE NULL
END`;

const deliveryRecipientJoins = `FROM public.notification_deliveries d
JOIN public.notifications n
  ON n.workspace_id=d.workspace_id AND n.project_id=d.project_id AND n.id=d.notification_id
JOIN public.principals rp
  ON rp.workspace_id=n.workspace_id AND rp.id=n.recipient_id
LEFT JOIN public.notification_channels c
  ON c.workspace_id=n.workspace_id AND c.principal_id=n.recipient_id AND c.channel=d.channel
LEFT JOIN public.memberships m
  ON m.workspace_id=n.workspace_id AND m.principal_id=n.recipient_id
 AND m.role IN ('owner','member')
LEFT JOIN public.project_access pa
  ON pa.workspace_id=n.workspace_id AND pa.project_id=n.project_id
 AND pa.principal_id=n.recipient_id`;

interface CandidateRow {
  id: string;
  workspace_id: string;
  project_id: string;
  notification_id: string;
  channel: NotificationChannel;
  binding_id: string | null;
  locale: string;
  template_version: number;
  payload: NotificationDeliveryPayload | null;
  attempts: number;
  recipient_id: string;
  event: string;
  destination: string | null;
  created_at: Date;
  binding_code: OutboxBindingErrorCode | null;
}

/**
 * Claims up to `maxClaim` ready deliveries. Eligibility is resolved against
 * the current enabled, verified, matching binding and active human owner. Jobs
 * that do not resolve are durably moved to dead_letter here; they are never
 * handed to a provider.
 */
async function claimOutboxDeliveries(
  database: OutboxDatabase,
  options: {
    readonly maxClaim: number;
    readonly maxAttempts: number;
    readonly channels: readonly NotificationChannel[];
    readonly leaseMs: number;
    readonly workerId: string;
  },
): Promise<ClaimResult> {
  const client = await database.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const selected = await client.query<CandidateRow>(
      `SELECT d.id,d.workspace_id,d.project_id,d.notification_id,d.channel,d.binding_id,
        d.locale,d.template_version,d.payload,d.attempts,n.recipient_id,n.event,d.created_at,
        c.destination,
        ${bindingError} AS binding_code
      ${deliveryRecipientJoins}
      WHERE d.channel = ANY($2::text[]) AND (
        (d.state = 'pending' AND COALESCE(d.next_attempt_at,d.created_at) <= clock_timestamp())
        OR (d.state = 'processing' AND d.lease_until <= clock_timestamp())
      )
      ORDER BY COALESCE(d.next_attempt_at, d.created_at), d.id
      LIMIT $1
      FOR UPDATE OF d SKIP LOCKED`,
      [options.maxClaim, options.channels],
    );

    const rows = selected.rows;
    // Reminder deliveries carry a second scope condition beyond the binding:
    // the recipient's current opt-in, the project's current state and the
    // exact captured source must still hold. This runs inside the claim
    // transaction so an ineligible reminder is never handed to a provider.
    for (const row of rows) {
      // A binding denial is more specific and must be preserved as the
      // terminal reason; only an otherwise eligible reminder gets the scope
      // recheck.
      if (row.binding_code !== null || !isReminderEvent(row.event)) continue;
      const suppressed = await reminderSuppressionCode(
        client,
        row.workspace_id,
        row.notification_id,
      );
      if (suppressed !== null) row.binding_code = suppressed;
    }
    const eligible = rows.filter(
      (row) => row.binding_code === null && row.attempts < options.maxAttempts,
    );
    const ineligible = rows.filter((row) => row.binding_code !== null);
    const exhausted = rows.filter(
      (row) => row.binding_code === null && row.attempts >= options.maxAttempts,
    );

    const leased: Array<{ id: string; lease_token: string }> = [];
    if (eligible.length > 0) {
      const tokens = eligible.map(() => crypto.randomUUID());
      const updated = await client.query<{ id: string; lease_token: string }>(
        `UPDATE public.notification_deliveries d
        SET state='processing', lease_token=v.token,
          lease_owner=$1, lease_until=clock_timestamp()+($2::double precision/1000.0)*interval '1 second',
          next_attempt_at=NULL, last_error_code=NULL
        FROM (SELECT id,token FROM unnest($3::uuid[],$4::uuid[]) AS t(id,token)) v
        WHERE d.id=v.id AND d.state IN ('pending','processing')
        RETURNING d.id,d.lease_token`,
        [
          options.workerId.slice(0, 64),
          options.leaseMs,
          eligible.map((row) => row.id),
          tokens,
        ],
      );
      leased.push(...updated.rows);
    }

    for (const row of ineligible) {
      await client.query(
        `UPDATE public.notification_deliveries
        SET state='dead_letter', lease_token=NULL, lease_owner=NULL, lease_until=NULL,
          next_attempt_at=NULL, last_error_code=$2
        WHERE id=$1 AND state IN ('pending','processing')`,
        [row.id, row.binding_code as OutboxBindingErrorCode],
      );
    }

    if (exhausted.length) {
      await client.query(
        `UPDATE public.notification_deliveries
        SET state='failed', lease_token=NULL, lease_owner=NULL, lease_until=NULL,
          next_attempt_at=NULL, last_error_code=COALESCE(last_error_code,'transport_timeout')
        WHERE id = ANY($1::uuid[])`,
        [exhausted.map((row) => row.id)],
      );
    }

    await client.query('COMMIT');

    const tokenById = new Map(leased.map((row) => [row.id, row.lease_token]));
    return {
      failed: exhausted.length,
      deadLetter: ineligible.length,
      jobs: eligible.flatMap((row) => {
        const leaseToken = tokenById.get(row.id);
        if (leaseToken === undefined) return [];
        return [
          {
            id: row.id,
            workspaceId: row.workspace_id,
            projectId: row.project_id,
            notificationId: row.notification_id,
            channel: row.channel,
            bindingId: row.binding_id as string,
            locale: row.locale,
            templateVersion: row.template_version,
            payload: row.payload ?? null,
            attempts: row.attempts,
            recipientPrincipalId: row.recipient_id,
            event: row.event,
            destination: row.destination as string,
            createdAt: row.created_at,
            leaseToken,
          },
        ];
      }),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function resolveCurrentBinding(
  database: OutboxDatabase,
  delivery: ClaimedJob,
): Promise<OutboxBindingErrorCode | 'permitted' | 'stale'> {
  const result = await database.pool.query<{
    binding_code: OutboxBindingErrorCode | null;
  }>(
    `SELECT ${bindingError} AS binding_code
      ${deliveryRecipientJoins}
      WHERE d.id=$1 AND d.state='processing' AND d.lease_token=$2
        AND d.lease_until > clock_timestamp()`,
    [delivery.id, delivery.leaseToken],
  );
  const row = result.rows[0];
  if (row === undefined) return 'stale';
  if (row.binding_code !== null) return row.binding_code;
  if (!isReminderEvent(delivery.event)) return 'permitted';
  // The pre-call fence repeats the reminder scope recheck, so a source that
  // changed after the claim still cannot produce a send.
  return (
    (await reminderSuppressionCode(
      database.pool,
      delivery.workspaceId,
      delivery.notificationId,
    )) ?? 'permitted'
  );
}

async function deadLetter(
  database: OutboxDatabase,
  delivery: ClaimedDelivery,
  leaseToken: string,
  code: OutboxBindingErrorCode,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.notification_deliveries
    SET state='dead_letter', lease_token=NULL, lease_owner=NULL, lease_until=NULL,
      next_attempt_at=NULL, last_error_code=$3
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, leaseToken, code],
  );
  return result.rowCount === 1;
}

async function complete(
  database: OutboxDatabase,
  delivery: ClaimedDelivery,
  leaseToken: string,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.notification_deliveries
    SET state='sent', sent_at=clock_timestamp(), lease_token=NULL, lease_owner=NULL,
      lease_until=NULL, last_error_code=NULL
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, leaseToken],
  );
  return result.rowCount === 1;
}

/**
 * Refresh the lease while a claimed delivery is being dispatched. The update
 * is fenced by the same `processing` state and lease token as completion, so
 * a delivery already reclaimed by another worker is never renewed. Returns
 * false when the caller no longer owns the delivery.
 */
async function renewOutboxLease(
  database: OutboxDatabase,
  delivery: ClaimedJob,
  leaseMs: number,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.notification_deliveries
    SET lease_until = clock_timestamp() + ($3::double precision / 1000) * interval '1 second'
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, delivery.leaseToken, leaseMs],
  );
  return result.rowCount === 1;
}

async function beginDispatch(
  database: OutboxDatabase,
  delivery: ClaimedJob,
  leaseMs: number,
): Promise<number | null> {
  const result = await database.pool.query<{ attempts: number }>(
    `UPDATE public.notification_deliveries
    SET attempts=attempts+1, last_attempt_at=clock_timestamp(),
      lease_until=clock_timestamp()+($3::double precision/1000)*interval '1 second'
    WHERE id=$1 AND state='processing' AND lease_token=$2
      AND lease_until > clock_timestamp()
    RETURNING attempts`,
    [delivery.id, delivery.leaseToken, leaseMs],
  );
  return result.rows[0]?.attempts ?? null;
}

async function scheduleOrExhaust(
  database: OutboxDatabase,
  delivery: ClaimedDelivery,
  leaseToken: string,
  code: OutboxTransportErrorCode,
  maxAttempts: number,
  baseBackoffMs: number,
  maxBackoffMs: number,
): Promise<'scheduled' | 'failed' | 'stale'> {
  const delay = outboxBackoffDelayMs(
    delivery.attempts,
    baseBackoffMs,
    maxBackoffMs,
  );
  const result = await database.pool.query<{ state: string }>(
    `UPDATE public.notification_deliveries d
    SET state=CASE WHEN d.attempts >= $3 THEN 'failed' ELSE 'pending' END,
      next_attempt_at=CASE WHEN d.attempts >= $3 THEN NULL
        ELSE clock_timestamp()+($4::double precision/1000.0)*interval '1 second' END,
      lease_token=NULL, lease_owner=NULL, lease_until=NULL, last_error_code=$5
    WHERE d.id=$1 AND d.state='processing' AND d.lease_token=$2
    RETURNING d.state`,
    [delivery.id, leaseToken, maxAttempts, delay, code],
  );
  if (result.rowCount === 0) return 'stale';
  return result.rows[0]?.state === 'failed' ? 'failed' : 'scheduled';
}

function tally(
  outcome: OutboxOutcome,
  result: 'scheduled' | 'failed' | 'stale',
  logger: OutboxLogger,
  delivery: ClaimedDelivery,
  code: OutboxTransportErrorCode,
): void {
  if (result === 'scheduled') outcome.scheduled += 1;
  else if (result === 'failed') outcome.failed += 1;
  else outcome.stale += 1;
  logger.info('outbox_delivery_failed', {
    delivery_id: delivery.id,
    channel: delivery.channel,
    error_code: code,
    attempts: delivery.attempts,
    disposition: result,
  });
}

export async function processOutboxOnce(
  suppliedOptions: OutboxEngineOptions,
): Promise<OutboxOutcome> {
  const database = suppliedOptions.database;
  const logger = suppliedOptions.logger ?? defaultLogger;
  const maxClaim = Math.min(
    1_000,
    positiveInteger(
      suppliedOptions.maxClaim ?? OUTBOX_DEFAULT_MAX_CLAIM,
      OUTBOX_DEFAULT_MAX_CLAIM,
    ),
  );
  const maxAttempts = Math.min(
    255,
    positiveInteger(
      suppliedOptions.maxAttempts ?? OUTBOX_DEFAULT_MAX_ATTEMPTS,
      OUTBOX_DEFAULT_MAX_ATTEMPTS,
    ),
  );
  const baseBackoffMs = Math.max(
    1,
    suppliedOptions.baseBackoffMs ?? OUTBOX_DEFAULT_BASE_BACKOFF_MS,
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    suppliedOptions.maxBackoffMs ?? OUTBOX_DEFAULT_MAX_BACKOFF_MS,
  );
  const leaseMs = Math.max(
    1,
    suppliedOptions.leaseMs ?? OUTBOX_DEFAULT_LEASE_MS,
  );
  const dispatchLeaseMs = Math.max(
    1,
    suppliedOptions.dispatchLeaseMs ?? leaseMs,
  );
  const workerId = (suppliedOptions.workerId ?? 'outbox-worker').slice(0, 64);

  const transports = { ...suppliedOptions.transports };
  const channels = (['email', 'telegram'] as const).filter(
    (channel) => transports[channel] !== undefined,
  );
  const claimed = channels.length
    ? await claimOutboxDeliveries(database, {
        maxClaim,
        maxAttempts,
        channels,
        leaseMs,
        workerId,
      })
    : { jobs: [], deadLetter: 0, failed: 0 };
  const outcome: OutboxOutcome = {
    claimed: claimed.jobs.length + claimed.deadLetter + claimed.failed,
    sent: 0,
    scheduled: 0,
    failed: claimed.failed,
    deadLetter: claimed.deadLetter,
    stale: 0,
  };
  if (claimed.jobs.length === 0) return outcome;

  await suppliedOptions.onClaimed?.(claimed.jobs);

  for (const delivery of claimed.jobs) {
    if (suppliedOptions.stopSignal?.aborted) break;
    try {
      // Refresh the lease before dispatch so a batch whose claim lease expired
      // while earlier deliveries were in flight can still dispatch its
      // remaining jobs, and so a bounded provider call stays covered by the
      // lease. A failure here means another worker owns the delivery.
      if (!(await renewOutboxLease(database, delivery, dispatchLeaseMs))) {
        outcome.stale += 1;
        continue;
      }

      // This is the pre-call fence. A destination change while the claim was
      // live invalidates the job instead of redirecting it to a new target.
      const binding = await resolveCurrentBinding(database, delivery);
      if (binding === 'stale') {
        outcome.stale += 1;
        continue;
      }
      if (binding !== 'permitted') {
        const changed = await deadLetter(
          database,
          delivery,
          delivery.leaseToken,
          binding,
        );
        if (changed) {
          outcome.deadLetter += 1;
          logger.info('outbox_delivery_dead_lettered', {
            delivery_id: delivery.id,
            channel: delivery.channel,
            reason: binding,
          });
        } else {
          outcome.stale += 1;
        }
        continue;
      }

      const transport = transports[delivery.channel];
      if (transport === undefined)
        throw new Error('Outbox transport selection failed');

      if (suppliedOptions.stopSignal?.aborted) break;
      const attempts = await beginDispatch(database, delivery, dispatchLeaseMs);
      if (attempts === null) {
        outcome.stale += 1;
        continue;
      }
      const dispatched = { ...delivery, attempts };
      let renewalPending = false;
      const leaseTimer = setInterval(
        () => {
          if (renewalPending) return;
          renewalPending = true;
          void renewOutboxLease(database, delivery, dispatchLeaseMs)
            .catch(() => {
              logger.error('outbox_lease_renewal_failed', {
                delivery_id: delivery.id,
              });
            })
            .finally(() => {
              renewalPending = false;
            });
        },
        Math.max(1, Math.floor(dispatchLeaseMs / 3)),
      );
      leaseTimer.unref?.();

      try {
        await transport.send({
          deliveryId: delivery.id,
          notificationId: delivery.notificationId,
          workspaceId: delivery.workspaceId,
          projectId: delivery.projectId,
          recipientPrincipalId: delivery.recipientPrincipalId,
          channel: delivery.channel,
          destination: delivery.destination,
          locale: delivery.locale,
          templateVersion: delivery.templateVersion,
          payload: delivery.payload,
          event: delivery.event,
          createdAt: delivery.createdAt,
        });
      } catch (error) {
        const code = transportErrorCode(error);
        const result = await scheduleOrExhaust(
          database,
          dispatched,
          delivery.leaseToken,
          code,
          maxAttempts,
          baseBackoffMs,
          maxBackoffMs,
        );
        tally(outcome, result, logger, dispatched, code);
        continue;
      } finally {
        clearInterval(leaseTimer);
      }

      // Completion is a persistence operation, not a provider call. A failure
      // here must not be recorded as a provider failure: the delivery stays
      // `processing` under this lease token and is retried later, preserving
      // at-least-once delivery on an unknown provider result.
      if (await complete(database, delivery, delivery.leaseToken)) {
        outcome.sent += 1;
        logger.info('outbox_delivery_sent', {
          delivery_id: delivery.id,
          channel: delivery.channel,
          attempts,
        });
      } else {
        outcome.stale += 1;
      }
    } catch {
      // Leave this delivery under its token for recovery without blocking the rest of the batch.
      logger.error('outbox_delivery_persistence_failed', {
        delivery_id: delivery.id,
        channel: delivery.channel,
      });
    }
  }

  return outcome;
}
