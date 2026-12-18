import type { IncomingHttpHeaders, RequestListener } from 'node:http';
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from 'node:https';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  WebhookTransportError,
  type WebhookTransport,
} from '@arkebraid/domain';
import type { WebhookTransportConfig } from './webhook-config.js';
import {
  createWebhookTransport,
  isDisallowedIp,
  type WebhookDnsLookup,
} from './webhook-transport.js';

/**
 * Fixed self-signed certificate for the loopback test server. Tests inject it
 * as `tlsCa` so `rejectUnauthorized` and full hostname verification stay on.
 */
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDMBj05yNjp1Qv9
WDmp+dwOUsFelDEbCtG+RgWsF8tnoeN5KY8IdOWlvAOS2lJuAgveF3Sm+BSX6K37
vMtagQHOegQMyEU+lmCrgFuchV3nRzW1CqBoKyaNOOZ4qFHHAyYT8RHS2VRYsApY
/nVpi6c2S8L/YjUfDYA9960nwNCWpO9QkUrPeyLVNgvAGpUs1WPox7YxUMp2SYg3
gnx8LfYMESJVcFAZaVQ3GFd09XURhqq73dVqS700NnTE0oajGxPlI2n84Pf34FqX
5iqciR16ihP5gW08M4jIjZPhqyJ2GQ2ZREwuOGMos1lIHYjsX3IlQplkvM6E8jpZ
XoC7g4/nAgMBAAECggEAQce5McpJ9YpVJUeuv9jpVEzmP6Iz+u4QFfLpnUTGthEC
EGyPy0A1Uqw90rlFXmaWgPK7D6JosVm5zrJeNj3l4TaB28UuXjGJ1YG7B8oQLqNM
86QLd8qB0YKI/Fn4k9u2CTPudTbQ9Q89JthT7sWyEdV3d3OogOyPbmtOjsSh/A95
1fnkB8UvTDKaX1FvV8KuVYwWoD1+vXWo7V7I1bNHHl0OmhgLtpjcNalAIr7PLXCP
iNGs9GFnNSVlRCH9y+WHDZ5LcqDq7hDPEDW7EBxZuF3vQOTwzh+Y2w7GzS1sgDtl
OCkz32m5niZM56rAn6lUz9/BN2lpYecRGJyq7LRLQQKBgQDzkLUPvimBD87sOmxp
2aA5HdZfHHL5BfFvKakxuIDmUKfXqwfOPuyNi9wy9vu9Gao1kJWE/vpjf/Vw0Jyz
FLMljN7ARfA2PFgof21bupzBrIrdkMILwCWJVZKE94leXO0amwK58bTr/LobHESB
6fMuqAhGgzyCnUKtfkrApGLfFwKBgQDWcL/hZJwzrFMyyWh/S4a0AoX+tQ5K2Twt
2yMMb70XqPH3fbfwSlSdl1LZcuopzVz9t86tcO9djNjdpojqSUiEJqB8PwRdbcD6
tyzN8H5BVfYCZkYPYJJoe31+w+SJzYYehHEpEQxPN2le9MZj5+ovp1WYNzj/2jU4
Y/whe23XsQKBgHr8IrDkUIi+trlJdtyr6t9sVYaJEvTzL0n2O1zD0TJ6n4Wi8roN
w9xlNrb1R3/gqbWKYDVbmosLXZ+tdrJmTV80lnV32ydHqSwpy8p5nBWfTi86nQDZ
8Ro7f1RsuYxQV9kLVIEXr0dJwZ9W0rDWtNhmOGeCdNdvGPAJyS0k1FfZAoGBAMWn
oUVojg2W/gzm1lnWzK9pUAbI7gaRm0WNIg4ZhEqln3oGuB9U9A9Z5rSlli63qsn1
vRvi587rvwz2rmZ868lbLTu4fhZ7zo+JfVPJIyanzBzEFjmgQvLpOHA6sZFPDhtc
6kz2+Mifg5FRvvdhUVthOqUV6YTypXF3v3NBKKrRAoGAKR5I7p7ncCGdyhesYElr
Pt095/QmmbD9CsEyYjPa72HXOzhJfAGa8izxzo0r+xYKR/NXzsYiHxVZUlE3gRhM
REAU7wwnMdDmuFVdDOR9rgl2H++wbz2STNbiwjP60u7iRA0SCyI/u4VuLQKAaXU0
zwzZ3ZkqrZ1hzEXaev8RStw=
-----END PRIVATE KEY-----`;

const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDJzCCAg+gAwIBAgIUageNBPGPpCf3vBRXgq+4QVDrFHMwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIxNjE0Mjc0N1oYDzIxMjYx
MTIyMTQyNzQ3WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDMBj05yNjp1Qv9WDmp+dwOUsFelDEbCtG+RgWsF8tn
oeN5KY8IdOWlvAOS2lJuAgveF3Sm+BSX6K37vMtagQHOegQMyEU+lmCrgFuchV3n
RzW1CqBoKyaNOOZ4qFHHAyYT8RHS2VRYsApY/nVpi6c2S8L/YjUfDYA9960nwNCW
pO9QkUrPeyLVNgvAGpUs1WPox7YxUMp2SYg3gnx8LfYMESJVcFAZaVQ3GFd09XUR
hqq73dVqS700NnTE0oajGxPlI2n84Pf34FqX5iqciR16ihP5gW08M4jIjZPhqyJ2
GQ2ZREwuOGMos1lIHYjsX3IlQplkvM6E8jpZXoC7g4/nAgMBAAGjbzBtMB0GA1Ud
DgQWBBTfwwl3gkNR01i46vC7PlUXeYllmTAfBgNVHSMEGDAWgBTfwwl3gkNR01i4
6vC7PlUXeYllmTAPBgNVHRMBAf8EBTADAQH/MBoGA1UdEQQTMBGCCWxvY2FsaG9z
dIcEfwAAATANBgkqhkiG9w0BAQsFAAOCAQEAWx82AxwpWFT+sAEQghxsrmpwuIaI
ag/YcN3yibdslDIDnZJsdn2QljENLmTfXzvwILHelFoe0Gp1KBFO/OvPP8Gh2c/Z
4kRrQPGe/I+cJY8Y2xR0tqisbH0tn1wsFNKPZQqDv6BWk1OsJqXSOzjmQls0ovwS
Kg4TmDHOu5cvMWF+UwmUAKUwRwQnmz9jRqbHxiJ0nZmR4Hchle5HMoNHxjwJA8mI
5SdpOxHss4pMzWHyKvKj9TxKQitz9lqD/QBYl/gCSihd0HjPpTtTY0hABQytcqwK
NiRWIK1WsObfkRUZ1J/XhFhfNjnpeR2LWJdRv0OpNh7aXYnotfHXKB1+Ow==
-----END CERTIFICATE-----`;

