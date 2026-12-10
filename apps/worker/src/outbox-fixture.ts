import { createDatabase } from '@arkebraid/db';
import type { Question, Task } from '@arkebraid/contracts';
import {
  processOutboxOnce,
  retryNotificationDelivery,
  writeQuestionNotification,
  writeTaskAssignmentNotification,
  type Actor,
  type OutboxLogger,
  type OutboxTransport,
} from '@arkebraid/domain';
import type { SendMailOptions } from 'nodemailer/lib/mailer';
import type { Pool } from 'pg';
import { writeSync } from 'node:fs';
import { createEmailTransport } from './email-transport.js';

/**
 * Deterministic fixture entry point for the P5.2 integration suite. It never
 * contacts a live provider: every transport is an in-process double whose
 * only observable side effect is a JSON line without destination or body.
 *
 * Modes:
 *   once          run one claim/process pass and exit
 *   idle          poll with an empty registry until ARKEBRAID_FIXTURE_MS elapses
 *   crash-claim   throw after the claim transaction commits, before any send
 *   crash-send    record acceptance then exit before completing the delivery
 *   email-delivery produce events, then render/send them through an injected
 *                 nodemailer SMTP double and print each captured message
 */
const logger: OutboxLogger = {
  info: (message, fields) =>
    console.error(JSON.stringify({ level: 'info', message, ...fields })),
  error: (message, fields) =>
    console.error(JSON.stringify({ level: 'error', message, ...fields })),
};

interface SmtpCapture {
  delivery_id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

function destinationAddress(value: NonNullable<SendMailOptions['to']>): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value))
    return value
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (Array.isArray(entry)) return destinationAddress(entry);
        return entry.address ?? '';
      })
      .join(', ');
  return value.address ?? '';
}

function parseChannels(value: string | undefined): Array<'email' | 'telegram'> {
  const parsed = value
    ? value
        .split(',')
        .map((channel) => channel.trim())
        .filter((channel) => channel.length > 0)
    : [];
  return parsed.filter(
    (channel): channel is 'email' | 'telegram' =>
      channel === 'email' || channel === 'telegram',
  );
}

/** Channels whose in-process provider double always rejects during this pass. */
function failingChannels(): Set<'email' | 'telegram'> {
  const value = process.env.ARKEBRAID_FIXTURE_FAIL_CHANNELS ?? '';
  return new Set(parseChannels(value));
}

