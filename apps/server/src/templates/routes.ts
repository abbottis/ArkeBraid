import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '@arkebraid/db';
import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  templateApplyInputSchema,
  templateImportInputSchema,
  templateListQuerySchema,
  templateProjectCaptureInputSchema,
  templateTaskCaptureInputSchema,
} from '@arkebraid/contracts';
import {
  applyProjectTemplate,
  applyTaskTemplate,
  captureProjectTemplate,
  captureTaskTemplate,
  exportTemplate,
  getTemplate,
  importTemplate,
  listTemplates,
  setTemplateArchived,
  updateTemplate,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
  requireEmptyBody,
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

/**
 * Ordinary empty-query validation: a route that declares no query parameters
 * rejects any supplied query field instead of silently ignoring it.
 */
function checkNoQuery(request: FastifyRequest): void {
  if (!request.query || Object.keys(request.query).length)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'Query fields are not supported.',
    );
}

const templateSelectorSchema = z.strictObject({
  project_id: z.uuid(),
  template_id: z.uuid(),
});

function templateSelector(params: Record<string, unknown>): {
  project_id: string;
  template_id: string;
} {
  return parsed(templateSelectorSchema, params, 'Invalid template selector.');
}

/**
 * The route owns the optimistic version exactly like every other editing
 * surface: If-Match carries it, and the body only carries the authored fields.
 */
const templatePatchBodySchema = z
  .strictObject({
    name: authoredNameSchema.optional(),
    description: authoredTextSchema(2_000).optional(),
  })
  .refine(
    (patch) => patch.name !== undefined || patch.description !== undefined,
    'At least one of name or description is required.',
  );

const templateArchiveBodySchema = z.strictObject({ archived: z.boolean() });

const TEMPLATE_WRITE_BODY_LIMIT = 262_144;
// A standalone import body is the compact v1 document plus a small wrapper.
// The document itself is independently capped at 1 MiB by the contract.
const TEMPLATE_IMPORT_BODY_LIMIT = 1_179_648;

function recordReply(reply: FastifyReply, version: number): void {
  reply.header('ETag', `"${version}"`);
}

/**
 * WP12 slice 3: scoped reusable-template REST surface.
 *
 * The collection, detail, standalone export and list are the ordinary project
 * read surface and are reachable by a real project read principal, including a
 * named agent token. Capture, import, metadata edits, archive/restore and
 * application are the ordinary project write surface, and the domain kernel
 * additionally requires a live human session. A project template can therefore
 * only be applied by the workspace owner; a task template only by an ordinary
 * human writer in its owning project.
 */
export const templatesRoutes: FastifyPluginAsync<{
  pool: Database['pool'];
}> = async (app, { pool }) => {
  app.get(
    '/projects/:project_id/templates',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      const projectId = selected(request.authorizedProject).id;
      const query = parsed(
        templateListQuerySchema,
        request.query,
        'Invalid template listing query.',
      );
      return listTemplates(pool, authenticatedActor(request), projectId, {
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.archived !== undefined ? { archived: query.archived } : {}),
      });
    },
  );

  app.get(
    '/projects/:project_id/templates/:template_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = templateSelector(request.params as Record<string, unknown>);
      const template = await getTemplate(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.template_id,
      );
      recordReply(reply, template.version);
      return reply.send(template);
    },
  );

  app.get(
    '/projects/:project_id/templates/:template_id/export',
    { config: { accessPolicy: 'project:read' } },
    async (request) => {
      checkNoQuery(request);
      const ref = templateSelector(request.params as Record<string, unknown>);
      return exportTemplate(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.template_id,
      );
    },
  );

  app.post(
    '/projects/:project_id/templates/capture-task',
    {
      bodyLimit: TEMPLATE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        templateTaskCaptureInputSchema,
        request.body,
        'Invalid task template capture request.',
      );
      const result = await captureTaskTemplate(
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
          `/api/v1/projects/${projectId}/templates/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/templates/capture-project',
    {
      bodyLimit: TEMPLATE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        templateProjectCaptureInputSchema,
        request.body,
        'Invalid project template capture request.',
      );
      const result = await captureProjectTemplate(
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
          `/api/v1/projects/${projectId}/templates/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.post(
    '/projects/:project_id/templates/import',
    {
      bodyLimit: TEMPLATE_IMPORT_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const projectId = selected(request.authorizedProject).id;
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        templateImportInputSchema,
        request.body,
        'Invalid standalone template import request.',
      );
      const result = await importTemplate(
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
          `/api/v1/projects/${projectId}/templates/${result.value.id}`,
        )
        .header('ETag', `"${result.value.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.patch(
    '/projects/:project_id/templates/:template_id',
    {
      bodyLimit: TEMPLATE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = templateSelector(request.params as Record<string, unknown>);
      const expected_version = expectedVersion(request.headers['if-match']);
      const patch = parsed(
        templatePatchBodySchema,
        request.body,
        'Invalid template metadata edit.',
      );
      const result = await updateTemplate(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.template_id,
        { expected_version, ...patch },
      );
      recordReply(reply, result.version);
      return reply.send(result);
    },
  );

  app.post(
    '/projects/:project_id/templates/:template_id/archive',
    {
      bodyLimit: TEMPLATE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = templateSelector(request.params as Record<string, unknown>);
      const expected_version = expectedVersion(request.headers['if-match']);
      const input = parsed(
        templateArchiveBodySchema,
        request.body,
        'Invalid template archive change.',
      );
      const result = await setTemplateArchived(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.template_id,
        { expected_version, archived: input.archived },
      );
      recordReply(reply, result.version);
      return reply.send(result);
    },
  );

  app.post(
    '/projects/:project_id/templates/:template_id/apply',
    {
      bodyLimit: TEMPLATE_WRITE_BODY_LIMIT,
      config: { accessPolicy: 'project:write' },
    },
    async (request, reply) => {
      checkNoQuery(request);
      const ref = templateSelector(request.params as Record<string, unknown>);
      const expected_version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      requireEmptyBody(request.body);
      const stored = await getTemplate(
        pool,
        authenticatedActor(request),
        ref.project_id,
        ref.template_id,
      );
      const input = parsed(
        templateApplyInputSchema,
        { expected_version },
        'Invalid template application.',
      );
      // The stored kind is immutable, so the route dispatches to the one
      // scoped command without letting a caller substitute another kind.
      const result =
        stored.kind === 'project'
          ? await applyProjectTemplate(
              pool,
              authenticatedActor(request),
              ref.project_id,
              ref.template_id,
              key,
              input,
            )
          : await applyTaskTemplate(
              pool,
              authenticatedActor(request),
              ref.project_id,
              ref.template_id,
              key,
              input,
            );
      reply
        .header('Location', `/api/v1/projects/${result.value.project_id}`)
        .header('Idempotency-Replayed', String(result.replayed));
      return reply.code(201).send(result.value);
    },
  );
};
