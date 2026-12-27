import fastify, {
  type FastifyInstance,
  type FastifyLoggerOptions,
  type FastifyRequest,
} from 'fastify';
import { loadConfig, type ServerConfig } from './config.js';
import { authRoutes } from './auth/routes.js';
import type { AuthConfig } from './auth/config.js';
import type { Database } from '@arkebraid/db';
import { installRoutePolicies } from './authorization/policies.js';
import helmet from '@fastify/helmet';
import { webRoutes } from './web.js';
import { reminderRunner } from './notifications/reminder-runner.js';
import { recurrenceRunner } from './recurrence/runner.js';

export interface BuildAppOptions {
  readonly config?: ServerConfig;
  readonly logger?: FastifyLoggerOptions | false;
  readonly auth?: { pool: Database['pool']; config: AuthConfig };
  readonly web?: { root: string };
  readonly database?: {
    check(): Promise<void>;
    close(): Promise<void>;
  };
}

const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.authorization',
  '*.token',
  '*.password',
  'req.headers["x-csrf-token"]',
  '*.sessionSecret',
] as const;

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config = options.config ?? loadConfig();
  const logger = options.logger ?? {
    level: config.logLevel,
    redact: {
      paths: [...REDACTED_PATHS],
      censor: '[redacted]',
    },
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        route: request.routeOptions?.url ?? '<unmatched>',
      }),
    },
  };

  const app = fastify({
    logger,
    trustProxy: options.auth?.config.trustedProxies.length
      ? [...options.auth.config.trustedProxies]
      : false,
  });

  installRoutePolicies(app);
  app.register(helmet, {
    // WebKit sends a null Origin on same-origin writes under no-referrer.
    referrerPolicy: { policy: 'same-origin' },
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
  });
  if (options.web) app.register(webRoutes, options.web);
  if (options.auth) {
    app.register(authRoutes, { ...options.auth, prefix: '/api/v1' });
    // Bounded inbox-only scheduler under the existing DB runtime. No listener,
    // provider, subscription or extra environment flag is introduced here.
    app.register(reminderRunner, { pool: options.auth.pool });
    // Bounded recurring-series scheduler under the same authenticated runtime.
    app.register(recurrenceRunner, { pool: options.auth.pool });
  }

  app.get('/health/live', { config: { accessPolicy: 'public' } }, async () => ({
    status: 'ok',
    service: 'arkebraid-server',
    pid: process.pid,
    uptime: Number(process.uptime().toFixed(3)),
  }));

  app.get(
    '/health/ready',
    { config: { accessPolicy: 'public' } },
    async (_request, reply) => {
      try {
        if (!options.database) throw new Error('Database not configured');
        await options.database.check();
        return {
          status: 'ok',
          service: 'arkebraid-server',
          scope: 'database',
          checks: { postgres: 'ok', migrations: 'ok' },
        };
      } catch {
        return reply.code(503).send({
          status: 'not_ready',
          service: 'arkebraid-server',
          scope: 'database',
          checks: { database: 'unavailable' },
        });
      }
    },
  );

  if (options.database) {
    app.addHook('onClose', async () => options.database?.close());
  }

  app.setNotFoundHandler(async (_request, reply) => {
    reply.status(404).send({
      error: 'not_found',
      message: 'Resource not found',
    });
  });

  return app;
}
