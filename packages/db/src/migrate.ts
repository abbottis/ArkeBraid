import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Pool,
  PoolClient,
  QueryConfig,
  QueryResult,
  QueryResultRow,
} from 'pg';

export interface MigrationManifestEntry {
  readonly idx: number;
  readonly tag: string;
  readonly checksum: string;
  readonly path: string;
  readonly sql: string;
}

export interface MigrationManifest {
  readonly directory: string;
  readonly entries: readonly MigrationManifestEntry[];
}

export interface RunMigrationsOptions {
  readonly migrationsDirectory?: string;
  readonly appliedBy?: string;
}

export interface RunMigrationsResult {
  readonly applied: number;
  readonly total: number;
}

export interface CheckDatabaseOptions {
  readonly migrationsDirectory?: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

const DEFAULT_MIGRATIONS_URL = new URL('../migrations/', import.meta.url);
const JOURNAL_RELATIVE_PATH = join('meta', '_journal.json');
const TAG_PATTERN = /^\d{4}_[A-Za-z0-9_]+$/;
const MIGRATION_LOCK_TIMEOUT_MS = 30_000;
const MIGRATION_STATEMENT_TIMEOUT_MS = 120_000;
const HEALTH_LOCK_TIMEOUT_MS = 2_000;
const HEALTH_STATEMENT_TIMEOUT_MS = 2_000;
const HEALTH_QUERY_TIMEOUT_MS = 2_000;
const MIGRATION_LOCK_KEY_1 = 0x4152; // 'AR'
const MIGRATION_LOCK_KEY_2 = 0x4b42; // 'KB'
const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

interface AppliedMigrationRow {
  idx: number;
  tag: string;
  checksum: string;
}

interface LedgerColumnRow {
  column_name: string;
  data_type: string;
}

async function queryWithTimeout<T extends QueryResultRow>(
  client: PoolClient,
  text: string,
  values?: QueryConfig['values'],
  queryTimeoutMs?: number,
): Promise<QueryResult<T>> {
  if (queryTimeoutMs === undefined) {
    return client.query<T>(text, values);
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race<QueryResult<T>>([
      client.query<T>(text, values),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('database query timed out')),
          queryTimeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function resolveMigrationsDirectory(directory?: string): string {
  if (directory === undefined) {
    return fileURLToPath(DEFAULT_MIGRATIONS_URL);
  }
  return resolve(directory);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonFile(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new MigrationError(`migration journal not found at ${path}`);
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MigrationError('migration journal is not valid JSON');
  }
}

async function readSqlFile(
  path: string,
): Promise<{ sql: string; checksum: string }> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new MigrationError(`migration SQL file not found: ${path}`);
  }

  try {
    const stats = await lstat(path);
    if (!stats.isFile()) {
      throw new MigrationError(
        `migration SQL path is not a regular file: ${path}`,
      );
    }
  } catch (error) {
    if (error instanceof MigrationError) {
      throw error;
    }
    throw new MigrationError(`migration SQL path is not readable: ${path}`);
  }

  return {
    sql: bytes.toString('utf8'),
    checksum: createHash('sha256').update(bytes).digest('hex'),
  };
}

/**
 * Load and validate the Drizzle migration manifest and its SQL files.
 *
 * The journal must be contiguous and ordered, tags must be safe file names,
 * every manifest SQL file must exist as a regular file, and no extra SQL file
 * may be present. Checksums are SHA-256 over the exact SQL bytes.
 */
export async function loadMigrationManifest(
  directory?: string,
): Promise<MigrationManifest> {
  const migrationsDirectory = resolveMigrationsDirectory(directory);
  const journalPath = join(migrationsDirectory, JOURNAL_RELATIVE_PATH);
  const journal = await readJsonFile(journalPath);

  if (!isRecord(journal)) {
    throw new MigrationError('migration journal must be a JSON object');
  }
  if (journal['dialect'] !== 'postgresql') {
    throw new MigrationError(
      'migration journal must use the postgresql dialect',
    );
  }
  if (journal['version'] !== '7') {
    throw new MigrationError('migration journal version must be 7');
  }

  const journalEntries = journal['entries'];
  if (!Array.isArray(journalEntries)) {
    throw new MigrationError('migration journal must contain an entries array');
  }
  if (journalEntries.length === 0) {
    throw new MigrationError(
      'migration manifest must contain at least one migration',
    );
  }

  const tags = new Set<string>();
  const entries: MigrationManifestEntry[] = [];

  for (let index = 0; index < journalEntries.length; index += 1) {
    const journalEntry = journalEntries[index];
    if (!isRecord(journalEntry)) {
      throw new MigrationError(
        `migration journal entry ${index} is not an object`,
      );
    }

    const idx = journalEntry['idx'];
    const tag = journalEntry['tag'];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx !== index) {
      throw new MigrationError(
        `migration journal idx must be contiguous and start at 0 (entry ${index})`,
      );
    }
    if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
      throw new MigrationError(
        `migration journal tag is invalid (entry ${index})`,
      );
    }
    const tagIndex = Number.parseInt(tag.slice(0, 4), 10);
    if (tagIndex !== idx) {
      throw new MigrationError(
        `migration tag ${tag} does not match journal idx ${idx}`,
      );
    }
    if (tags.has(tag)) {
      throw new MigrationError(`migration journal tag is duplicated: ${tag}`);
    }
    tags.add(tag);

    const path = join(migrationsDirectory, `${tag}.sql`);
    const { sql, checksum } = await readSqlFile(path);
    entries.push({ idx, tag, checksum, path, sql });
  }