async function main(): Promise<void> {
  const mode = process.argv[2] ?? 'once';
  const channels = parseChannels(
    process.env.ARKEBRAID_FIXTURE_TRANSPORTS ?? process.argv[3],
  );
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl === undefined)
    throw new Error('DATABASE_URL is required for the outbox fixture');
  const database = createDatabase(databaseUrl);
  const pool: Pool = database.pool;
  const leaseMs = Math.max(
    1,
    Number(process.env.ARKEBRAID_FIXTURE_LEASE_MS ?? '300000'),
  );
  const slowSendMs = Math.max(
    0,
    Number(process.env.ARKEBRAID_FIXTURE_SLOW_SEND_MS ?? '0'),
  );
  const dispatchLeaseValue = Number(
    process.env.ARKEBRAID_FIXTURE_DISPATCH_LEASE_MS,
  );
  const dispatchLeaseMs =
    Number.isFinite(dispatchLeaseValue) && dispatchLeaseValue > 0
      ? dispatchLeaseValue
      : undefined;

  const failing = failingChannels();
  const transports: Partial<Record<'email' | 'telegram', OutboxTransport>> = {};
  for (const channel of channels) {
    transports[channel] = {
      async send(message) {
        if (failing.has(channel)) {
          throw new Error(`fixture ${channel} provider unavailable`);
        }
        if (slowSendMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, slowSendMs));
        }
        console.log(
          JSON.stringify({
            kind: 'accepted',
            delivery_id: message.deliveryId,
            channel: message.channel,
          }),
        );
        if (mode === 'crash-send') {
          // Kernel-level synchronous write before killing the process, so
          // captured container stdout cannot lose the acceptance record.
          writeSync(
            1,
            `${JSON.stringify({
              kind: 'accepted',
              delivery_id: message.deliveryId,
              channel: message.channel,
            })}\n`,
          );
          process.exit(0);
        }
      },
    };
  }

  // The email-delivery rehearsal injects a real nodemailer transporter whose
  // only network action is an in-process sendMail double. It never contacts a
  // provider and accepts no genuine credential.
  if (mode === 'email-delivery') {
    const captures: SmtpCapture[] = [];
    const fakeTransporter = {
      async sendMail(options: SendMailOptions) {
        const to = destinationAddress(options.to ?? '');
        captures.push({
          delivery_id: '',
          to,
          subject: typeof options.subject === 'string' ? options.subject : '',
          text: typeof options.text === 'string' ? options.text : '',
          html: typeof options.html === 'string' ? options.html : '',
        });
        return {
          accepted: [to],
          rejected: [],
          envelope: { from: 'no-reply@example.test', to: [to] },
          messageId: `<fixture-${to}@example.test>`,
        };
      },
      async close() {},
    };
    const emailTransport = createEmailTransport({
      config: {
        host: 'smtp.fixture.invalid',
        port: 587,
        secure: false,
        requireTls: true,
        rejectUnauthorized: true,
        user: 'fixture@example.test',
        password: 'fixture-password',
        fromName: 'ArkeBraid Fixture',
        fromAddress: 'no-reply@example.test',
        appOrigin: process.env.APP_ORIGIN ?? 'http://127.0.0.1:3000',
        nodeEnv: 'test',
        connectionTimeoutMs: 1000,
        greetingTimeoutMs: 1000,
        socketTimeoutMs: 2000,
        debug: false,
        logger: false,
      },
      createTransporter: () => fakeTransporter,
    });
    transports.email = {
      async send(message) {
        await emailTransport.transport.send(message);
        const capture = captures[captures.length - 1];
        if (capture !== undefined) capture.delivery_id = message.deliveryId;
        console.log(
          JSON.stringify({
            kind: 'smtp-sent',
            delivery_id: capture?.delivery_id ?? '',
            channel: 'email',
            to: capture?.to ?? '',
            subject: capture?.subject ?? '',
            text: capture?.text ?? '',
            html: capture?.html ?? '',
          }),
        );
      },
    };
  }

  try {
    if (mode === 'email-delivery') {
      // Keep earlier rehearsals out of this pass: the assertions below observe
      // only events produced here, plus one deliberately legacy null payload.
      await pool.query(
        `UPDATE public.notification_deliveries
         SET next_attempt_at=clock_timestamp()+interval '1 day'
         WHERE state='pending'`,
      );
      // A stale processing row is also reclaimable; park it so this rehearsal
      // proves only its own produced deliveries.
      await pool.query(
        `UPDATE public.notification_deliveries
         SET lease_until=clock_timestamp()+interval '1 day'
         WHERE state='processing'`,
      );

      const workspaceId = '11111111-1111-4111-8111-111111111111';
      const projectId = '55555555-5555-4555-8555-555555555555';
      const taskId = '66666666-9999-4999-8999-000000000099';
      const recipientId = '22222222-2222-4222-8222-222222222222';
      const actor: Actor = {
        principalId: '33333333-3333-4333-8333-333333333333',
        workspaceId,
        proof: {
          kind: 'session',
          credentialVersion: 1,
          sessionHash:
            '9999999900000000000000000000000000000000000000000000000000000001',
          generation: 'fixture-generation',
        },
      };

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const started = await client.query<{ now: Date }>(
          'SELECT clock_timestamp() AS now',
        );
        const startedAt = started.rows[0]?.now;
        if (startedAt === undefined)
          throw new Error('fixture could not read transaction start time');

        // A row written before P5.3 captured payload snapshots: event title and
        // inbox fallback must still render without dereferencing null fields.
        await client.query(
          `INSERT INTO public.notification_deliveries(
             id,workspace_id,project_id,notification_id,channel,state,locale,
             template_version,binding_id,created_at)
           VALUES($1,$2,$3,'77777777-1111-4111-8111-000000000002','email',
                  'pending','de',1,'aaaaaaaa-0000-4000-8000-000000000001',
                  clock_timestamp())`,
          ['eeeeeeee-0000-4000-8000-000000000001', workspaceId, projectId],
        );

        // A dedicated task avoids the per-source notification uniqueness
        // constraint while keeping the rehearsal deterministic.
        const taskRows = await client.query<{
          id: string;
          workspace_id: string;
          project_id: string;
          number: number;
          title: string;
          version: number;
        }>(
          `INSERT INTO public.tasks(
             workspace_id,project_id,id,number,title,lifecycle,assignee_id,position,version,created_by_id)
           VALUES($1,$2,$3,99,'Snapshot assignment','open',$4,99,1,$5)
           RETURNING id,workspace_id,project_id,number,title,version`,
          [workspaceId, projectId, taskId, recipientId, actor.principalId],
        );
        const taskRow = taskRows.rows[0];
        if (!taskRow) throw new Error('fixture task insert returned no row');
        await writeTaskAssignmentNotification(client, actor, {
          ...taskRow,
          assignee: { kind: 'human', id: recipientId },
        } as unknown as Task);

        const questionRows = await client.query<{
          id: string;
          workspace_id: string;
          project_id: string;
          task_id: string | null;
          version: number;
        }>(
          `INSERT INTO public.questions(
             id,workspace_id,project_id,task_id,requester_id,addressee_id,text)
           VALUES($1,$2,$3,$4,$5,$6,'Snapshot email question')
           RETURNING id,workspace_id,project_id,task_id,version`,
          [
            '99999999-9999-4999-8999-999999999999',
            workspaceId,
            projectId,
            taskId,
            actor.principalId,
            recipientId,
          ],
        );
        const questionRow = questionRows.rows[0];
        if (!questionRow)
          throw new Error('fixture question insert returned no row');
        // writeQuestionNotification consumes only the snapshot identity fields;
        // the rehearsal supplies a minimal deterministic row.
        await writeQuestionNotification(
          client,
          actor,
          questionRow as unknown as Question,
          'question_created',
          recipientId,
        );

        const produced = await client.query<{
          id: string;
          channel: string;
          event: string;
        }>(
          `SELECT d.id,d.channel,n.event
           FROM public.notification_deliveries d
           JOIN public.notifications n
             ON n.workspace_id=d.workspace_id AND n.id=d.notification_id
           WHERE n.created_at >= $1
           ORDER BY n.created_at,d.id`,
          [startedAt],
        );
        await client.query('COMMIT');
        console.log(
          JSON.stringify({
            kind: 'email-production',
            deliveries: produced.rows,
          }),
        );
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      const outcome = await processOutboxOnce({
        database: { pool },
        transports,
        logger,
        leaseMs,
      });
      console.log(JSON.stringify({ kind: 'outbox-outcome', ...outcome }));
      return;
    }

    if (mode === 'retry') {
      const deliveryId = process.env.ARKEBRAID_FIXTURE_DELIVERY_ID;
      if (deliveryId === undefined)
        throw new Error('ARKEBRAID_FIXTURE_DELIVERY_ID is required for retry');
      const actor: Actor = {
        principalId: '22222222-2222-4222-8222-222222222222',
        workspaceId: '11111111-1111-4111-8111-111111111111',
        proof: {
          kind: 'session',
          credentialVersion: 1,
          sessionHash:
            '9999999900000000000000000000000000000000000000000000000000000001',
          generation: 'fixture-generation',
        },
      };
      const delivery = await retryNotificationDelivery(pool, actor, deliveryId);
      console.log(JSON.stringify({ kind: 'delivery-retry', ...delivery }));
      return;
    }

    if (mode === 'idle') {
      const started = Date.now();
      const limitMs = Number(process.env.ARKEBRAID_FIXTURE_MS ?? '2000');
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          void processOutboxOnce({
            database: { pool },
            transports,
            logger,
            leaseMs,
          }).catch(() => {});
          if (Date.now() - started >= limitMs) {
            clearInterval(timer);
            resolve();
          }
        }, 400);
      });
      console.log(JSON.stringify({ kind: 'idle-complete' }));
      return;
    }

    const maxAttemptsValue = Number(process.env.ARKEBRAID_FIXTURE_MAX_ATTEMPTS);
    const baseBackoffValue = Number(
      process.env.ARKEBRAID_FIXTURE_BASE_BACKOFF_MS,
    );
    const outcome = await processOutboxOnce({
      database: { pool },
      transports,
      logger,
      leaseMs,
      ...(dispatchLeaseMs !== undefined ? { dispatchLeaseMs } : {}),
      ...(Number.isInteger(maxAttemptsValue) && maxAttemptsValue > 0
        ? { maxAttempts: maxAttemptsValue }
        : {}),
      ...(Number.isFinite(baseBackoffValue) && baseBackoffValue >= 0
        ? { baseBackoffMs: baseBackoffValue }
        : {}),
      ...(mode === 'crash-claim' || mode === 'rebind-claim'
        ? {
            onClaimed:
              mode === 'crash-claim'
                ? () => Promise.reject(new Error('fixture crash after claim'))
                : async () => {
                    await pool.query(
                      `UPDATE public.notification_channels
                       SET binding_id=gen_random_uuid(),verified_at=clock_timestamp(),version=version+1
                       WHERE workspace_id=$1 AND principal_id=$2 AND channel='email'`,
                      [
                        '11111111-1111-4111-8111-111111111111',
                        '22222222-2222-4222-8222-222222222222',
                      ],
                    );
                  },
          }
        : {}),
    });
    console.log(JSON.stringify({ kind: 'outbox-outcome', ...outcome }));
  } finally {
    await database.close().catch(() => {});
  }
}

main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      kind: 'error',
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
});
