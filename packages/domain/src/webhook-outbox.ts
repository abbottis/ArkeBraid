import { decryptWebhookSecret, signWebhookPayload } from './webhook-crypto.js';
import {
  OUTBOX_DEFAULT_BASE_BACKOFF_MS,
  OUTBOX_DEFAULT_LEASE_MS,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_DEFAULT_MAX_BACKOFF_MS,
  OUTBOX_DEFAULT_MAX_CLAIM,
  outboxBackoffDelayMs,
  type OutboxDatabase,
  type OutboxLogger,
  type OutboxOutcome,
} from './outbox.js';

/**
 * Webhook outbox execution.
 *
 * Claims are short-lived and committed before any network call. Every
 * post-call state change is fenced by the claim's lease token, so a crashed or
 * slow worker cannot overwrite a newer owner's decision. Delivery is
 * at-least-once: a crash after the receiver accepted a request can produce one
 * duplicate retry.
 */
export type WebhookTransportErrorCode =
  | 'ssrf_blocked'
  | 'transport_timeout'
  | 'transport_rejected'
  | 'transport_failed';

export class WebhookTransportError extends Error {
  constructor(
    readonly code: WebhookTransportErrorCode,
    readonly httpStatus: number | null,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'WebhookTransportError';
  }
}

export interface WebhookTransport {
  send(input: {
    deliveryId: string;
    eventId: string;
    eventType: string;
    idempotencyKey: string;
    url: string;
    rawBody: string;
    signatureHeader: string;
  }): Promise<{ httpStatus: number }>;
}

export interface WebhookOutboxOptions {
  readonly database: OutboxDatabase;
  readonly secretKey: Buffer;
  readonly transport: WebhookTransport;
  readonly logger?: OutboxLogger;
  readonly workerId?: string;
  readonly maxClaim?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly leaseMs?: number;
  readonly dispatchLeaseMs?: number;
  readonly stopSignal?: AbortSignal;
}

interface ClaimedWebhookJob {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly endpointId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly attempts: number;
  readonly createdAt: Date;
  readonly url: string;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: Date | null;
  readonly leaseToken: string;
}

interface CandidateRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: Date;
  url: string;
  secret_ciphertext: string;
  previous_secret_ciphertext: string | null;
  previous_secret_expires_at: Date | null;
  enabled: boolean;
}

interface ClaimResult {
  readonly jobs: ClaimedWebhookJob[];
  readonly deadLetter: number;
}

const defaultLogger: OutboxLogger = {
  info: () => {},
  error: () => {},
};

function positiveInteger(value: number, fallback: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function transportErrorCode(error: unknown): WebhookTransportErrorCode {
  if (error instanceof WebhookTransportError) return error.code;
  return 'transport_failed';
}

function httpStatusOf(error: unknown): number | null {
  return error instanceof WebhookTransportError ? error.httpStatus : null;
}

/** Strip control characters and cap the diagnostic at the column width. */
function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, 500);
  return cleaned.length > 0 ? cleaned : 'webhook transport failed';
}

