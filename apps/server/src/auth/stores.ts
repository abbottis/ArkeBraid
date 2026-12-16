import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import type { Database } from '@arkebraid/db';
import type {
  FastifyRateLimitOptions,
  FastifyRateLimitStore,
  FastifyRateLimitStoreCtor,
} from '@fastify/rate-limit';
import type { SessionStore } from '@fastify/session';
import type { Session } from 'fastify';

type Pool = Database['pool'];
type RateLimitResult = { current: number; ttl: number };
type RateLimitCallback = Parameters<FastifyRateLimitStore['incr']>[1];
type ChildOptions = Parameters<FastifyRateLimitStore['child']>[0];

const QUERY_TIMEOUT_MS = 5_000;
const ANONYMOUS_TTL_MS = 10 * 60_000;
const AUTHENTICATED_TTL_MS = 12 * 60 * 60_000;
const AUTH_EXPIRY_BATCH = 1_000;
const METADATA_KEY = '__fastifySessionMetadata';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class MissingSessionError extends Error {
  readonly code = 'ENOENT';

  constructor() {
    super('The session is no longer available');
  }
}

function storageError(): Error & { code: string } {
  return Object.assign(new Error('Authentication storage is unavailable'), {
    code: 'AUTH_STORAGE_UNAVAILABLE',
  });
}

function sessionError(error: unknown): Error {
  return error instanceof MissingSessionError ? error : storageError();
}

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Date) && typeof value !== 'string') {
    throw storageError();
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw storageError();
  return date.toISOString();
}

function milliseconds(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw storageError();
  }
  return value;
}

/** Copy only the cookie data emitted by the maintained session plugin. */
function serializeCookie(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw storageError();
  const source: unknown =
    typeof value.toJSON === 'function' ? value.toJSON() : value;
  if (!isObject(source)) throw storageError();
  const cookie: Record<string, unknown> = {};

  for (const key of ['expires', 'originalExpires']) {
    if (source[key] !== undefined) cookie[key] = timestamp(source[key]);
  }
  for (const key of ['maxAge', 'originalMaxAge']) {
    if (source[key] !== undefined) cookie[key] = milliseconds(source[key]);
  }
  for (const key of ['path', 'domain']) {
    const item = source[key];
    if (item === undefined) continue;
    if (item !== null && typeof item !== 'string') throw storageError();
    cookie[key] = item;
  }
  for (const key of ['httpOnly', 'partitioned', 'signed']) {
    const item = source[key];
    if (item === undefined) continue;
    if (typeof item !== 'boolean') throw storageError();
    cookie[key] = item;
  }
  if (source.secure !== undefined) {
    if (
      source.secure !== null &&
      source.secure !== 'auto' &&
      typeof source.secure !== 'boolean'
    ) {
      throw storageError();
    }
    cookie.secure = source.secure;
  }
  if (source.sameSite !== undefined) {
    if (
      source.sameSite !== null &&
      typeof source.sameSite !== 'boolean' &&
      !['lax', 'strict', 'none'].includes(String(source.sameSite))
    ) {
      throw storageError();
    }
    cookie.sameSite = source.sameSite;
  }
  return cookie;
}

