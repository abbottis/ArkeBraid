import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Pool } from 'pg';
import {
  memberships,
  preferences,
  principals,
  projectAccess,
  projects,
  workspaces,
  authAccounts,
  sessions,
  authRateLimits,
  activityLog,
  tasks,
  claims,
  comments,
  taskCompletions,
  idempotencyRecords,
  questions,
  answerRevisions,
  questionEvents,
  taskProgress,
  notifications,
  notificationChannels,
  notificationDeliveries,
} from './schema.js';

export interface Database {
  readonly pool: Pool;
  readonly orm: NodePgDatabase<typeof schema>;
  close(): Promise<void>;
}

const schema = {
  workspaces,
  principals,
  memberships,
  preferences,
  projects,
  projectAccess,
  authAccounts,
  sessions,
  authRateLimits,
  activityLog,
  tasks,
  claims,
  comments,
  taskCompletions,
  idempotencyRecords,
  questions,
  answerRevisions,
  questionEvents,
  taskProgress,
  notifications,
  notificationChannels,
  notificationDeliveries,
} as const;

const POSTGRES_PROTOCOLS = new Set(['postgres:', 'postgresql:']);

/**
 * Create the bounded PostgreSQL pool and Drizzle ORM used by the application.
 *
 * Validation errors are deliberately generic: they never include the supplied
 * connection string or any credential component.
 */
export function createDatabase(connectionString: string): Database {
  if (typeof connectionString !== 'string' || connectionString.trim() === '') {
    throw new Error('DATABASE_URL must be a PostgreSQL connection string');
  }

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error(
      'DATABASE_URL must be a valid PostgreSQL connection string',
    );
  }

  if (!POSTGRES_PROTOCOLS.has(url.protocol) || url.hostname === '') {
    throw new Error('DATABASE_URL must be a PostgreSQL URL with a host');
  }
  if (url.pathname.length <= 1) {
    throw new Error('DATABASE_URL must include a database name');
  }

  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    allowExitOnIdle: false,
  });

  // An idle client can emit an error after a connection is lost. Keep the
  // process alive and log only a generic message; never log the pool config.
  pool.on('error', () => {
    process.stderr.write(
      '[arkebraid-db] database pool error; the idle client will be replaced\n',
    );
  });

  const orm = drizzle(pool, { schema });
  let closed = false;

  return {
    pool,
    orm,
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      await pool.end();
    },
  };
}
