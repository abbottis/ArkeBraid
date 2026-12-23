import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  decisionCreateSchema,
  decisionEditSchema,
  decisionHistoryQuerySchema,
  decisionIdSchema,
  decisionListQuerySchema,
  decisionReasonSchema,
  decisionRevisionListQuerySchema,
  decisionSupersedeSchema,
  decisionActivityQuerySchema,
  searchDecisionQuerySchema,
} from '@arkebraid/contracts';
import {
  acceptDecision,
  createDecision,
  getDecision,
  listDecisionActivity,
  listDecisionHistory,
  listDecisionRevisions,
  listDecisions,
  rejectDecision,
  searchProjectDecisions,
  supersedeDecision,
  updateDecision,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

type Pool = Database['pool'];
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthHttpError(400, 'validation_failed', message);
  return result.data;
}

function selectedProject(request: {
  authorizedProject: { id: string } | null;
}): string {
  if (!request.authorizedProject)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return request.authorizedProject.id;
}

/** Writes return the decision envelope; the version lives on the decision. */
function decisionReply(reply: FastifyReply) {
  return (envelope: { decision: { version: number } }, replayed: boolean) =>
    reply
      .header('ETag', `"${envelope.decision.version}"`)
      .header('Idempotency-Replayed', String(replayed))
      .send(envelope);
}

export const decisionRoutes: FastifyPluginAsync<{ pool: Pool }> = async (
  app,
  { pool },
) => {
  app.get(
    '/projects/:project_id/decisions',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listDecisions(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          decisionListQuerySchema,
          request.query,
          'Invalid decision query.',
        ),
      ),
  );

  app.post(
    '/projects/:project_id/decisions',
    { bodyLimit: 65_536, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        decisionCreateSchema,
        request.body,
        'Invalid decision request.',
      );
      const result = await createDecision(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        input,
        key,
      );
      return reply
        .code(201)
        .header(
          'Location',
          `/api/v1/projects/${result.value.decision.project_id}/decisions/${result.value.decision.id}`,
        )
        .header('ETag', `"${result.value.decision.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );

  app.get(
    '/projects/:project_id/decisions/:decision_id',
    { config: { accessPolicy: 'project:read' } },
    async (request, reply) => {
      const decisionId = parsed(
        decisionIdSchema,
        (request.params as Record<string, unknown>).decision_id,
        'Invalid decision selector.',
      );
      const value = await getDecision(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        decisionId,
      );
      return reply.header('ETag', `"${value.version}"`).send(value);
    },
  );

  app.patch(
    '/projects/:project_id/decisions/:decision_id',
    { bodyLimit: 65_536, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      const decisionId = parsed(
        decisionIdSchema,
        (request.params as Record<string, unknown>).decision_id,
        'Invalid decision selector.',
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        decisionEditSchema,
        request.body,
        'Invalid decision edit.',
      );
      const result = await updateDecision(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        decisionId,
        version,
        input,
        key,
      );
      return decisionReply(reply)(result.value, result.replayed);
    },
  );

  app.get(
    '/projects/:project_id/decisions/:decision_id/history',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listDecisionHistory(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          decisionIdSchema,
          (request.params as Record<string, unknown>).decision_id,
          'Invalid decision selector.',
        ),
        parsed(
          decisionHistoryQuerySchema,
          request.query,
          'Invalid decision history query.',
        ),
      ),
  );

  app.get(
    '/projects/:project_id/decisions/:decision_id/revisions',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listDecisionRevisions(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          decisionIdSchema,
          (request.params as Record<string, unknown>).decision_id,
          'Invalid decision selector.',
        ),
        parsed(
          decisionRevisionListQuerySchema,
          request.query,
          'Invalid decision revision query.',
        ),
      ),
  );

  for (const [action, command] of [
    ['accept', acceptDecision],
    ['reject', rejectDecision],
  ] as const) {
    app.post(
      `/projects/:project_id/decisions/:decision_id/${action}`,
      { bodyLimit: 16_384, config: { accessPolicy: 'project:maintain' } },
      async (request, reply) => {
        const decisionId = parsed(
          decisionIdSchema,
          (request.params as Record<string, unknown>).decision_id,
          'Invalid decision selector.',
        );
        const version = expectedVersion(request.headers['if-match']);
        const key = idempotencyKey(request.headers['idempotency-key']);
        const input = parsed(
          decisionReasonSchema,
          request.body,
          'Invalid decision binding request.',
        );
        const result = await command(
          pool,
          authenticatedActor(request),
          selectedProject(request),
          decisionId,
          version,
          input,
          key,
        );
        return decisionReply(reply)(result.value, result.replayed);
      },
    );
  }

  app.post(
    '/projects/:project_id/decisions/:decision_id/supersede',
    { bodyLimit: 65_536, config: { accessPolicy: 'project:maintain' } },
    async (request, reply) => {
      const decisionId = parsed(
        decisionIdSchema,
        (request.params as Record<string, unknown>).decision_id,
        'Invalid decision selector.',
      );
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        decisionSupersedeSchema,
        request.body,
        'Invalid decision supersession request.',
      );
      const result = await supersedeDecision(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        decisionId,
        version,
        input,
        key,
      );
      return decisionReply(reply)(result.value, result.replayed);
    },
  );

  app.get(
    '/projects/:project_id/decision-activity',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listDecisionActivity(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          decisionActivityQuerySchema,
          request.query,
          'Invalid decision activity query.',
        ),
      ),
  );

  app.get(
    '/projects/:project_id/decision-search',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      searchProjectDecisions(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          searchDecisionQuerySchema,
          request.query,
          'Invalid decision search query.',
        ),
      ),
  );
};
