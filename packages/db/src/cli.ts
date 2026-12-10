import { bootstrapOwner } from './bootstrap.js';
import { createDatabase, type Database } from './client.js';
import { runMigrations } from './migrate.js';

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function writeError(code: string, message: string): void {
  process.stderr.write(`${JSON.stringify({ error: code, message })}\n`);
}

function readRequiredEnv(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    writeError(
      'invalid_arguments',
      `Environment variable ${name} must be a nonblank string.`,
    );
    return undefined;
  }
  return value.trim();
}

async function closeDatabase(database: Database): Promise<void> {
  try {
    await database.close();
  } catch {
    // Closing is best-effort after a failed operation; the original failure is
    // the one reported to the operator.
  }
}

async function runMigrate(): Promise<number> {
  const connectionString = readRequiredEnv('DATABASE_URL');
  if (connectionString === undefined) {
    return 1;
  }

  let database: Database;
  try {
    database = createDatabase(connectionString);
  } catch {
    writeError(
      'database_operation_failed',
      'The database connection configuration is invalid.',
    );
    return 1;
  }

  try {
    const result = await runMigrations(database.pool, {
      appliedBy: 'cli-migrate',
    });
    writeJson({ applied: result.applied, total: result.total });
    return 0;
  } catch {
    writeError('database_operation_failed', 'The database migration failed.');
    return 1;
  } finally {
    await closeDatabase(database);
  }
}

async function runSeed(): Promise<number> {
  const connectionString = readRequiredEnv('DATABASE_URL');
  const workspaceName = readRequiredEnv('BOOTSTRAP_WORKSPACE_NAME');
  const ownerName = readRequiredEnv('BOOTSTRAP_OWNER_NAME');
  if (
    connectionString === undefined ||
    workspaceName === undefined ||
    ownerName === undefined
  ) {
    return 1;
  }

  let database: Database;
  try {
    database = createDatabase(connectionString);
  } catch {
    writeError(
      'database_operation_failed',
      'The database connection configuration is invalid.',
    );
    return 1;
  }

  try {
    const result = await bootstrapOwner(database.pool, {
      workspaceName,
      ownerDisplayName: ownerName,
    });
    writeJson({
      workspaceId: result.workspaceId,
      ownerId: result.ownerId,
    });
    return 0;
  } catch {
    writeError('database_operation_failed', 'The owner bootstrap failed.');
    return 1;
  } finally {
    await closeDatabase(database);
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    writeError('invalid_arguments', 'Usage: arkebraid-db <migrate|seed>');
    return 1;
  }

  const command = args[0];
  if (command === 'migrate') {
    return runMigrate();
  }
  if (command === 'seed') {
    return runSeed();
  }

  writeError('invalid_arguments', 'Unsupported command.');
  return 1;
}

try {
  process.exitCode = await main();
} catch {
  writeError('unexpected_error', 'The database CLI failed.');
  process.exitCode = 1;
}