function serializeSession(session: unknown) {
  if (!isObject(session)) throw storageError();
  const cookie = serializeCookie(session.cookie);
  const data: Record<string, unknown> = { cookie };

  if (session._csrf !== undefined) {
    if (typeof session._csrf !== 'string') throw storageError();
    data._csrf = session._csrf;
  }
  const metadata = session[METADATA_KEY];
  if (metadata !== undefined && metadata !== null) {
    if (!isObject(metadata)) throw storageError();
    if (metadata.generation !== undefined && metadata.generation !== null) {
      if (
        typeof metadata.generation !== 'string' ||
        metadata.generation.length === 0
      ) {
        throw storageError();
      }
      data[METADATA_KEY] = { generation: metadata.generation };
    }
  }

  const mfaPending = session.mfaPending;
  if (mfaPending !== undefined && mfaPending !== null) {
    if (
      !isObject(mfaPending) ||
      typeof mfaPending.principalId !== 'string' ||
      !UUID.test(mfaPending.principalId) ||
      typeof mfaPending.workspaceId !== 'string' ||
      !UUID.test(mfaPending.workspaceId) ||
      typeof mfaPending.credentialVersion !== 'number' ||
      !Number.isInteger(mfaPending.credentialVersion) ||
      mfaPending.credentialVersion < 1 ||
      mfaPending.credentialVersion > 2_147_483_647 ||
      typeof mfaPending.expiresAt !== 'number' ||
      !Number.isSafeInteger(mfaPending.expiresAt)
    ) {
      throw storageError();
    }
    data.mfaPending = {
      principalId: mfaPending.principalId,
      workspaceId: mfaPending.workspaceId,
      credentialVersion: mfaPending.credentialVersion,
      expiresAt: mfaPending.expiresAt,
    };
  }

  const oidcPending = session.oidcPending;
  if (oidcPending !== undefined && oidcPending !== null) {
    if (
      !isObject(oidcPending) ||
      typeof oidcPending.state !== 'string' ||
      oidcPending.state.length === 0 ||
      typeof oidcPending.nonce !== 'string' ||
      oidcPending.nonce.length === 0 ||
      typeof oidcPending.codeVerifier !== 'string' ||
      oidcPending.codeVerifier.length === 0 ||
      typeof oidcPending.expiresAt !== 'number' ||
      !Number.isSafeInteger(oidcPending.expiresAt)
    ) {
      throw storageError();
    }
    data.oidcPending = {
      state: oidcPending.state,
      nonce: oidcPending.nonce,
      codeVerifier: oidcPending.codeVerifier,
      expiresAt: oidcPending.expiresAt,
    };
  }

  let principalId: string | null = null;
  let workspaceId: string | null = null;
  let credentialVersion: number | null = null;
  if (
    session.principalId != null ||
    session.workspaceId != null ||
    session.credentialVersion != null
  ) {
    if (
      typeof session.principalId !== 'string' ||
      !UUID.test(session.principalId) ||
      typeof session.workspaceId !== 'string' ||
      !UUID.test(session.workspaceId) ||
      typeof session.credentialVersion !== 'number' ||
      !Number.isInteger(session.credentialVersion) ||
      session.credentialVersion < 1 ||
      session.credentialVersion > 2_147_483_647
    ) {
      throw storageError();
    }
    principalId = session.principalId;
    workspaceId = session.workspaceId;
    credentialVersion = session.credentialVersion;
    Object.assign(data, { principalId, workspaceId, credentialVersion });
  }

  return {
    data,
    principalId,
    workspaceId,
    credentialVersion,
    ttlMs: principalId === null ? ANONYMOUS_TTL_MS : AUTHENTICATED_TTL_MS,
    cookieExpiresAt: timestamp(cookie.expires),
    cookieMaxAgeMs:
      milliseconds(cookie.maxAge) ?? milliseconds(cookie.originalMaxAge),
  };
}

/** PostgreSQL sessions with stable-key hashing and atomic generation fencing. */
export class PostgresSessionStore implements SessionStore {
  private readonly transactionClient = new AsyncLocalStorage<PoolClient>();
  constructor(private readonly pool: Pool) {}

  private executor(): Pick<Pool, 'query'> {
    return this.transactionClient.getStore() ?? this.pool;
  }

