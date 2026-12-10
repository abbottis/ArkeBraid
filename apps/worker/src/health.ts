import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const WORKER_HEALTH_HOST = '127.0.0.1';
export const WORKER_HEALTH_PORT = 3001;

export interface WorkerHealth {
  readonly port: number;
  close(): Promise<void>;
}

function unavailable(): Error {
  return new Error('Worker liveness listener is unavailable');
}

function json(
  response: ServerResponse,
  method: string | undefined,
  status: number,
  value: unknown,
): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
    ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
  });
  response.end(method === 'HEAD' ? undefined : body);
}

export type WorkerHealthScope = 'idle_lifecycle' | 'outbox_transport';

/** Internal-only liveness; the production entry point always uses the fixed port. */
export async function startWorkerHealth({
  port = WORKER_HEALTH_PORT,
  scope = 'idle_lifecycle',
}: {
  readonly port?: number;
  readonly scope?: WorkerHealthScope;
} = {}): Promise<WorkerHealth> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw unavailable();
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 5000,
      requestTimeout: 5000,
      keepAliveTimeout: 1000,
      connectionsCheckingInterval: 1000,
    },
    (request, response) => {
      if (request.url?.split('?', 1)[0] !== '/health/live') {
        json(response, request.method, 404, {
          error: { code: 'not_found', message: 'Resource not found.' },
        });
      } else if (request.method !== 'GET' && request.method !== 'HEAD') {
        json(response, request.method, 405, {
          error: { code: 'method_not_allowed', message: 'Method not allowed.' },
        });
      } else {
        json(response, request.method, 200, {
          status: 'ok',
          service: 'arkebraid-worker',
          scope,
          pid: process.pid,
          uptime: process.uptime(),
        });
      }
    },
  );
  server.maxConnections = 16;
  server.setTimeout(5000);

  await new Promise<void>((resolve, reject) => {
    const failed = () => {
      server.removeListener('listening', listening);
      reject(unavailable());
    };
    const listening = () => {
      server.removeListener('error', failed);
      resolve();
    };
    server.once('error', failed);
    server.once('listening', listening);
    server.listen({ port, host: WORKER_HEALTH_HOST });
  });

  const address = server.address() as AddressInfo;
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    close() {
      closing ??= new Promise<void>((resolve, reject) => {
        // Health probes have no work to drain; bound incomplete/slow connections too.
        const deadline = setTimeout(() => server.closeAllConnections(), 1000);
        deadline.unref();
        server.close((error) => {
          clearTimeout(deadline);
          if (error) reject(unavailable());
          else resolve();
        });
      });
      return closing;
    },
  };
}
