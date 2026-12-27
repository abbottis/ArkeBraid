import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import { z } from 'zod';
import {
  milestoneCreateInputSchema,
  milestoneDescriptionSchema,
  milestoneListQuerySchema,
  milestoneMembershipInputSchema,
  milestoneNameSchema,
  milestoneTargetDateSchema,
} from '@arkebraid/contracts';
import {
  createMilestone,
  getMilestone,
  getTaskMilestone,
  listMilestones,
  setMilestoneArchived,
  setTaskMilestone,
  updateMilestone,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthHttpError(400, 'validation_failed', message);
  return result.data;
}

function selected<T extends { id: string }>(record: T | null): T {
  if (!record)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return record;
}

function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

function recordReply(reply: FastifyReply, version: number): void {
  reply.header('ETag', `"${version}"`);
}

const milestoneSelectorSchema = z.strictObject({
  project_id: z.uuid(),
  milestone_id: z.uuid(),
});

// The route owns the expected version through If-Match, so the authored patch
// body carries no version field.
const milestonePatchBodySchema = z
  .strictObject({
    name: milestoneNameSchema.optional(),
    description: milestoneDescriptionSchema.optional(),
    target_date: milestoneTargetDateSchema.nullable().optional(),
  })
  .refine(
    (patch) =>
      patch.name !== undefined ||
      patch.description !== undefined ||
      patch.target_date !== undefined,
    'At least one of name, description or target_date is required.',
  );

const milestoneArchiveBodySchema = z.strictObject({ archived: z.boolean() });

const MILESTONE_WRITE_BODY_LIMIT = 65_536;

export const milestoneRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/milestones',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const projectId = selected(request.authorizedProject).id;
      const query = parsed(
        milestoneListQuerySchema,
        request.query,
        'Invalid milestone listing query.',
      );
      return listMilestones(
        pool,
        authenticatedActor(request),
        projectId,
        query,
      );
    },
  );

  app.post(
    '/projects/:project_id/milestones',
    {
      bodyLimit: MILESTONE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        milestoneCreateInputSchema,
        request.body,
        'Invalid milestone creation request.',
      );
      const result = await createMilestone(
        pool,
        authenticatedActor(request),
        projectId,
        key,
        input,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/projects/${projectId}/milestones/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/projects/:project_id/milestones/:milestone_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = milestoneSelectorSchema.parse(request.params);
      const milestone = await getMilestone(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.milestone_id,
      );
      recordReply(reply, milestone.version);
      return reply.send(milestone);
    },
  );

  app.patch(
    '/projects/:project_id/milestones/:milestone_id',
    {
      bodyLimit: MILESTONE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = milestoneSelectorSchema.parse(request.params);
      const version = expectedVersion(request.headers['if-match']);
      const patch = parsed(
        milestonePatchBodySchema,
        request.body,
        'Invalid milestone update request.',
      );
      const milestone = await updateMilestone(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.milestone_id,
        { expected_version: version, ...patch },
      );
      recordReply(reply, milestone.version);
      return reply.send(milestone);
    },
  );

  app.post(
    '/projects/:project_id/milestones/:milestone_id/archive',
    {
      bodyLimit: MILESTONE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = milestoneSelectorSchema.parse(request.params);
      const version = expectedVersion(request.headers['if-match']);
      const body = parsed(
        milestoneArchiveBodySchema,
        request.body,
        'Invalid milestone archive request.',
      );
      const milestone = await setMilestoneArchived(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.milestone_id,
        { expected_version: version, archived: body.archived },
      );
      recordReply(reply, milestone.version);
      return reply.send(milestone);
    },
  );

  app.get(
    '/tasks/:task_id/milestone',
    { config: { accessPolicy: 'task:read' } },
    async (request, reply) => {
      checkNoQuery(request);
      const taskId = selected(request.authorizedTask).id;
      const membership = await getTaskMilestone(
        pool,
        authenticatedActor(request),
        taskId,
      );
      recordReply(reply, membership.task_version);
      return reply.send(membership);
    },
  );

  app.put(
    '/tasks/:task_id/milestone',
    {
      bodyLimit: MILESTONE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'task:write' },
    },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        milestoneMembershipInputSchema,
        request.body,
        'Invalid task milestone membership request.',
      );
      const result = await setTaskMilestone(
        pool,
        authenticatedActor(request),
        selected(request.authorizedTask).id,
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.task_version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
};