  const files = await readdir(migrationsDirectory);
  const sqlFiles = files.filter((file) => file.endsWith('.sql'));
  const expectedFiles = new Set(entries.map((entry) => `${entry.tag}.sql`));
  const extraSqlFiles = sqlFiles.filter((file) => !expectedFiles.has(file));
  if (extraSqlFiles.length > 0) {
    throw new MigrationError(
      `unexpected SQL migration files: ${extraSqlFiles.sort().join(', ')}`,
    );
  }

  return { directory: migrationsDirectory, entries };
}

async function readAppVersion(): Promise<string> {
  try {
    const packageUrl = new URL('../package.json', import.meta.url);
    const text = await readFile(packageUrl, 'utf8');
    const parsed = JSON.parse(text) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // The application version is metadata only; fall back to a safe value.
  }
  return '0.0.0';
}

async function assertLedgerShape(
  client: PoolClient,
  queryTimeoutMs?: number,
): Promise<void> {
  const result = await queryWithTimeout<LedgerColumnRow>(
    client,
    `SELECT column_name, data_type
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'arkebraid_migrations'`,
    undefined,
    queryTimeoutMs,
  );

  const columns = new Map(
    result.rows.map((row) => [row.column_name, row.data_type]),
  );
  const expected: ReadonlyArray<readonly [string, string]> = [
    ['idx', 'integer'],
    ['tag', 'text'],
    ['checksum', 'text'],
    ['applied_at', 'timestamp with time zone'],
    ['applied_by', 'text'],
    ['app_version', 'text'],
  ];

  for (const [name, dataType] of expected) {
    const actual = columns.get(name);
    if (actual === undefined) {
      throw new MigrationError(`migration ledger is missing column: ${name}`);
    }
    if (actual !== dataType) {
      throw new MigrationError(
        `migration ledger column ${name} has unexpected type ${actual}`,
      );
    }
  }
}

