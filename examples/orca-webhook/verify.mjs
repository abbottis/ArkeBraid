#!/usr/bin/env node
// Test-only synthetic verification for docs/ORCA_WEBHOOK_RECIPE.md.
//
// This file binds no listener, opens no socket, sends no request, reads no
// credential from the environment and never contacts Orca. It exists so the
// receiver-side order in the recipe (timestamp, then timing-safe digest, then
// JSON, then dedupe) can be exercised with disposable synthetic bytes.
//
// Dedupe here is an in-memory array held for the length of this one run. That
// is a test convenience only: a real receiver needs a durable set keyed by the
// verified event id, shared by every instance that acknowledges a delivery.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_MAX_SKEW_SEC = 300;
const MAX_HEADER_LENGTH = 512;
const HEX_DIGEST = /^[0-9a-f]{64}$/i;
const UNIX_SECONDS = /^[0-9]{1,12}$/;
const PRODUCTION_SIGNER = new URL(
  '../../packages/domain/dist/webhook-crypto.js',
  import.meta.url,
);

/** The exact bytes that are signed, independent of how the caller holds them. */
function asBytes(rawBody) {
  return Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
}

/**
 * Byte-safe HMAC over `t + "." + rawBody`.
 *
 * The timestamp is appended as its own UTF-8 fragment and the body is fed as
 * bytes, so a caller holding a Buffer never round-trips it through a string.
 * This matches the production signer for UTF-8 JSON bodies, which is the only
 * shape the webhook transport writes.
 */
export function signRawBody({ rawBody, secret, timestampSec }) {
  return createHmac('sha256', secret)
    .update(Buffer.from(`${timestampSec}.`, 'utf8'))
    .update(asBytes(rawBody))
    .digest('hex');
}

export function buildSignatureHeader({
  rawBody,
  secret,
  previousSecret = null,
  timestampSec,
}) {
  const parts = [
    `t=${timestampSec}`,
    `v1=${signRawBody({ rawBody, secret, timestampSec })}`,
  ];
  if (previousSecret) {
    parts.push(
      `v0=${signRawBody({ rawBody, secret: previousSecret, timestampSec })}`,
    );
  }
  return parts.join(',');
}

export function parseSignatureHeader(header) {
  if (typeof header !== 'string') return null;
  if (header.length === 0 || header.length > MAX_HEADER_LENGTH) return null;
  const parts = new Map();
  for (const segment of header.split(',')) {
    const separator = segment.indexOf('=');
    if (separator <= 0) return null;
    const key = segment.slice(0, separator).trim();
    const value = segment.slice(separator + 1).trim();
    if (key.length === 0 || value.length === 0 || parts.has(key)) return null;
    parts.set(key, value);
  }
  const timestamp = parts.get('t');
  const primary = parts.get('v1');
  const previous = parts.get('v0');
  if (timestamp === undefined || !UNIX_SECONDS.test(timestamp)) return null;
  if (primary === undefined || !HEX_DIGEST.test(primary)) return null;
  if (previous !== undefined && !HEX_DIGEST.test(previous)) return null;
  return {
    timestamp: Number(timestamp),
    primary,
    previous: previous ?? null,
  };
}

