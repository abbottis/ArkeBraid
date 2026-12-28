import cookie from '@fastify/cookie';
import session from '@fastify/session';
import csrf from '@fastify/csrf-protection';
import rateLimit from '@fastify/rate-limit';
import type { FastifyPluginAsync } from 'fastify';
import { loginRequestSchema, AUTH_LIMITS } from '@arkebraid/contracts';
import {
  getHumanAccount,
  getHumanIdentity,
  writeAuthAudit,
  type Database,
} from '@arkebraid/db';
import {
  PostgresSessionStore,
  createRateLimitStore,
  pruneExpiredAuthRecords,
} from './stores.js';
import { preparePasswordVerifier, verifyPassword } from './password.js';
import { sessionCookieName, type AuthConfig } from './config.js';
import './types.js';
import { AuthHttpError } from './errors.js';
import { authenticateRequest } from './identity.js';
import {
  DomainError,
  authorizeProject,
  getIdea,
  getQuestion,
  getTask,
  type DomainErrorCode,
} from '@arkebraid/domain';
import {
  projectIdSchema,
  ideaIdSchema,
  questionIdSchema,
  taskIdSchema,
} from '@arkebraid/contracts';
import { projectRoutes } from '../authorization/projects.js';
import { memberRoutes } from '../authorization/members.js';
import { agentRoutes } from './agent-routes.js';
import { userRoutes } from './users-routes.js';
import { mfaOidcRoutes } from './mfa-oidc-routes.js';
import { preferencesRoutes } from '../preferences/routes.js';
import { taskRoutes } from '../tasks/routes.js';
import { ideaRoutes } from '../ideas/routes.js';
import { labelRoutes } from '../labels/routes.js';
import { portabilityRoutes } from '../portability/routes.js';
import { notificationRoutes } from '../notifications/routes.js';
import { questionRoutes } from '../questions/routes.js';
import { collaborationRoutes } from '../collaboration/routes.js';
import { linkRoutes } from '../links/routes.js';
import { artifactRoutes } from '../artifacts/routes.js';
import { evidenceRoutes } from '../evidence/routes.js';
import { decisionRoutes } from '../decisions/routes.js';
import { recurrenceRoutes } from '../recurrence/routes.js';
import { templatesRoutes } from '../templates/routes.js';
import { milestoneRoutes } from '../milestones/routes.js';
import { calendarRoutes } from '../calendar/routes.js';
import { timelineRoutes } from '../timeline/routes.js';
import { taskPlanningRoutes } from '../task-planning/routes.js';
import { reviewRoutes } from '../reviews/routes.js';
import { contextSnapshotRoutes } from '../context-snapshots/routes.js';
import { webhookRoutes } from '../webhooks/routes.js';
import { openApiRoutes } from '../openapi.js';

type Pool = Database['pool'];
const unauthenticated = () =>
  new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
const forbidden = () =>
  new AuthHttpError(403, 'forbidden', 'Operation not permitted.');
const AUTH_MAINTENANCE_INTERVAL_MS = 60_000;
const LOGIN_FAILURE_LOG_INTERVAL_MS = 60_000;

/** Canonical HTTP status for every domain error code; never changes behavior. */
export const DOMAIN_ERROR_HTTP_STATUS: Readonly<
  Record<DomainErrorCode, number>
> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict_stale_version: 409,
  project_archived: 409,
  project_paused: 409,
  conflict_existing_claim: 409,
  conflict_foreign_claim: 409,
  claim_required: 409,
  claim_invalid_generation: 409,
  blocked_question: 409,
  blocked_prerequisite: 409,
  blocked_manual: 409,
  conflict_dependency_cycle: 409,
  conflict_dependency_exists: 409,
  conflict_cross_project_dependency: 409,
  conflict_label_exists: 409,
  conflict_link_exists: 409,
  task_grouping: 409,
  conflict_open_children: 409,
  conflict_hierarchy: 409,
  validation_failed: 400,
  service_unavailable: 503,
  idempotency_conflict: 409,
  task_trashed: 409,
  idea_trashed: 409,
  conflict_idea_converted: 409,
  invalid_transition: 409,
  notification_binding_unavailable: 409,
  webhook_not_configured: 503,
  not_ready_for_handoff: 409,
  review_required: 409,
  review_not_pending: 409,
  review_not_required: 409,
  review_stale_criterion: 409,
};