async function claimWebhookDeliveries(
  database: OutboxDatabase,
  options: {
    readonly maxClaim: number;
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
      `SELECT d.id,d.workspace_id,d.project_id,d.endpoint_id,d.event_id,d.event_type,
        d.idempotency_key,d.payload,d.attempts,d.created_at,
        e.url,e.secret_ciphertext,e.previous_secret_ciphertext,
        e.previous_secret_expires_at,e.enabled
      FROM public.webhook_deliveries d
      JOIN public.webhook_endpoints e
        ON e.workspace_id=d.workspace_id AND e.id=d.endpoint_id
      WHERE (
        (d.state='pending' AND COALESCE(d.next_attempt_at,d.created_at) <= clock_timestamp())
        OR (d.state='processing' AND d.lease_until <= clock_timestamp())
      )
      ORDER BY COALESCE(d.next_attempt_at,d.created_at), d.id
      LIMIT $1
      FOR UPDATE OF d SKIP LOCKED`,
      [options.maxClaim],
    );

    const rows = selected.rows;
    const eligible = rows.filter((row) => row.enabled);
    const disabled = rows.filter((row) => !row.enabled);

    const leased: Array<{ id: string; lease_token: string }> = [];
    if (eligible.length > 0) {
      const tokens = eligible.map(() => crypto.randomUUID());
      const updated = await client.query<{ id: string; lease_token: string }>(
        `UPDATE public.webhook_deliveries d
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

    for (const row of disabled) {
      await client.query(
        `UPDATE public.webhook_deliveries
        SET state='dead_letter', lease_token=NULL, lease_owner=NULL, lease_until=NULL,
          next_attempt_at=NULL, last_error_code='endpoint_disabled'
        WHERE id=$1 AND state IN ('pending','processing')`,
        [row.id],
      );
    }

    await client.query('COMMIT');

    const tokenById = new Map(leased.map((row) => [row.id, row.lease_token]));
    return {
      deadLetter: disabled.length,
      jobs: eligible.flatMap((row) => {
        const leaseToken = tokenById.get(row.id);
        if (leaseToken === undefined) return [];
        return [
          {
            id: row.id,
            workspaceId: row.workspace_id,
            projectId: row.project_id,
            endpointId: row.endpoint_id,
            eventId: row.event_id,
            eventType: row.event_type,
            idempotencyKey: row.idempotency_key,
            payload: row.payload,
            attempts: row.attempts,
            createdAt: row.created_at,
            url: row.url,
            secretCiphertext: row.secret_ciphertext,
            previousSecretCiphertext: row.previous_secret_ciphertext,
            previousSecretExpiresAt: row.previous_secret_expires_at,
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

async function renewWebhookLease(
  database: OutboxDatabase,
  delivery: ClaimedWebhookJob,
  leaseMs: number,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.webhook_deliveries
    SET lease_until = clock_timestamp() + ($3::double precision / 1000) * interval '1 second'
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, delivery.leaseToken, leaseMs],
  );
  return result.rowCount === 1;
}

async function beginDispatch(
  database: OutboxDatabase,
  delivery: ClaimedWebhookJob,
  leaseMs: number,
): Promise<number | null> {
  const result = await database.pool.query<{ attempts: number }>(
    `UPDATE public.webhook_deliveries
    SET attempts=attempts+1, last_attempt_at=clock_timestamp(),
      lease_until=clock_timestamp()+($3::double precision/1000)*interval '1 second'
    WHERE id=$1 AND state='processing' AND lease_token=$2
      AND lease_until > clock_timestamp()
    RETURNING attempts`,
    [delivery.id, delivery.leaseToken, leaseMs],
  );
  return result.rows[0]?.attempts ?? null;
}

async function complete(
  database: OutboxDatabase,
  delivery: ClaimedWebhookJob,
  leaseToken: string,
  httpStatus: number,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.webhook_deliveries
    SET state='sent', sent_at=clock_timestamp(), lease_token=NULL, lease_owner=NULL,
      lease_until=NULL, next_attempt_at=NULL, last_http_status=$3,
      last_error_code=NULL, last_error_message=NULL
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, leaseToken, httpStatus],
  );
  return result.rowCount === 1;
}

async function deadLetter(
  database: OutboxDatabase,
  delivery: ClaimedWebhookJob,
  leaseToken: string,
  code: WebhookTransportErrorCode,
  httpStatus: number | null,
  message: string,
): Promise<boolean> {
  const result = await database.pool.query(
    `UPDATE public.webhook_deliveries
    SET state='dead_letter', lease_token=NULL, lease_owner=NULL, lease_until=NULL,
      next_attempt_at=NULL, sent_at=NULL, last_http_status=$3,
      last_error_code=$4, last_error_message=$5
    WHERE id=$1 AND state='processing' AND lease_token=$2`,
    [delivery.id, leaseToken, httpStatus, code, message],
  );
  return result.rowCount === 1;
}

async function scheduleOrExhaust(
  database: OutboxDatabase,
  delivery: ClaimedWebhookJob,
  leaseToken: string,
  code: WebhookTransportErrorCode,
  httpStatus: number | null,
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
    `UPDATE public.webhook_deliveries d
    SET state=CASE WHEN d.attempts >= $3 THEN 'failed' ELSE 'pending' END,
      next_attempt_at=CASE WHEN d.attempts >= $3 THEN NULL
        ELSE clock_timestamp()+($4::double precision/1000.0)*interval '1 second' END,
      lease_token=NULL, lease_owner=NULL, lease_until=NULL,
      last_http_status=$6, last_error_code=$5
    WHERE d.id=$1 AND d.state='processing' AND d.lease_token=$2
    RETURNING d.state`,
    [delivery.id, leaseToken, maxAttempts, delay, code, httpStatus],
  );
  if (result.rowCount === 0) return 'stale';
  return result.rows[0]?.state === 'failed' ? 'failed' : 'scheduled';
}

function tally(
  outcome: OutboxOutcome,
  result: 'scheduled' | 'failed' | 'stale',
  logger: OutboxLogger,
  delivery: ClaimedWebhookJob,
  code: WebhookTransportErrorCode,
): void {
  if (result === 'scheduled') outcome.scheduled += 1;
  else if (result === 'failed') outcome.failed += 1;
  else outcome.stale += 1;
  logger.info('webhook_outbox_delivery_failed', {
    delivery_id: delivery.id,
    event_type: delivery.eventType,
    error_code: code,
    attempts: delivery.attempts,
    disposition: result,
  });
}

function decryptSecrets(
  delivery: ClaimedWebhookJob,
  secretKey: Buffer,
): { primary: string; previous: string | null } {
  const primary = decryptWebhookSecret(delivery.secretCiphertext, secretKey);
  const previous =
    delivery.previousSecretCiphertext !== null &&
    delivery.previousSecretExpiresAt !== null &&
    delivery.previousSecretExpiresAt.getTime() > Date.now()
      ? decryptWebhookSecret(delivery.previousSecretCiphertext, secretKey)
      : null;
  return { primary, previous };
}

export async function processWebhookOutboxOnce(
  suppliedOptions: WebhookOutboxOptions,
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
  const workerId = (suppliedOptions.workerId ?? 'webhook-outbox-worker').slice(
    0,
    64,
  );

  const claimed = await claimWebhookDeliveries(database, {
    maxClaim,
    leaseMs,
    workerId,
  });
  const outcome: OutboxOutcome = {
    claimed: claimed.jobs.length + claimed.deadLetter,
    sent: 0,
    scheduled: 0,
    failed: 0,
    deadLetter: claimed.deadLetter,
    stale: 0,
  };
  if (claimed.jobs.length === 0) return outcome;

  for (const delivery of claimed.jobs) {
    if (suppliedOptions.stopSignal?.aborted) break;
    try {
      if (!(await renewWebhookLease(database, delivery, dispatchLeaseMs))) {
        outcome.stale += 1;
        continue;
      }

      const attempts = await beginDispatch(database, delivery, dispatchLeaseMs);
      if (attempts === null) {
        outcome.stale += 1;
        continue;
      }
      const dispatched = { ...delivery, attempts };

      let primary: string;
      let previous: string | null;
      try {
        const secrets = decryptSecrets(delivery, suppliedOptions.secretKey);
        primary = secrets.primary;
        previous = secrets.previous;
      } catch {
        const code: WebhookTransportErrorCode = 'transport_failed';
        const result = await scheduleOrExhaust(
          database,
          dispatched,
          delivery.leaseToken,
          code,
          null,
          maxAttempts,
          baseBackoffMs,
          maxBackoffMs,
        );
        tally(outcome, result, logger, dispatched, code);
        continue;
      }

      const rawBody = JSON.stringify(delivery.payload);
      const signatureHeader = signWebhookPayload(
        rawBody,
        Math.floor(Date.now() / 1000),
        primary,
        previous,
      );

      let renewalPending = false;
      const leaseTimer = setInterval(
        () => {
          if (renewalPending) return;
          renewalPending = true;
          void renewWebhookLease(database, delivery, dispatchLeaseMs)
            .catch(() => {
              logger.error('webhook_outbox_lease_renewal_failed', {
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
        if (suppliedOptions.stopSignal?.aborted) break;
        const response = await suppliedOptions.transport.send({
          deliveryId: delivery.id,
          eventId: delivery.eventId,
          eventType: delivery.eventType,
          idempotencyKey: delivery.idempotencyKey,
          url: delivery.url,
          rawBody,
          signatureHeader,
        });
        if (
          await complete(
            database,
            delivery,
            delivery.leaseToken,
            response.httpStatus,
          )
        ) {
          outcome.sent += 1;
          logger.info('webhook_outbox_delivery_sent', {
            delivery_id: delivery.id,
            event_type: delivery.eventType,
            attempts,
          });
        } else {
          outcome.stale += 1;
        }
      } catch (error) {
        const code = transportErrorCode(error);
        if (code === 'ssrf_blocked') {
          const changed = await deadLetter(
            database,
            delivery,
            delivery.leaseToken,
            code,
            httpStatusOf(error),
            errorMessage(error),
          );
          if (changed) {
            outcome.deadLetter += 1;
            logger.info('webhook_outbox_delivery_dead_lettered', {
              delivery_id: delivery.id,
              event_type: delivery.eventType,
              reason: code,
            });
          } else {
            outcome.stale += 1;
          }
          continue;
        }
        const result = await scheduleOrExhaust(
          database,
          dispatched,
          delivery.leaseToken,
          code,
          httpStatusOf(error),
          maxAttempts,
          baseBackoffMs,
          maxBackoffMs,
        );
        tally(outcome, result, logger, dispatched, code);
      } finally {
        clearInterval(leaseTimer);
      }
    } catch {
      // Leave this delivery under its token for recovery without blocking the rest of the batch.
      logger.error('webhook_outbox_delivery_persistence_failed', {
        delivery_id: delivery.id,
      });
    }
  }

  return outcome;
}
