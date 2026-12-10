import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { identityResponseSchema } from '@arkebraid/contracts';
import { ApiClient, ApiClientError, readApiConfig } from './client.js';

const token = `ab_${'a'.repeat(43)}`;
const identity = {
  principal: {
    id: '10000000-0000-4000-8000-000000000001',
    workspace_id: '10000000-0000-4000-8000-000000000002',
    kind: 'agent',
    display_name: 'Verification agent',
  },
};
const client = (origin = 'https://planner.example.test') =>
  new ApiClient(
    readApiConfig({
      ARKEBRAID_API_URL: origin,
      ARKEBRAID_API_TOKEN: token,
    }),
  );

const servers: Server[] = [];

async function listen(onRequest: RequestListener): Promise<string> {
  const server = createServer(onRequest);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

describe('API configuration', () => {
  it.each([
    'http://remote.example.test',
    'http://127.0.0.1.untrusted.test',
    'https://user:password@planner.example.test',
    'https://@planner.example.test',
    'https://planner.example.test/api/v1',
    'https://planner.example.test/foo/..',
    'https://planner.example.test/#',
    'https://planner.example.test/?',
    'https://planner.example.test\\example',
    'https://planner.example.test\n',
  ])('rejects an invalid API origin (%j)', (origin) => {
    expect(() => client(origin)).toThrow('invalid_api_url');
  });

  it.each(['', 'test-token', token + '\n'])(
    'rejects an invalid bearer value without copying it into the error',
    (invalidToken) => {
      expect(() =>
        readApiConfig({
          ARKEBRAID_API_URL: 'https://planner.example.test',
          ARKEBRAID_API_TOKEN: invalidToken,
        }),
      ).toThrow(new ApiClientError('invalid_api_token'));
    },
  );

  it('accepts a normal origin with a trailing slash and omits credentials from serialized client state', () => {
    expect(JSON.stringify(client('https://planner.example.test:9443/'))).toBe(
      '{}',
    );
    expect(() => client('http://[::1]:1234/')).not.toThrow();
  });
});

describe('API request transport', () => {
  it('sends only the intended origin, version, idempotency key and JSON payload', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json(identity, {
        headers: { 'idempotency-replayed': 'true' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const payload = { note: 'Übergeben ✓' };
    await expect(
      client().request(
        '/tasks/task-id/handoff?scope=a%2Fb',
        identityResponseSchema,
        {
          method: 'POST',
          body: payload,
          version: 7,
          idempotencyKey: 'send-handoff-once',
        },
      ),
    ).resolves.toEqual({ data: identity, replayed: true });
    const [target, options] = fetch.mock.calls[0] ?? [];
    expect(String(target)).toBe(
      'https://planner.example.test/api/v1/tasks/task-id/handoff?scope=a%2Fb',
    );
    expect(options).toMatchObject({
      method: 'POST',
      body: JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'omit',
    });
    expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'idempotency-key': 'send-handoff-once',
      'if-match': '"7"',
    });
  });

  it('rejects paths outside the expected API surface before fetching', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    for (const path of [
      'https://untrusted.test/tasks',
      '//untrusted.test/tasks',
      '/projects/../tasks',
      '/projects/%2e%2e/tasks',
      '/me?other=bad#value',
    ]) {
      await expect(
        client().request(path, identityResponseSchema),
      ).rejects.toMatchObject({ code: 'invalid_request', status: null });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never follows a real redirect to another server', async () => {
    let unauthorizedRequests = 0;
    const other = await listen((_, response) => {
      unauthorizedRequests++;
      response.end('{}');
    });
    const origin = await listen((_, response) => {
      response.writeHead(307, { Location: `${other}/capture` });
      response.end();
    });
    await expect(
      client(origin).request('/me', identityResponseSchema),
    ).rejects.toMatchObject({
      code: 'redirect_blocked',
      status: 307,
    });
    expect(unauthorizedRequests).toBe(0);
  });

  it('preserves a shared API error code while discarding upstream strings', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'conflict_stale_version',
            message: `upstream secret ${token}`,
            request_id: token,
          },
        },
        { status: 409 },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    const failure = await client()
      .request('/me', identityResponseSchema)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiClientError);
    expect(JSON.stringify(failure)).toBe(
      '{"code":"conflict_stale_version","status":409}',
    );
    expect(String(failure)).toBe('ApiClientError: conflict_stale_version');
  });

  it('keeps a proxy error status and rejects a malformed success instead of exposing either payload', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(`unknown server content ${token}`, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json({ principal: token }));
    vi.stubGlobal('fetch', fetch);
    await expect(
      client().request('/me', identityResponseSchema),
    ).rejects.toMatchObject({
      code: 'http_error',
      status: 503,
    });
    await expect(
      client().request('/me', identityResponseSchema),
    ).rejects.toMatchObject({
      code: 'invalid_response',
      status: 200,
    });
  });

  it('stops a response whose stream exceeds the byte budget without a content length', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4 * 1_024 * 1_024));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(stream));
    vi.stubGlobal('fetch', fetch);
    await expect(
      client().request('/me', identityResponseSchema),
    ).rejects.toMatchObject({
      code: 'response_too_large',
      status: 200,
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('applies the deadline while the response body is still streaming', async () => {
    const origin = await listen((_, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{');
    });
    const original = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay) =>
      original(Math.min(delay, 200)),
    );
    await expect(
      client(origin).request('/me', identityResponseSchema),
    ).rejects.toMatchObject({
      code: 'request_timeout',
      status: 200,
    });
  });
});
