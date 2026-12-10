import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('buildApp', () => {
  it('answers liveness without claiming dependencies', async () => {
    app = buildApp({ logger: false });

    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      service: string;
      pid: number;
      uptime: number;
    };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('arkebraid-server');
    expect(body.pid).toBe(process.pid);
    expect(body.uptime).toBeGreaterThanOrEqual(0);
  });

  it('answers readiness only after a successful database/schema check', async () => {
    let checked = false;
    app = buildApp({
      logger: false,
      database: {
        check: async () => {
          checked = true;
        },
        close: async () => {},
      },
    });

    const response = await app.inject({
      method: 'GET',
      url: '/health/ready',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      scope: string;
      checks: Record<string, string>;
    };
    expect(body.status).toBe('ok');
    expect(checked).toBe(true);
    expect(body.scope).toBe('database');
    expect(body.checks).toEqual({ postgres: 'ok', migrations: 'ok' });
  });

  it('fails readiness without a database but keeps liveness independent', async () => {
    app = buildApp({ logger: false });
    expect((await app.inject('/health/ready')).statusCode).toBe(503);
    expect((await app.inject('/health/live')).statusCode).toBe(200);
  });

  it('returns a safe 503 when the database check fails', async () => {
    app = buildApp({
      logger: false,
      database: {
        check: async () => {
          throw new Error('fixture-private-password');
        },
        close: async () => {},
      },
    });
    const response = await app.inject('/health/ready');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'not_ready',
      checks: { database: 'unavailable' },
    });
    expect(response.body).not.toContain('fixture-private-password');
    expect((await app.inject('/health/live')).statusCode).toBe(200);
  });

  it('closes database resources with the server', async () => {
    let closed = 0;
    app = buildApp({
      logger: false,
      database: {
        check: async () => {},
        close: async () => {
          closed += 1;
        },
      },
    });
    await app.ready();
    await app.close();
    expect(closed).toBe(1);
    app = undefined;
  });

  it('returns a JSON 404 for unknown routes', async () => {
    app = buildApp({ logger: false });

    const response = await app.inject({
      method: 'GET',
      url: '/not-a-real-route',
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json()).toMatchObject({ error: 'not_found' });
  });
});
