import { request } from 'node:http';
import { createConnection } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startWorkerHealth, WORKER_HEALTH_HOST } from './health.js';
import { startWorker } from './worker.js';

async function probe(port: number, method = 'GET', path = '/health/live') {
  return new Promise<{
    status: number | undefined;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>((resolve, reject) => {
    const pending = request(
      { host: WORKER_HEALTH_HOST, port, method, path, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    pending.once('error', reject);
    pending.end();
  });
}

describe('worker loopback liveness', () => {
  it('serves honest idle lifecycle health over loopback without application configuration', async () => {
    const health = await startWorkerHealth({ port: 0 });
    try {
      const response = await probe(health.port);
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      const body: unknown = JSON.parse(response.body);
      expect(body).toEqual({
        status: 'ok',
        service: 'arkebraid-worker',
        scope: 'idle_lifecycle',
        pid: process.pid,
        uptime: expect.any(Number),
      });
      expect(response.body).not.toContain('ready');
    } finally {
      await health.close();
    }
  });

  it('reports the outbox transport scope without configuration details', async () => {
    const health = await startWorkerHealth({
      port: 0,
      scope: 'outbox_transport',
    });
    try {
      const response = await probe(health.port);
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        status: 'ok',
        service: 'arkebraid-worker',
        scope: 'outbox_transport',
        pid: process.pid,
        uptime: expect.any(Number),
      });
      expect(response.body).not.toContain('SMTP');
    } finally {
      await health.close();
    }
  });

  it('supports HEAD with health headers and no body', async () => {
    const health = await startWorkerHealth({ port: 0 });
    try {
      const response = await probe(health.port, 'HEAD');
      expect(response.status).toBe(200);
      expect(response.body).toBe('');
      expect(Number(response.headers['content-length'])).toBeGreaterThan(0);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await health.close();
    }
  });

  it('returns bounded non-reflecting errors for unknown routes and methods', async () => {
    const health = await startWorkerHealth({ port: 0 });
    try {
      const unknown = await probe(
        health.port,
        'GET',
        `/${'private-input'.repeat(50)}`,
      );
      expect(unknown.status).toBe(404);
      expect(unknown.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(unknown.body)).toEqual({
        error: { code: 'not_found', message: 'Resource not found.' },
      });
      expect(unknown.body.length).toBeLessThan(150);
      const method = await probe(health.port, 'POST');
      expect(method.status).toBe(405);
      expect(method.headers.allow).toBe('GET, HEAD');
      expect(method.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(method.body)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed.' },
      });
      expect((await probe(health.port, 'HEAD', '/missing')).body).toBe('');
    } finally {
      await health.close();
    }
  });

  it('closes idempotently through the idle worker lifecycle', async () => {
    const health = await startWorkerHealth({ port: 0 });
    const worker = startWorker({
      logger: { info() {}, error() {} },
      handleSignals: false,
      onStop: () => health.close(),
    });
    const first = worker.stop();
    expect(worker.stop()).toBe(first);
    await first;
    expect(health.close()).toBe(health.close());
    await expect(probe(health.port)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('bounds shutdown even when a local client leaves a request incomplete', async () => {
    const health = await startWorkerHealth({ port: 0 });
    const client = createConnection({
      host: WORKER_HEALTH_HOST,
      port: health.port,
    });
    client.on('error', () => {});
    const closed = new Promise<void>((resolve) =>
      client.once('close', () => resolve()),
    );
    try {
      await new Promise<void>((resolve) => client.once('connect', resolve));
      client.write('GET /health/live HTTP/1.1\r\n');
      await health.close();
      await closed;
    } finally {
      client.destroy();
      await health.close();
    }
  });

  it('rejects an occupied bind without reporting raw address details or disturbing its owner', async () => {
    const occupied = await startWorkerHealth({ port: 0 });
    try {
      await expect(startWorkerHealth({ port: occupied.port })).rejects.toThrow(
        'Worker liveness listener is unavailable',
      );
      expect((await probe(occupied.port)).status).toBe(200);
    } finally {
      await occupied.close();
    }
  });
});