interface TestServer {
  readonly port: number;
  readonly origin: string;
  close(): Promise<void>;
}

async function startServer(listener: RequestListener): Promise<TestServer> {
  const server: HttpsServer = createHttpsServer(
    { key: TEST_KEY, cert: TEST_CERT },
    listener,
  );
  server.listen({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    origin: `https://localhost:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(new Error('test server close failed'));
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

function configOf(
  options: {
    allowLoopback?: boolean;
    timeoutMs?: number;
  } = {},
): WebhookTransportConfig {
  return {
    secretKey: Buffer.alloc(32, 0x2a),
    timeoutMs: options.timeoutMs ?? 2_000,
    allowLoopback: options.allowLoopback ?? false,
  };
}

function transport(
  options: {
    lookup?: WebhookDnsLookup;
    allowLoopback?: boolean;
    timeoutMs?: number;
  } = {},
): WebhookTransport {
  return createWebhookTransport({
    config: configOf({
      ...(options.allowLoopback === undefined
        ? {}
        : { allowLoopback: options.allowLoopback }),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
    }),
    ...(options.lookup !== undefined ? { lookup: options.lookup } : {}),
    tlsCa: TEST_CERT,
  });
}

type SendInput = Parameters<WebhookTransport['send']>[0];

function input(overrides: Partial<SendInput> = {}): SendInput {
  const base: SendInput = {
    deliveryId: 'delivery-1',
    eventId: 'event-1',
    eventType: 'task.created',
    idempotencyKey: 'idem-1',
    url: 'https://localhost/hook',
    rawBody: JSON.stringify({ hello: 'world' }),
    signatureHeader: 't=1,v1=abc',
  };
  return { ...base, ...overrides };
}

function staticLookup(address: string, family = 4) {
  const calls: string[] = [];
  const lookup: WebhookDnsLookup = (hostname, _options, callback) => {
    calls.push(hostname);
    callback(null, [{ address, family }]);
  };
  return { lookup, calls };
}

async function captureFailure(
  action: () => unknown | Promise<unknown>,
): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('isDisallowedIp', () => {
  it('blocks private, link-local, metadata, ULA, CGNAT and mapped IPv6', () => {
    const blocked = [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '::',
      'fc00::1',
      'fd00::1',
      'fe80::1',
      'ff02::1',
      '::ffff:10.0.0.1',
      '::ffff:a9fe:a9fe',
      '::ffff:192.168.0.1',
    ];
    for (const address of blocked) {
      expect(isDisallowedIp(address, false)).toBe(true);
    }
  });

  it('allows loopback only when explicitly enabled and keeps public addresses allowed', () => {
    expect(isDisallowedIp('127.0.0.1', false)).toBe(true);
    expect(isDisallowedIp('127.0.0.1', true)).toBe(false);
    expect(isDisallowedIp('::1', false)).toBe(true);
    expect(isDisallowedIp('::1', true)).toBe(false);
    expect(isDisallowedIp('::ffff:127.0.0.1', false)).toBe(true);
    expect(isDisallowedIp('::ffff:127.0.0.1', true)).toBe(false);
    expect(isDisallowedIp('8.8.8.8', false)).toBe(false);
    expect(isDisallowedIp('2001:4860:4860::8888', false)).toBe(false);
  });
});

describe('createWebhookTransport', () => {
  it('blocks disallowed destinations before opening any socket', async () => {
    const cases = [
      'https://10.0.0.1/',
      'https://169.254.169.254/',
      'https://172.16.0.1/',
      'https://192.168.1.1/',
      'https://100.64.0.1/',
      'https://[::ffff:a9fe:a9fe]/',
      'https://[fc00::1]/',
      'https://[fe80::1]/',
      'https://127.0.0.1/',
      'http://localhost/hook',
    ];
    for (const url of cases) {
      const { lookup, calls } = staticLookup('127.0.0.1');
      const failure = await captureFailure(() =>
        transport({ lookup }).send(input({ url })),
      );
      expect(failure).toBeInstanceOf(WebhookTransportError);
      expect((failure as WebhookTransportError).code).toBe('ssrf_blocked');
      expect(calls).toHaveLength(0);
    }
  });

  it('blocks a hostname whose single DNS answer is disallowed', async () => {
    const { lookup, calls } = staticLookup('169.254.169.254');
    const failure = await captureFailure(() =>
      transport({ lookup }).send(
        input({ url: 'https://metadata.example/hook' }),
      ),
    );
    expect(failure).toBeInstanceOf(WebhookTransportError);
    expect((failure as WebhookTransportError).code).toBe('ssrf_blocked');
    expect(calls).toEqual(['metadata.example']);
  });

  it('blocks loopback hostnames unless loopback is explicitly allowed', async () => {
    const { lookup, calls } = staticLookup('127.0.0.1');
    const failure = await captureFailure(() =>
      transport({ lookup, allowLoopback: false }).send(
        input({ url: 'https://localhost/hook' }),
      ),
    );
    expect(failure).toBeInstanceOf(WebhookTransportError);
    expect((failure as WebhookTransportError).code).toBe('ssrf_blocked');
    expect(calls).toEqual(['localhost']);
  });

  it('resolves the destination exactly once and pins the address', async () => {
    const calls: string[] = [];
    const lookup: WebhookDnsLookup = (hostname, _options, callback) => {
      calls.push(hostname);
      // A second lookup would return the cloud metadata address and prove a
      // DNS-rebinding window; it must never happen.
      callback(null, [
        calls.length === 1
          ? { address: '127.0.0.1', family: 4 }
          : { address: '169.254.169.254', family: 4 },
      ]);
    };
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    try {
      const result = await transport({ lookup, allowLoopback: true }).send(
        input({ url: `${server.origin}/hook` }),
      );
      expect(result.httpStatus).toBe(200);
      expect(calls).toEqual(['localhost']);
    } finally {
      await server.close();
    }
  });

  it('delivers a signed POST with the required headers to the pinned origin', async () => {
    const captured: {
      method?: string | undefined;
      url?: string | undefined;
      headers?: IncomingHttpHeaders;
      body?: string;
    } = {};
    const server = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        captured.method = req.method;
        captured.url = req.url;
        captured.headers = req.headers;
        captured.body = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    try {
      const rawBody = JSON.stringify({ event: 'task.created' });
      const result = await transport({
        lookup: staticLookup('127.0.0.1').lookup,
        allowLoopback: true,
      }).send(
        input({
          url: `${server.origin}/hook?x=1`,
          rawBody,
          eventType: 'task.created',
          deliveryId: 'delivery-42',
          idempotencyKey: 'idem-42',
          signatureHeader: 't=1,v1=deadbeef',
        }),
      );
      expect(result.httpStatus).toBe(200);
      expect(captured.method).toBe('POST');
      expect(captured.url).toBe('/hook?x=1');
      expect(captured.headers?.['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(captured.headers?.['user-agent']).toBe('ArkeBraid-Webhook/1.0');
      expect(captured.headers?.['x-arkebraid-event']).toBe('task.created');
      expect(captured.headers?.['x-arkebraid-delivery-id']).toBe('delivery-42');
      expect(captured.headers?.['idempotency-key']).toBe('idem-42');
      expect(captured.headers?.['x-arkebraid-signature-256']).toBe(
        't=1,v1=deadbeef',
      );
      expect(captured.headers?.host).toBe(`localhost:${server.port}`);
      expect(captured.body).toBe(rawBody);
    } finally {
      await server.close();
    }
  });

  it('rejects redirects without following them', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: 'https://elsewhere.example/' });
      res.end();
    });
    try {
      const failure = await captureFailure(() =>
        transport({
          lookup: staticLookup('127.0.0.1').lookup,
          allowLoopback: true,
        }).send(input({ url: `${server.origin}/hook` })),
      );
      expect(failure).toBeInstanceOf(WebhookTransportError);
      const error = failure as WebhookTransportError;
      expect(error.code).toBe('transport_rejected');
      expect(error.httpStatus).toBe(302);
      expect(error.message).toBe('Redirects are not allowed');
    } finally {
      await server.close();
    }
  });

  it('reports a bounded body snippet for rejected responses', async () => {
    const body = `upstream-failure:${'x'.repeat(6_000)}`;
    const server = await startServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(body);
    });
    try {
      const failure = await captureFailure(() =>
        transport({
          lookup: staticLookup('127.0.0.1').lookup,
          allowLoopback: true,
        }).send(input({ url: `${server.origin}/hook` })),
      );
      expect(failure).toBeInstanceOf(WebhookTransportError);
      const error = failure as WebhookTransportError;
      expect(error.code).toBe('transport_rejected');
      expect(error.httpStatus).toBe(500);
      expect(error.message.length).toBeLessThanOrEqual(500);
      expect(error.message).toContain('upstream-failure');
    } finally {
      await server.close();
    }
  });

  it('maps a stalled response to transport_timeout', async () => {
    // The listener never responds, keeping the socket open until shutdown.
    const server = await startServer(() => {});
    try {
      const started = Date.now();
      const failure = await captureFailure(() =>
        transport({
          lookup: staticLookup('127.0.0.1').lookup,
          allowLoopback: true,
          timeoutMs: 250,
        }).send(input({ url: `${server.origin}/hook` })),
      );
      expect(failure).toBeInstanceOf(WebhookTransportError);
      expect((failure as WebhookTransportError).code).toBe('transport_timeout');
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await server.close();
    }
  });
});
