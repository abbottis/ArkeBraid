import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import {
  request as httpsRequest,
  type RequestOptions as HttpsRequestOptions,
} from 'node:https';
import { isIP } from 'node:net';
import {
  WebhookTransportError,
  type WebhookTransport,
} from '@arkebraid/domain';
import type { WebhookTransportConfig } from './webhook-config.js';

/**
 * P7.x webhook transport.
 *
 * Destination safety is enforced before any socket is opened and the resolved
 * address is pinned for the single request. The transport never follows
 * redirects, never reuses an agent, and verifies TLS against the original
 * hostname, so a DNS-rebinding name cannot reach a private address.
 */

const MAX_DIAGNOSTIC_BODY_BYTES = 4096;
const MAX_ERROR_MESSAGE_CHARS = 500;
const DEFAULT_HTTPS_PORT = 443;
const USER_AGENT = 'ArkeBraid-Webhook/1.0';

export type WebhookDnsLookup = (
  hostname: string,
  options: { readonly all: true; readonly verbatim: true },
  callback: (
    error: NodeJS.ErrnoException | null,
    addresses: LookupAddress[],
  ) => void,
) => void;

export interface WebhookTransportOptions {
  readonly config: WebhookTransportConfig;
  readonly lookup?: WebhookDnsLookup;
  /**
   * Optional private CA bundle. Production uses the system trust store; tests
   * and private-CA deployments inject their own bundle while keeping
   * `rejectUnauthorized: true` and full hostname verification.
   */
  readonly tlsCa?: string | Buffer;
}

/* ------------------------------------------------------------------ */
/* IP classification                                                   */
/* ------------------------------------------------------------------ */

function stripZone(address: string): string {
  const index = address.indexOf('%');
  return index === -1 ? address : address.slice(0, index);
}

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/u.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function ipv4InCidr(value: number, base: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (value & mask) >>> 0 === (base & mask) >>> 0;
}

interface Ipv4Network {
  readonly base: number;
  readonly prefix: number;
  readonly loopback: boolean;
}

/** IPv4 networks that must never receive a webhook delivery. */
const BLOCKED_IPV4_NETWORKS: readonly Ipv4Network[] = [
  { base: ipv4ToInt('0.0.0.0') ?? 0, prefix: 8, loopback: false }, // this network
  { base: ipv4ToInt('10.0.0.0') ?? 0, prefix: 8, loopback: false }, // private
  { base: ipv4ToInt('100.64.0.0') ?? 0, prefix: 10, loopback: false }, // CGNAT
  { base: ipv4ToInt('127.0.0.0') ?? 0, prefix: 8, loopback: true }, // loopback
  { base: ipv4ToInt('169.254.0.0') ?? 0, prefix: 16, loopback: false }, // link-local / metadata
  { base: ipv4ToInt('172.16.0.0') ?? 0, prefix: 12, loopback: false }, // private
  { base: ipv4ToInt('192.0.0.0') ?? 0, prefix: 24, loopback: false }, // IETF protocol
  { base: ipv4ToInt('192.0.2.0') ?? 0, prefix: 24, loopback: false }, // documentation
  { base: ipv4ToInt('192.168.0.0') ?? 0, prefix: 16, loopback: false }, // private
  { base: ipv4ToInt('198.18.0.0') ?? 0, prefix: 15, loopback: false }, // benchmarking
  { base: ipv4ToInt('198.51.100.0') ?? 0, prefix: 24, loopback: false }, // documentation
  { base: ipv4ToInt('203.0.113.0') ?? 0, prefix: 24, loopback: false }, // documentation
  { base: ipv4ToInt('224.0.0.0') ?? 0, prefix: 4, loopback: false }, // multicast
  { base: ipv4ToInt('240.0.0.0') ?? 0, prefix: 4, loopback: false }, // reserved / broadcast
];

function ipv4Disallowed(value: number, allowLoopback: boolean): boolean {
  for (const network of BLOCKED_IPV4_NETWORKS) {
    if (network.loopback && allowLoopback) continue;
    if (ipv4InCidr(value, network.base, network.prefix)) return true;
  }
  return false;
}

