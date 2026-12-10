// Disposable P6.2 verification server entry. It runs the real buildApp and API
// routes without the browser build, so the context checks do not depend on the
// web bundle. Not part of the shipped server entry.
import { buildApp } from '../apps/server/dist/app.js';
import {
  loadConfig,
  loadDatabaseMigrationMode,
  loadDatabaseUrl,
} from '../apps/server/dist/config.js';
import {
  createDatabase,
  runMigrations,
  checkDatabase,
} from '../packages/db/dist/index.js';
import { loadAuthConfig } from '../apps/server/dist/auth/config.js';

const config = loadConfig();
const databaseMigrationMode = loadDatabaseMigrationMode();
const database = createDatabase(loadDatabaseUrl());
const authConfig = loadAuthConfig();
const app = buildApp({
  config,
  auth: { pool: database.pool, config: authConfig },
  database: {
    check: () => checkDatabase(database.pool),
    close: () => database.close(),
  },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

try {
  if (databaseMigrationMode === 'separate') {
    await checkDatabase(database.pool);
  } else {
    await runMigrations(database.pool, { appliedBy: 'p6.2-context-server' });
  }
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error, 'context verification server startup failed');
  await app.close().catch(() => undefined);
  process.exitCode = 1;
}