  /** Session changes and their mandatory audit record share one connection/commit. */
  async withTransaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '5000ms'");
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      return await this.transactionClient.run(client, async () => {
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
      });
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(
        discard ? new Error('Session transaction cleanup failed') : undefined,
      );
    }
  }

  set(
    sessionStoreId: string,
    session: Session,
    callback: Parameters<SessionStore['set']>[2],
  ): void {
    void this.persist(sessionStoreId, session).then(
      () => callback(),
      (error: unknown) => callback(sessionError(error)),
    );
  }

  get(
    sessionStoreId: string,
    callback: Parameters<SessionStore['get']>[1],
  ): void {
    void this.load(sessionStoreId).then(
      (session) => callback(null, session),
      () => callback(storageError()),
    );
  }

  compareAndSet(
    sessionStoreId: string,
    expectedGeneration: string,
    session: Session,
    callback: Parameters<SessionStore['compareAndSet']>[3],
  ): void {
    if (typeof expectedGeneration !== 'string') {
      callback(new MissingSessionError());
      return;
    }
    void this.persist(sessionStoreId, session, expectedGeneration).then(
      () => callback(),
      (error: unknown) => callback(sessionError(error)),
    );
  }

  destroy(
    sessionStoreId: string,
    callback: Parameters<SessionStore['destroy']>[1],
  ): void {
    void this.revoke(sessionStoreId).then(
      () => callback(),
      () => callback(storageError()),
    );
  }

  private async load(sessionStoreId: string): Promise<Session | null> {
    const query = {
      text: `SELECT data FROM sessions
        WHERE session_hash = $1
          AND revoked_at IS NULL AND expires_at > clock_timestamp()`,
      values: [hash(sessionStoreId)],
      query_timeout: QUERY_TIMEOUT_MS,
    };
    const result = await this.executor().query<{ data: unknown }>(query);
    const row = result.rows[0];
    if (row === undefined) return null;
    // Also strip unexpected fields from legacy rows on their way back to the plugin.
    return serializeSession(row.data).data as unknown as Session;
  }

  private async persist(
    sessionStoreId: string,
    session: Session,
    expectedGeneration?: string,
  ): Promise<void> {
    const serialized = serializeSession(session);
    const values: unknown[] = [
      hash(sessionStoreId),
      serialized.workspaceId,
      serialized.principalId,
      serialized.credentialVersion,
      JSON.stringify(serialized.data),
      serialized.ttlMs,
      serialized.cookieExpiresAt,
      serialized.cookieMaxAgeMs,
    ];

    // Insert-only creation makes a delayed first save unable to resurrect a tombstone.
    let text = `INSERT INTO sessions
      (session_hash, workspace_id, principal_id, credential_version, data,
       created_at, expires_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, statement_timestamp(),
        LEAST(statement_timestamp() + $6::double precision * interval '1 millisecond',
          $7::timestamptz,
          statement_timestamp() + $8::double precision * interval '1 millisecond'))
      ON CONFLICT (session_hash) DO NOTHING
      RETURNING session_hash`;

    if (expectedGeneration !== undefined) {
      values.push(expectedGeneration, sessionStoreId);
      text = `UPDATE sessions SET
          workspace_id = $2, principal_id = $3, credential_version = $4,
          data = $5::jsonb,
          expires_at = LEAST(created_at + $6::double precision * interval '1 millisecond',
            $7::timestamptz,
            statement_timestamp() + $8::double precision * interval '1 millisecond')
        WHERE session_hash = $1
          AND revoked_at IS NULL AND expires_at > clock_timestamp()
          AND created_at + $6::double precision * interval '1 millisecond' > clock_timestamp()
          AND COALESCE(data #>> '{${METADATA_KEY},generation}', $10::text) = $9::text
        RETURNING session_hash`;
    }

    const query = { text, values, query_timeout: QUERY_TIMEOUT_MS };
    const result = await this.executor().query(query);
    if (result.rowCount !== 1) throw new MissingSessionError();
  }

  private async revoke(sessionStoreId: string): Promise<void> {
    // The expiry sweep retains revocation tombstones for at least 24 hours.
    const query = {
      text: `INSERT INTO sessions
        (session_hash, data, created_at, expires_at, revoked_at)
        VALUES ($1, '{}'::jsonb, statement_timestamp(), statement_timestamp(), statement_timestamp())
        ON CONFLICT (session_hash) DO UPDATE SET
          workspace_id = NULL, principal_id = NULL, credential_version = NULL,
          data = '{}'::jsonb,
          expires_at = LEAST(sessions.expires_at, statement_timestamp()),
          revoked_at = COALESCE(sessions.revoked_at, statement_timestamp())`,
      values: [hash(sessionStoreId)],
      query_timeout: QUERY_TIMEOUT_MS,
    };
    await this.executor().query(query);
  }
}