/** Extract the dotted IPv4 form of an IPv4-mapped IPv6 address, or null. */
function mappedIpv4(address: string): string | null {
  const normalized = stripZone(address).toLowerCase();
  const prefix = '::ffff:';
  if (!normalized.startsWith(prefix)) return null;
  const suffix = normalized.slice(prefix.length);
  if (suffix.includes('.')) return ipv4ToInt(suffix) === null ? null : suffix;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(suffix);
  if (hex === null) return null;
  const high = parseInt(hex[1] ?? '0', 16);
  const low = parseInt(hex[2] ?? '0', 16);
  return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`;
}

function expandGroups(groups: string[]): string[] | null {
  const last = groups.at(-1);
  if (last !== undefined && last.includes('.')) {
    const value = ipv4ToInt(last);
    if (value === null) return null;
    groups = groups.slice(0, -1);
    groups.push(
      ((value >>> 16) & 0xffff).toString(16),
      (value & 0xffff).toString(16),
    );
  }
  return groups;
}

function groupsToBigInt(groups: string[]): bigint | null {
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function parseIpv6(address: string): bigint | null {
  const normalized = stripZone(address).toLowerCase();
  const doubleColon = normalized.indexOf('::');
  if (doubleColon === -1) {
    const groups = expandGroups(normalized.split(':'));
    return groups === null ? null : groupsToBigInt(groups);
  }
  if (normalized.indexOf('::', doubleColon + 1) !== -1) return null;
  const left = normalized.slice(0, doubleColon);
  const right = normalized.slice(doubleColon + 2);
  const leftGroups = expandGroups(left === '' ? [] : left.split(':'));
  const rightGroups = expandGroups(right === '' ? [] : right.split(':'));
  if (leftGroups === null || rightGroups === null) return null;
  const missing = 8 - leftGroups.length - rightGroups.length;
  if (missing < 1) return null;
  return groupsToBigInt([
    ...leftGroups,
    ...new Array<string>(missing).fill('0'),
    ...rightGroups,
  ]);
}

function ipv6Disallowed(value: bigint, allowLoopback: boolean): boolean {
  if (value === 0n) return true; // :: unspecified
  if (value === 1n) return !allowLoopback; // ::1 loopback
  const first7 = (value >> 121n) & 0x7fn;
  if (first7 === 0x7en) return true; // fc00::/7 unique local
  const first10 = (value >> 118n) & 0x3ffn;
  if (first10 === 0x3fan) return true; // fe80::/10 link-local
  const first8 = (value >> 120n) & 0xffn;
  if (first8 === 0xffn) return true; // ff00::/8 multicast
  return false;
}

/**
 * Fail-closed classification of a destination address. IPv4-mapped IPv6 is
 * reduced to its embedded IPv4 form before the IPv4 rules are applied, and any
 * unparseable value is treated as disallowed.
 */
export function isDisallowedIp(
  address: string,
  allowLoopback: boolean,
): boolean {
  const mapped = mappedIpv4(address);
  if (mapped !== null) {
    const value = ipv4ToInt(mapped);
    return value === null || ipv4Disallowed(value, allowLoopback);
  }
  const normalized = stripZone(address);
  const family = isIP(normalized);
  if (family === 4) {
    const value = ipv4ToInt(normalized);
    return value === null ? true : ipv4Disallowed(value, allowLoopback);
  }
  if (family === 6) {
    const value = parseIpv6(normalized);
    return value === null ? true : ipv6Disallowed(value, allowLoopback);
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */

function ssrfBlocked(
  message = 'Webhook destination resolves to a disallowed IP address',
): WebhookTransportError {
  return new WebhookTransportError('ssrf_blocked', null, message);
}

function urlHostname(url: URL): string {
  const hostname = url.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function parseDestination(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw ssrfBlocked('Webhook destination is not a valid URL');
  }
  if (url.protocol !== 'https:') {
    throw ssrfBlocked('Webhook destination must use HTTPS');
  }
  if (url.username !== '' || url.password !== '') {
    throw ssrfBlocked('Webhook destination must not contain credentials');
  }
  if (urlHostname(url) === '') {
    throw ssrfBlocked('Webhook destination has no hostname');
  }
  return url;
}

const defaultLookup: WebhookDnsLookup = (hostname, options, callback) => {
  dnsLookup(hostname, options, (error, addresses) => {
    callback(error, Array.isArray(addresses) ? addresses : []);
  });
};

async function resolvePinnedAddress(
  hostname: string,
  allowLoopback: boolean,
  lookup: WebhookDnsLookup,
): Promise<LookupAddress> {
  const family = isIP(hostname);
  if (family !== 0) {
    const address: LookupAddress = { address: hostname, family };
    if (isDisallowedIp(address.address, allowLoopback)) throw ssrfBlocked();
    return address;
  }

  let addresses: LookupAddress[];
  try {
    addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
      lookup(hostname, { all: true, verbatim: true }, (error, results) => {
        if (error !== null) reject(error);
        else resolve(results);
      });
    });
  } catch {
    throw new WebhookTransportError(
      'transport_failed',
      null,
      'Webhook destination could not be resolved',
    );
  }

  if (addresses.length === 0) throw ssrfBlocked();
  for (const candidate of addresses) {
    if (isDisallowedIp(candidate.address, allowLoopback)) throw ssrfBlocked();
  }
  const pinned = addresses[0];
  if (pinned === undefined) throw ssrfBlocked();
  return pinned;
}

function pinnedLookup(
  pinned: LookupAddress,
): NonNullable<HttpsRequestOptions['lookup']> {
  return (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all === true) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

function headerValue(value: string): string {
  return value.replace(/\p{Cc}/gu, '').slice(0, 4096);
}

function diagnosticSnippet(body: string, status: number): string {
  const cleaned = body.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const prefix = `HTTP ${status}: `;
  const detail = cleaned.length > 0 ? cleaned : `HTTP ${status}`;
  return `${prefix}${detail.slice(0, Math.max(0, MAX_ERROR_MESSAGE_CHARS - prefix.length))}`;
}

function deliver(
  url: URL,
  hostname: string,
  pinned: LookupAddress,
  input: Parameters<WebhookTransport['send']>[0],
  config: WebhookTransportConfig,
  tlsCa: string | Buffer | undefined,
): Promise<{ httpStatus: number }> {
  const payload = Buffer.from(input.rawBody, 'utf8');
  const port = url.port === '' ? DEFAULT_HTTPS_PORT : Number(url.port);
  const isAddress = isIP(hostname) !== 0;

  const requestOptions: HttpsRequestOptions = {
    host: hostname,
    hostname,
    port,
    path: `${url.pathname}${url.search}`,
    method: 'POST',
    agent: false,
    lookup: pinnedLookup(pinned),
    rejectUnauthorized: true,
    timeout: config.timeoutMs,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': payload.length,
      'User-Agent': USER_AGENT,
      'X-ArkeBraid-Event': headerValue(input.eventType),
      'X-ArkeBraid-Delivery-Id': headerValue(input.deliveryId),
      'Idempotency-Key': headerValue(input.idempotencyKey),
      'X-ArkeBraid-Signature-256': headerValue(input.signatureHeader),
    },
    ...(isAddress ? {} : { servername: hostname }),
    ...(tlsCa !== undefined ? { ca: tlsCa } : {}),
  };

  return new Promise<{ httpStatus: number }>((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      action();
    };

    let req: ReturnType<typeof httpsRequest>;
    try {
      req = httpsRequest(requestOptions, (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          const remaining = MAX_DIAGNOSTIC_BODY_BYTES - received;
          if (remaining <= 0) return;
          chunks.push(chunk.subarray(0, remaining));
          received += Math.min(chunk.length, remaining);
        });
        res.on('error', () => {
          settle(() =>
            reject(
              new WebhookTransportError(
                'transport_failed',
                status,
                'Webhook response failed',
              ),
            ),
          );
        });
        res.on('end', () => {
          if (status >= 200 && status < 300) {
            settle(() => resolve({ httpStatus: status }));
            return;
          }
          if (status >= 300 && status < 400) {
            settle(() =>
              reject(
                new WebhookTransportError(
                  'transport_rejected',
                  status,
                  'Redirects are not allowed',
                ),
              ),
            );
            return;
          }
          const snippet = diagnosticSnippet(
            Buffer.concat(chunks).toString('utf8'),
            status,
          );
          settle(() =>
            reject(
              new WebhookTransportError('transport_rejected', status, snippet),
            ),
          );
        });
      });
    } catch {
      reject(
        new WebhookTransportError(
          'transport_failed',
          null,
          'Invalid webhook request',
        ),
      );
      return;
    }

    req.on('timeout', () => {
      req.destroy();
      settle(() =>
        reject(
          new WebhookTransportError(
            'transport_timeout',
            null,
            'Webhook request timed out',
          ),
        ),
      );
    });
    req.on('error', (error: Error) => {
      settle(() =>
        reject(
          error instanceof WebhookTransportError
            ? error
            : new WebhookTransportError(
                'transport_failed',
                null,
                'Webhook request failed',
              ),
        ),
      );
    });

    req.write(payload);
    req.end();
  });
}

/**
 * Creates the SSRF-safe webhook transport. Every send resolves the destination
 * exactly once, pins the first allowed address, and verifies TLS against the
 * original hostname.
 */
export function createWebhookTransport(
  options: WebhookTransportOptions,
): WebhookTransport {
  const config = options.config;
  const lookup = options.lookup ?? defaultLookup;
  const tlsCa = options.tlsCa;

  return {
    async send(input) {
      const url = parseDestination(input.url);
      const hostname = urlHostname(url);
      const pinned = await resolvePinnedAddress(
        hostname,
        config.allowLoopback,
        lookup,
      );
      return await deliver(url, hostname, pinned, input, config, tlsCa);
    },
  };
}
