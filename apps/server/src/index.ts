import { buildApp } from './app.js';
import {
  loadConfig,
  loadDatabaseMigrationMode,
  loadDatabaseUrl,
} from './config.js';
import { createDatabase, runMigrations, checkDatabase } from '@arkebraid/db';
import { loadAuthConfig } from './auth/config.js';
import { fileURLToPath } from 'node:url';

const config = loadConfig();
const databaseMigrationMode = loadDatabaseMigrationMode();
const database = createDatabase(loadDatabaseUrl());
const authConfig = loadAuthConfig();
const app = buildApp({
  config,
  auth: { pool: database.pool, config: authConfig },
  web: { root: fileURLToPath(new URL('../public/', import.meta.url)) },
  database: {
    check: () => checkDatabase(database.pool),
    close: () => database.close(),
  },
});
let stopping = false;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'shutdown signal received');
    void app.close().then(
      () => process.exit(0),
      () => {
        app.log.error('Database/server shutdown failed');
        process.exit(1);
      },
    );
  });
}

try {
  if (databaseMigrationMode === 'separate') {
    // Production opt-in: migrations were already run by the dedicated admin
    // identity. This runtime connection must stay read-only, so it verifies
    // the schema/ledger shape instead of performing DDL or ledger writes.
    app.log.info(
      { migrationMode: databaseMigrationMode },
      'Verifying database readiness; migrations are applied separately',
    );
    await checkDatabase(database.pool);
  } else {
    await runMigrations(database.pool, { appliedBy: 'arkebraid-server' });
  }
  if (!stopping) await app.listen({ host: config.host, port: config.port });
} catch {
  app.log.error(
    'Server startup failed; verify configuration, database migrations and the browser build',
  );
  await app
    .close()
    .catch(() => app.log.error('Database/server cleanup failed'));
  process.exitCode = 1;
}
