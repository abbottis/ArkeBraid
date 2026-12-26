import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  writeReviewDecisionNotification,
  writeReviewRequestNotifications,
  type Actor,
} from './index.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const maintainerId = '00000000-0000-4000-8000-000000000003';
const submitterId = '00000000-0000-4000-8000-000000000004';
const projectId = '00000000-0000-4000-8000-000000000005';
const taskId = '00000000-0000-4000-8000-000000000006';
const sessionHash = 'a'.repeat(64);

const actor: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

interface RecordedQuery {
  sql: string;
  params: readonly unknown[];
}

/**
 * Provider-double client for the review notification writers. It records every
 * statement and answers only the fixed writer queries, so a test can assert
 * the exact recipient scope, the one-delivery-set-per-notification shape and
 * the immutable payload snapshot without a database.
 */
class FakeNotificationClient {
  readonly queries: RecordedQuery[] = [];

  constructor(
    private readonly reviewers: readonly string[],
    private readonly eligibleLocale = true,
  ) {}

  async query(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    const normalized = sql.replace(/\s+/gu, ' ').trim();
    this.queries.push({ sql: normalized, params });
    if (normalized.startsWith('SELECT p.id FROM public.principals'))
      return {
        rows: this.reviewers.map((id) => ({ id })),
        rowCount: this.reviewers.length,
      };
    if (normalized.includes("COALESCE(f.locale,'en') AS locale"))
      return {
        rows: this.eligibleLocale ? [{ locale: 'en' }] : [],
        rowCount: this.eligibleLocale ? 1 : 0,
      };
    if (normalized.includes('AS "projectName"'))
      return {
        rows: [
          {
            projectName: 'Release',
            actorName: 'Owner',
            taskNumber: 7,
            taskTitle: 'Ship it',
          },
        ],
        rowCount: 1,
      };
    if (normalized.startsWith('INSERT INTO public.notifications'))
      return {
        rows: [{ id: randomUUID() }],
        rowCount: 1,
      };
    return { rows: [], rowCount: 0 };
  }

  release(): void {}

  notifications(): RecordedQuery[] {
    return this.queries.filter((query) =>
      query.sql.startsWith('INSERT INTO public.notifications'),
    );
  }

  deliveries(): RecordedQuery[] {
    return this.queries.filter((query) =>
      query.sql.startsWith('WITH eligible AS'),
    );
  }

  payloads(): Array<Record<string, unknown>> {
    return this.deliveries().map(
      (query) => JSON.parse(String(query.params[5])) as Record<string, unknown>,
    );
  }
}

function client(
  reviewers: readonly string[],
  eligibleLocale = true,
): { client: FakeNotificationClient; pool: PoolClient } {
  const fake = new FakeNotificationClient(reviewers, eligibleLocale);
  return { client: fake, pool: fake as unknown as PoolClient };
}

describe('review notification writers', () => {
  it('notifies only the current owner/maintainer audience, once per recipient', async () => {
    const { client: fake, pool } = client([ownerId, maintainerId]);
    await writeReviewRequestNotifications(
      pool,
      actor,
      {
        id: taskId,
        project_id: projectId,
      },
      { task_version: 5 },
    );

    const recipientSql = fake.queries.find((query) =>
      query.sql.startsWith('SELECT p.id FROM public.principals'),
    )?.sql;
    expect(recipientSql).toContain("pa.level='write'");
    expect(recipientSql).toContain("pa.role='maintainer'");
    expect(recipientSql).toContain('p.id <> $3');

    // The actor (the submitter) is skipped, so exactly one reviewer is told.
    const inserted = fake.notifications();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.params[4]).toBe(maintainerId);
    expect(inserted[0]?.params[6]).toBe('task_review_requested');
    expect(Number(inserted[0]?.params[8])).toBe(5);
    // One delivery set per notification, never a duplicate obligation.
    expect(fake.deliveries()).toHaveLength(1);
  });

  it('never copies authored review content into the delivery payload', async () => {
    const { client: fake, pool } = client([maintainerId]);
    await writeReviewRequestNotifications(
      pool,
      actor,
      { id: taskId, project_id: projectId },
      { task_version: 5 },
    );

    const payload = fake.payloads()[0];
    expect(payload).toBeDefined();
    expect(Object.keys(payload ?? {}).sort()).toEqual([
      'actorName',
      'projectName',
      'questionId',
      'taskId',
      'taskNumber',
      'taskTitle',
    ]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('result');
    expect(serialized).not.toContain('criterion');
    expect(serialized).not.toContain('reason');
  });

  it('writes no notification when the recipient lost eligibility', async () => {
    const { client: fake, pool } = client([maintainerId], false);
    await writeReviewRequestNotifications(
      pool,
      actor,
      { id: taskId, project_id: projectId },
      { task_version: 5 },
    );
    expect(fake.notifications()).toHaveLength(0);
    expect(fake.deliveries()).toHaveLength(0);
  });

  it('notifies the human submitter of the outcome on the decision version', async () => {
    const { client: fake, pool } = client([]);
    await writeReviewDecisionNotification(
      pool,
      actor,
      { id: taskId, project_id: projectId },
      { expected_task_version: 6 },
      submitterId,
    );

    const inserted = fake.notifications();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.params[4]).toBe(submitterId);
    expect(inserted[0]?.params[6]).toBe('task_review_decided');
    expect(Number(inserted[0]?.params[8])).toBe(6);
    expect(fake.deliveries()).toHaveLength(1);
  });
});