async function ensureLedger(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.arkebraid_migrations (
      idx integer PRIMARY KEY,
      tag text NOT NULL UNIQUE,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now(),
      applied_by text NOT NULL,
      app_version text
    )
  `);
  await assertLedgerShape(client);
}

async function readAppliedMigrations(
  client: PoolClient,
  queryTimeoutMs?: number,
): Promise<readonly AppliedMigrationRow[]> {
  const result = await queryWithTimeout<AppliedMigrationRow>(
    client,
    `SELECT idx, tag, checksum
       FROM public.arkebraid_migrations
      ORDER BY idx ASC`,
    undefined,
    queryTimeoutMs,
  );
  return result.rows;
}

function pendingMigrations(
  manifest: MigrationManifest,
  applied: readonly AppliedMigrationRow[],
): readonly MigrationManifestEntry[] {
  if (applied.length > manifest.entries.length) {
    throw new MigrationError(
      'migration ledger contains migrations not present in the manifest',
    );
  }

  for (let index = 0; index < applied.length; index += 1) {
    const row = applied[index];
    const entry = manifest.entries[index];
    if (
      row === undefined ||
      entry === undefined ||
      row.idx !== entry.idx ||
      row.tag !== entry.tag ||
      row.checksum !== entry.checksum
    ) {
      throw new MigrationError(`migration ledger mismatch at index ${index}`);
    }
  }

  return manifest.entries.slice(applied.length);
}

async function executeMigrationSql(
  client: PoolClient,
  sql: string,
): Promise<void> {
  const statements = sql
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

  if (statements.length === 0) {
    throw new MigrationError('migration SQL file is empty');
  }

  for (const statement of statements) {
    await client.query(statement);
  }
}

/**
 * Apply all pending migrations in one locked transaction.
 *
 * The global transaction advisory lock is acquired before the ledger is
 * created or read, making concurrent first startups serialise. Applied rows
 * must be an exact ordered prefix of the manifest with matching SHA-256
 * checksums; drift, removal, unknown migrations and downgrades are rejected.
 */
export async function runMigrations(
  pool: Pool,
  options: RunMigrationsOptions = {},
): Promise<RunMigrationsResult> {
  const manifest = await loadMigrationManifest(options.migrationsDirectory);
  const appliedBy = options.appliedBy ?? 'arkebraid-db';
  const appVersion = await readAppVersion();

  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    await client.query(
      `SET LOCAL lock_timeout = '${MIGRATION_LOCK_TIMEOUT_MS}'`,
    );
    await client.query(
      `SET LOCAL statement_timeout = '${MIGRATION_STATEMENT_TIMEOUT_MS}'`,
    );
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      MIGRATION_LOCK_KEY_1,
      MIGRATION_LOCK_KEY_2,
    ]);

    await ensureLedger(client);
    const applied = await readAppliedMigrations(client);
    const pending = pendingMigrations(manifest, applied);

    for (const entry of pending) {
      await executeMigrationSql(client, entry.sql);
      await client.query(
        `INSERT INTO public.arkebraid_migrations
           (idx, tag, checksum, applied_by, app_version)
         VALUES ($1, $2, $3, $4, $5)`,
        [entry.idx, entry.tag, entry.checksum, appliedBy, appVersion],
      );
    }

    await client.query('COMMIT');
    return { applied: pending.length, total: manifest.entries.length };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // A failed rollback leaves the transaction state uncertain; mark the
      // client for destruction instead of returning it to the pool.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(
      discardClient
        ? new Error('failed to roll back migration transaction')
        : undefined,
    );
  }
}

/**
 * Verify connectivity and that the ledger exactly matches the full manifest.
 *
 * This never applies migrations. It throws on connectivity failure, a missing
 * or malformed ledger, pending migrations, drift, unknown migrations or
 * checksum mismatch.
 */
export async function checkDatabase(
  pool: Pool,
  options: CheckDatabaseOptions = {},
): Promise<void> {
  const manifest = await loadMigrationManifest(options.migrationsDirectory);

  const client = await pool.connect();
  let discardClient = false;
  try {
    await queryWithTimeout(client, 'BEGIN', undefined, HEALTH_QUERY_TIMEOUT_MS);
    await queryWithTimeout(
      client,
      `SET LOCAL lock_timeout = '${HEALTH_LOCK_TIMEOUT_MS}'`,
      undefined,
      HEALTH_QUERY_TIMEOUT_MS,
    );
    await queryWithTimeout(
      client,
      `SET LOCAL statement_timeout = '${HEALTH_STATEMENT_TIMEOUT_MS}'`,
      undefined,
      HEALTH_QUERY_TIMEOUT_MS,
    );
    await queryWithTimeout(
      client,
      'SELECT 1',
      undefined,
      HEALTH_QUERY_TIMEOUT_MS,
    );
    await queryWithTimeout(
      client,
      'SELECT pg_advisory_xact_lock($1, $2)',
      [MIGRATION_LOCK_KEY_1, MIGRATION_LOCK_KEY_2],
      HEALTH_QUERY_TIMEOUT_MS,
    );

    const table = await queryWithTimeout<{ table_name: string }>(
      client,
      `SELECT to_regclass('public.arkebraid_migrations')::text AS table_name`,
      undefined,
      HEALTH_QUERY_TIMEOUT_MS,
    );
    if (table.rows[0]?.table_name == null) {
      throw new MigrationError('migration ledger is missing');
    }

    await assertLedgerShape(client, HEALTH_QUERY_TIMEOUT_MS);
    const applied = await readAppliedMigrations(
      client,
      HEALTH_QUERY_TIMEOUT_MS,
    );

    if (applied.length !== manifest.entries.length) {
      throw new MigrationError(
        `database has ${applied.length} of ${manifest.entries.length} migrations applied`,
      );
    }

    for (let index = 0; index < applied.length; index += 1) {
      const row = applied[index];
      const entry = manifest.entries[index];
      if (
        row === undefined ||
        entry === undefined ||
        row.idx !== entry.idx ||
        row.tag !== entry.tag ||
        row.checksum !== entry.checksum
      ) {
        throw new MigrationError(`migration ledger mismatch at index ${index}`);
      }
    }

    await queryWithTimeout(
      client,
      'COMMIT',
      undefined,
      HEALTH_QUERY_TIMEOUT_MS,
    );
  } catch (error) {
    try {
      await queryWithTimeout(
        client,
        'ROLLBACK',
        undefined,
        HEALTH_QUERY_TIMEOUT_MS,
      );
    } catch {
      // A failed rollback leaves the transaction state uncertain; mark the
      // client for destruction instead of returning it to the pool.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(
      discardClient
        ? new Error('failed to roll back health check transaction')
        : undefined,
    );
  }
}