/** Remove one bounded batch per table within a timeout-bounded transaction. */
export async function pruneExpiredAuthRecords(
  client: PoolClient,
): Promise<void> {
  await client.query(
    `DELETE FROM auth_rate_limits WHERE key_hash IN (
       SELECT key_hash FROM auth_rate_limits
       WHERE expires_at <= statement_timestamp()
       ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED
     )`,
    [AUTH_EXPIRY_BATCH],
  );
  await client.query(
    `DELETE FROM sessions WHERE session_hash IN (
       SELECT session_hash FROM sessions
       WHERE expires_at <= statement_timestamp() - interval '24 hours'
         AND (revoked_at IS NULL OR revoked_at <= statement_timestamp() - interval '24 hours')
       ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED
     )`,
    [AUTH_EXPIRY_BATCH],
  );
}

/** Atomically consume a fixed PostgreSQL-clock window without storing a clear key. */
export async function consumeRateLimit(
  pool: Pool,
  key: string,
  timeWindowMs: number,
): Promise<RateLimitResult> {
  try {
    if (
      typeof key !== 'string' ||
      !Number.isSafeInteger(timeWindowMs) ||
      timeWindowMs <= 0 ||
      timeWindowMs > 2_147_483_647
    ) {
      throw storageError();
    }
    const query = {
      text: `INSERT INTO auth_rate_limits (key_hash, hits, expires_at)
        VALUES ($1, 1, statement_timestamp() + $2::double precision * interval '1 millisecond')
        ON CONFLICT (key_hash) DO UPDATE SET
          hits = CASE WHEN auth_rate_limits.expires_at <= statement_timestamp()
            THEN 1 ELSE LEAST(auth_rate_limits.hits::bigint + 1, 2147483647)::integer END,
          expires_at = CASE WHEN auth_rate_limits.expires_at <= statement_timestamp()
            THEN EXCLUDED.expires_at ELSE auth_rate_limits.expires_at END
        RETURNING hits AS current,
          GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - clock_timestamp())) * 1000))::integer AS ttl`,
      values: [hash(key), timeWindowMs],
      query_timeout: QUERY_TIMEOUT_MS,
    };
    const result = await pool.query<RateLimitResult>(query);
    const row = result.rows[0];
    if (
      row === undefined ||
      !Number.isSafeInteger(row.current) ||
      row.current < 1 ||
      !Number.isSafeInteger(row.ttl) ||
      row.ttl < 0
    ) {
      throw storageError();
    }
    return row;
  } catch {
    throw storageError();
  }
}

/** A plugin-compatible constructor; every route receives its own durable scope. */
export function createRateLimitStore(
  pool: Pool,
  namespace: string,
): FastifyRateLimitStoreCtor {
  return class PostgresRateLimitStore implements FastifyRateLimitStore {
    constructor(
      options: FastifyRateLimitOptions,
      private readonly scope = 'global',
    ) {
      // Per-call timeWindow is authoritative; never mutate the plugin's options.
      void options;
    }

    incr(
      key: string,
      callback: RateLimitCallback,
      timeWindow: number,
      max: number,
    ): void {
      void max;
      void consumeRateLimit(
        pool,
        JSON.stringify(['plugin', namespace, this.scope, key]),
        timeWindow,
      ).then(
        (result) => callback(null, result),
        () => callback(storageError()),
      );
    }

    child(routeOptions: ChildOptions): FastifyRateLimitStore {
      // Current runtime nests routeInfo even though its public type is RouteOptions.
      const options = routeOptions as unknown as Record<string, unknown>;
      const route = isObject(options.routeInfo) ? options.routeInfo : options;
      const methods = Array.isArray(route.method)
        ? [...route.method].sort()
        : route.method;
      const url = route.url ?? route.path;
      if (
        (typeof methods !== 'string' &&
          !(
            Array.isArray(methods) &&
            methods.every((item) => typeof item === 'string')
          )) ||
        typeof url !== 'string'
      ) {
        throw storageError();
      }
      return new PostgresRateLimitStore(
        routeOptions,
        JSON.stringify([this.scope, methods, url]),
      );
    }
  };
}