function digestsEqual(provided, expected) {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Verify one delivery in the order the recipe requires.
 *
 * The signature is checked before the body is parsed, so a forged body can
 * never reach the dedupe set, and the dedupe key is the MAC-verified `event_id`
 * rather than the attacker-writable `X-ArkeBraid-Delivery-Id` header.
 */
export function verifyArkeBraidDelivery({
  rawBody,
  header,
  secret,
  previousSecret = null,
  nowSec,
  maxSkewSec = DEFAULT_MAX_SKEW_SEC,
  seenEventIds = [],
}) {
  const parsed = parseSignatureHeader(header);
  if (parsed === null) return { ok: false, reason: 'malformed_header' };
  if (typeof nowSec !== 'number' || !Number.isFinite(nowSec)) {
    return { ok: false, reason: 'clock_unavailable' };
  }
  if (Math.abs(nowSec - parsed.timestamp) > maxSkewSec) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  const provided = [parsed.primary, parsed.previous].filter(
    (value) => value !== null,
  );
  const expected = [secret, previousSecret]
    .filter((value) => typeof value === 'string' && value.length > 0)
    .map((key) =>
      signRawBody({ rawBody, secret: key, timestampSec: parsed.timestamp }),
    );
  const verified = provided.some((candidate) =>
    expected.some((digest) => digestsEqual(candidate, digest)),
  );
  if (!verified) return { ok: false, reason: 'signature_mismatch' };

  let body;
  try {
    body = JSON.parse(asBytes(rawBody).toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed_body' };
  }
  const eventId =
    body !== null &&
    typeof body === 'object' &&
    typeof body.event_id === 'string'
      ? body.event_id
      : null;
  if (eventId === null) return { ok: false, reason: 'missing_event_id' };
  if (seenEventIds.includes(eventId)) {
    return { ok: false, reason: 'duplicate_event' };
  }
  return { ok: true, timestamp: parsed.timestamp, eventId };
}

const fixtureUrl = new URL('./fixture.json', import.meta.url);

/**
 * Prove the helper models the real signer by comparing against the built
 * production artifact, not a second hand-written implementation.
 */
function assertMatchesProductionSigner(fixture) {
  if (!existsSync(PRODUCTION_SIGNER)) {
    throw new Error(
      'packages/domain/dist/webhook-crypto.js is missing; run pnpm --filter @arkebraid/domain build before this synthetic check',
    );
  }
  return import(PRODUCTION_SIGNER.href).then(({ signWebhookPayload }) => {
    const { delivery } = fixture;
    const production = signWebhookPayload(
      delivery.raw_body,
      delivery.timestamp_sec,
      fixture.synthetic_secret,
      fixture.synthetic_previous_secret,
    );
    const local = buildSignatureHeader({
      rawBody: delivery.raw_body,
      secret: fixture.synthetic_secret,
      previousSecret: fixture.synthetic_previous_secret,
      timestampSec: delivery.timestamp_sec,
    });
    if (production !== local) {
      throw new Error(
        `The helper header differs from the production signer: expected ${production} but built ${local}`,
      );
    }
    // The helper must also accept the production header end to end.
    const accepted = verifyArkeBraidDelivery({
      rawBody: Buffer.from(delivery.raw_body, 'utf8'),
      header: production,
      secret: fixture.synthetic_secret,
      previousSecret: null,
      nowSec: delivery.timestamp_sec,
    });
    if (!accepted.ok) {
      throw new Error(
        `The helper rejected the production signer header: ${accepted.reason}`,
      );
    }
  });
}

/**
 * Prove the fixture cannot reach a real service.
 *
 * This is a static assertion over the fixture, not a sandbox: the runner binds
 * no listener and performs no I/O, and the fixture must say so explicitly and
 * must only ever name the reserved synthetic `example.com` domain.
 */
function assertOfflineFixture(fixture) {
  const guarantees = fixture.offline_guarantees;
  if (!Array.isArray(guarantees) || guarantees.length === 0) {
    throw new Error(
      'The fixture must declare offline_guarantees; it must never listen or forward',
    );
  }
  const neverFetch = fixture.never_fetch;
  if (!Array.isArray(neverFetch) || neverFetch.length === 0) {
    throw new Error('The fixture must list every URL it must never fetch');
  }
  for (const url of neverFetch) {
    if (typeof url !== 'string' || !url.startsWith('https://example.com/')) {
      throw new Error(
        `The fixture names a host outside the reserved synthetic domain: ${String(url)}`,
      );
    }
  }
  if (!Array.isArray(fixture.seen_event_ids)) {
    throw new Error('The fixture dedupe set must be an in-memory array');
  }
}

function buildCase(check, fixture) {
  const { delivery } = fixture;
  const validHeader = buildSignatureHeader({
    rawBody: delivery.raw_body,
    secret: fixture.synthetic_secret,
    previousSecret: fixture.synthetic_previous_secret,
    timestampSec: delivery.timestamp_sec,
  });
  const input = {
    rawBody: Buffer.from(delivery.raw_body, 'utf8'),
    header: validHeader,
    secret: fixture.synthetic_secret,
    previousSecret: null,
    nowSec: delivery.timestamp_sec,
    seenEventIds: fixture.seen_event_ids,
  };
  switch (check.mutate) {
    case 'none':
      break;
    case 'body_byte':
      input.rawBody = Buffer.from(
        delivery.raw_body.replace('"number":3', '"number":4'),
        'utf8',
      );
      break;
    case 'stale_timestamp':
      input.nowSec = delivery.timestamp_sec + 3600;
      break;
    case 'wrong_secret':
      input.secret = 'abwh_fixture_only_a_different_wrong_secret_0000000000';
      break;
    case 'previous_secret':
      input.secret = fixture.synthetic_previous_secret;
      input.previousSecret = fixture.synthetic_previous_secret;
      break;
    case 'duplicate_event':
      input.seenEventIds = [fixture.delivery.event_id];
      break;
    case 'malformed_header':
      input.header = `t=${delivery.timestamp_sec},v1=not-a-digest`;
      break;
    case 'short_digest':
      input.header = `t=${delivery.timestamp_sec},v1=${'a'.repeat(32)}`;
      break;
    default:
      throw new Error(`Unknown synthetic mutation: ${check.mutate}`);
  }
  return input;
}

async function main() {
  const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
  assertOfflineFixture(fixture);
  console.log('PASS the fixture stays offline with synthetic hosts only');
  let passed = 1;
  await assertMatchesProductionSigner(fixture);
  console.log('PASS the helper reproduces the production signer header');
  passed += 1;
  for (const check of fixture.checks) {
    const input = buildCase(check, fixture);
    const result = verifyArkeBraidDelivery(input);
    const observed = result.ok ? 'ok' : result.reason;
    if (observed !== check.expect) {
      throw new Error(
        `Synthetic check failed: ${check.name} expected ${check.expect} but observed ${observed}`,
      );
    }
    passed += 1;
    console.log(`PASS ${check.name}`);
  }
  console.log(
    `PASS synthetic signed-ingress checks (${passed} checks, no listener, no send)`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  });
}