export const authRoutes: FastifyPluginAsync<{
  pool: Pool;
  config: AuthConfig;
}> = async (app, { pool, config }) => {
  await preparePasswordVerifier();
  app.decorate('authenticatedScope', true);
  app.decorateRequest('authIdentity', null);
  app.decorateRequest('authMethod', null);
  app.decorateRequest('authActor', null);
  app.decorateRequest('authorizedProject', null);
  app.decorateRequest('authorizedTask', null);
  app.decorateRequest('authorizedIdea', null);
  app.decorateRequest('authorizedQuestion', null);
  await app.register(cookie);
  const sessionStore = new PostgresSessionStore(pool);
  let maintenanceTimer: NodeJS.Timeout | undefined;
  let maintenanceRun: Promise<void> | undefined;
  app.addHook('onListen', async () => {
    maintenanceTimer = setInterval(() => {
      if (maintenanceRun) return;
      maintenanceRun = sessionStore
        .withTransaction(pruneExpiredAuthRecords)
        .catch(() => {
          app.log.warn(
            { event: 'auth_expiry_cleanup_failed' },
            'Authentication expiry cleanup failed',
          );
        })
        .finally(() => {
          maintenanceRun = undefined;
        });
    }, AUTH_MAINTENANCE_INTERVAL_MS);
    maintenanceTimer.unref();
  });
  app.addHook('preClose', async () => {
    clearInterval(maintenanceTimer);
    await maintenanceRun;
  });
  let nextLoginFailureLogAt = 0;
  await app.register(session, {
    secret: config.sessionSecret,
    cookieName: sessionCookieName(config),
    store: sessionStore,
    saveUninitialized: false,
    rolling: false,
    cookie: {
      path: '/',
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'lax',
      maxAge: 12 * 60 * 60 * 1000,
    },
  });
  await app.register(csrf, {
    sessionPlugin: '@fastify/session',
    getToken: (request) =>
      typeof request.headers['x-csrf-token'] === 'string'
        ? request.headers['x-csrf-token']
        : '',
    logLevel: 'debug',
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: 60_000,
    ipv6Subnet: 64,
    skipOnError: false,
    store: createRateLimitStore(pool, 'auth-http'),
    errorResponseBuilder: () =>
      new AuthHttpError(429, 'rate_limited', 'Request limit exceeded.'),
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== config.origin) throw forbidden();
    const policy = request.routeOptions.config.accessPolicy;
    if (policy && policy !== 'public') await authenticateRequest(request, pool);
  });

  app.addHook('preHandler', (request, reply, done) => {
    const policy = request.routeOptions.config.accessPolicy;
    if (
      policy &&
      policy !== 'public' &&
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      request.authMethod === 'session'
    ) {
      app.csrfProtection(request, reply, done);
    } else done();
  });
  app.addHook('preHandler', async (request) => {
    const policy = request.routeOptions.config.accessPolicy;
    if (
      policy === 'project:read' ||
      policy === 'project:write' ||
      policy === 'project:maintain'
    ) {
      const selected = projectIdSchema.safeParse(
        (request.params as Record<string, unknown>).project_id,
      );
      if (!selected.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid project selector.',
        );
      if (!request.authActor) throw unauthenticated();
      request.authorizedProject = await authorizeProject(
        pool,
        request.authActor,
        selected.data,
        policy === 'project:read'
          ? 'read'
          : policy === 'project:write'
            ? 'write'
            : 'maintain',
      );
    }
    if (policy === 'task:read' || policy === 'task:write') {
      if (!request.authActor) throw unauthenticated();
      const params = request.params as Record<string, unknown>;
      const level = policy === 'task:read' ? 'read' : 'write';
      if (params.task_id !== undefined) {
        const selected = taskIdSchema.safeParse(params.task_id);
        if (!selected.success)
          throw new AuthHttpError(
            400,
            'validation_failed',
            'Invalid task selector.',
          );
        request.authorizedTask = await getTask(
          pool,
          request.authActor,
          selected.data,
          level,
        );
      } else {
        const source = request.method === 'POST' ? request.body : request.query;
        const selected = projectIdSchema.safeParse(
          typeof source === 'object' && source !== null
            ? (source as Record<string, unknown>).project_id
            : undefined,
        );
        if (!selected.success)
          throw new AuthHttpError(
            400,
            'validation_failed',
            'A valid project selector is required.',
          );
        request.authorizedProject = await authorizeProject(
          pool,
          request.authActor,
          selected.data,
          level,
        );
      }
    }
    if (policy === 'idea:read' || policy === 'idea:write') {
      if (!request.authActor) throw unauthenticated();
      const selected = ideaIdSchema.safeParse(
        (request.params as Record<string, unknown>).idea_id,
      );
      if (!selected.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid idea selector.',
        );
      request.authorizedIdea = await getIdea(
        pool,
        request.authActor,
        selected.data,
        policy === 'idea:read' ? 'read' : 'write',
      );
    }
    if (policy === 'question:read' || policy === 'question:write') {
      if (!request.authActor) throw unauthenticated();
      const selected = questionIdSchema.safeParse(
        (request.params as Record<string, unknown>).question_id,
      );
      if (!selected.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid question selector.',
        );
      request.authorizedQuestion = await getQuestion(
        pool,
        request.authActor,
        selected.data,
        policy === 'question:read' ? 'read' : 'write',
      );
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const detail =
      error instanceof Error
        ? (error as Error & { code?: string; statusCode?: number })
        : undefined;
    let failure: AuthHttpError;
    if (error instanceof AuthHttpError) failure = error;
    else if (error instanceof DomainError) {
      failure = new AuthHttpError(
        DOMAIN_ERROR_HTTP_STATUS[error.code],
        error.code,
        error.message,
      );
    } else if (detail?.code?.startsWith('FST_CSRF')) failure = forbidden();
    else if (detail?.code === 'ENOENT') failure = unauthenticated();
    else if (
      detail?.code === 'AUTH_STORAGE_UNAVAILABLE' ||
      detail?.code === 'PASSWORD_CAPACITY_EXCEEDED'
    )
      failure = new AuthHttpError(
        503,
        'service_unavailable',
        'Authentication is temporarily unavailable.',
      );
    else if (detail?.statusCode === 400 || detail?.statusCode === 413)
      failure = new AuthHttpError(
        detail.statusCode,
        'validation_failed',
        'Invalid request.',
      );
    else if (detail?.statusCode === 429)
      failure = new AuthHttpError(
        429,
        'rate_limited',
        'Request limit exceeded.',
      );
    else {
      request.log.error(error, 'Authentication operation failed');
      failure = new AuthHttpError(500, 'internal_error', 'Operation failed.');
    }
    if (failure.retryAfter) reply.header('Retry-After', failure.retryAfter);
    reply.code(failure.statusCode).send({
      error: {
        code: failure.code,
        message: failure.message,
        request_id: request.id,
      },
    });
  });

  app.get(
    '/auth/csrf',
    {
      config: {
        accessPolicy: 'public',
        rateLimit: { max: AUTH_LIMITS.csrfMax, timeWindow: 60_000 },
      },
    },
    async (_request, reply) => ({ csrf_token: await reply.generateCsrf() }),
  );

  app.post(
    '/auth/login',
    {
      bodyLimit: 4096,
      config: {
        accessPolicy: 'public',
        rateLimit: {
          max: AUTH_LIMITS.loginIpMax,
          timeWindow: AUTH_LIMITS.loginWindowMs,
        },
      },
      onRequest: app.csrfProtection,
    },
    async (request, reply) => {
      if (request.headers.authorization !== undefined) throw forbidden();
      const parsed = loginRequestSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AuthHttpError(
          400,
          'validation_failed',
          'Invalid login request.',
        );
      const { login, password } = parsed.data;
      const account = await getHumanAccount(pool, login);
      if (
        !(await verifyPassword(account?.passwordHash, password)) ||
        !account
      ) {
        const now = performance.now();
        if (now >= nextLoginFailureLogAt) {
          nextLoginFailureLogAt = now + LOGIN_FAILURE_LOG_INTERVAL_MS;
          app.log.warn(
            { event: 'owner_login_rejected' },
            'Owner credentials rejected',
          );
        }
        throw unauthenticated();
      }
      const previousSession = request.session;
      const outcome = await sessionStore
        .withTransaction(async (client) => {
          const found = await getHumanIdentity(
            client,
            {
              principalId: account.principalId,
              workspaceId: account.workspaceId,
              credentialVersion: account.credentialVersion,
            },
            { lock: true },
          );
          if (!found) throw unauthenticated();
          const mfa = await client.query(
            'SELECT 1 FROM public.mfa_totp_factors WHERE workspace_id = $1 AND principal_id = $2 AND verified_at IS NOT NULL FOR SHARE',
            [found.workspaceId, found.principalId],
          );
          await request.session.regenerate();
          if (mfa.rowCount === 1) {
            request.session.mfaPending = {
              principalId: found.principalId,
              workspaceId: found.workspaceId,
              credentialVersion: found.credentialVersion,
              expiresAt: Date.now() + 5 * 60_000,
            };
            const csrfToken = await reply.generateCsrf();
            await request.session.save();
            return { mfa_required: true as const, csrf_token: csrfToken };
          }
          request.session.principalId = found.principalId;
          request.session.workspaceId = found.workspaceId;
          request.session.credentialVersion = found.credentialVersion;
          const csrfToken = await reply.generateCsrf();
          await request.session.save();
          await writeAuthAudit(client, {
            workspaceId: found.workspaceId,
            actorId: found.principalId,
            event: 'owner_login_succeeded',
          });
          return { mfa_required: false as const, found, csrf_token: csrfToken };
        })
        .catch((error: unknown) => {
          // PostgreSQL rollback must also restore the generation seen by onSend.
          request.session = previousSession;
          throw error;
        });
      if (outcome.mfa_required) {
        return { mfa_required: true, csrf_token: outcome.csrf_token };
      }
      const { found, csrf_token: csrfToken } = outcome;
      return {
        principal: {
          id: found.principalId,
          workspace_id: found.workspaceId,
          kind: found.kind,
          display_name: found.displayName,
        },
        workspace_role: found.workspaceRole,
        csrf_token: csrfToken,
      };
    },
  );

  app.get('/me', { config: { accessPolicy: 'identity' } }, async (request) => {
    const found = await authenticateRequest(request, pool);
    request.authIdentity = found;
    return {
      principal: {
        id: found.principalId,
        workspace_id: found.workspaceId,
        kind: found.kind,
        display_name: found.displayName,
      },
      workspace_role: found.workspaceRole,
    };
  });

  app.post(
    '/auth/logout',
    { config: { accessPolicy: 'identity' } },
    async (request, reply) => {
      if (request.headers.authorization !== undefined) throw forbidden();
      const found = await authenticateRequest(request, pool);
      if (found.kind !== 'human' || request.authMethod !== 'session')
        throw forbidden();
      const proof = request.authActor?.proof;
      if (!proof || proof.kind !== 'session') throw unauthenticated();
      const previousSession = request.session;
      await sessionStore
        .withTransaction(async (client) => {
          const owner = await getHumanIdentity(
            client,
            {
              principalId: found.principalId,
              workspaceId: found.workspaceId,
              credentialVersion: proof.credentialVersion,
            },
            { lock: true },
          );
          if (!owner) throw unauthenticated();
          const current = await client.query(
            `SELECT session_hash FROM sessions WHERE session_hash=$1 AND workspace_id=$2 AND principal_id=$3 AND credential_version=$4 AND data #>> '{__fastifySessionMetadata,generation}'=$5 AND revoked_at IS NULL FOR UPDATE`,
            [
              proof.sessionHash,
              found.workspaceId,
              found.principalId,
              proof.credentialVersion,
              proof.generation,
            ],
          );
          if (current.rowCount !== 1) throw unauthenticated();
          const lifetime = await client.query(
            'SELECT expires_at > clock_timestamp() AS live FROM sessions WHERE session_hash=$1',
            [proof.sessionHash],
          );
          if (!lifetime.rows[0]?.live) throw unauthenticated();
          await request.session.destroy();
          await writeAuthAudit(client, {
            workspaceId: found.workspaceId,
            actorId: found.principalId,
            event: 'owner_logged_out',
          });
        })
        .catch((error: unknown) => {
          request.session = previousSession;
          throw error;
        });
      reply.clearCookie(sessionCookieName(config), {
        path: '/',
        secure: config.cookieSecure,
        httpOnly: true,
        sameSite: 'lax',
      });
      return reply.code(204).send();
    },
  );

  await app.register(projectRoutes, { pool });
  await app.register(memberRoutes, { pool });
  await app.register(userRoutes, { pool });
  await app.register(mfaOidcRoutes, { pool, config, sessionStore });
  await app.register(agentRoutes, { pool, config });
  await app.register(preferencesRoutes, { pool });
  await app.register(taskRoutes, { pool });
  await app.register(linkRoutes, {
    pool,
    githubToken: config.githubReadonlyToken,
  });
  await app.register(artifactRoutes, { pool });
  await app.register(evidenceRoutes, {
    pool,
    githubToken: config.githubReadonlyToken,
  });
  await app.register(ideaRoutes, { pool });
  await app.register(labelRoutes, { pool });
  await app.register(portabilityRoutes, { pool });
  await app.register(questionRoutes, { pool });
  await app.register(notificationRoutes, { pool });
  await app.register(collaborationRoutes, { pool });
  await app.register(decisionRoutes, { pool });
  await app.register(recurrenceRoutes, { pool });
  await app.register(templatesRoutes, { pool });
  await app.register(milestoneRoutes, { pool });
  await app.register(calendarRoutes, { pool });
  await app.register(timelineRoutes, { pool });
  await app.register(taskPlanningRoutes, { pool });
  await app.register(reviewRoutes, { pool });
  await app.register(contextSnapshotRoutes, { pool });
  await app.register(webhookRoutes, {
    pool,
    webhookSecretKey: config.webhookSecretKey ?? null,
  });
  await app.register(openApiRoutes, { config });

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      error: {
        code: 'not_found',
        message: 'Resource not found.',
        request_id: request.id,
      },
    }),
  );
};
