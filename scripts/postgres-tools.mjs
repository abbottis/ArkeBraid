import { spawnSync } from 'node:child_process';
import {
  closeSync,
  fsyncSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

function validateContainer(container) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container ?? '')) {
    throw new Error(
      'An explicit valid PostgreSQL container ID or name is required',
    );
  }
}

function execPostgres(
  container,
  command,
  args = [],
  input = 'ignore',
  output = 'pipe',
) {
  return spawnSync(
    'docker',
    [
      'exec',
      ...(input === 'ignore' ? [] : ['-i']),
      container,
      'sh',
      '-c',
      'export PGPASSWORD="$POSTGRES_PASSWORD"; ' + command,
      '--',
      ...args,
    ],
    {
      stdio: [input, output, 'pipe'],
      timeout: 300_000,
    },
  );
}

export function backupDatabase({ container, outputFile }) {
  validateContainer(container);
  if (!outputFile)
    throw new Error('An explicit backup output path is required');
  const destination = resolve(outputFile);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.partial-${randomBytes(6).toString('hex')}`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    const result = execPostgres(
      container,
      'exec pg_dump --format=custom --no-password --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"',
      [],
      'ignore',
      fd,
    );
    if (result.error || result.status !== 0 || fstatSync(fd).size === 0) {
      throw new Error('pg_dump failed; no complete archive was published');
    }
    fsyncSync(fd);
    // A hard link publishes atomically without overwriting an existing archive.
    linkSync(temporary, destination);
    return { outputFile: destination };
  } finally {
    closeSync(fd);
    unlinkSync(temporary);
  }
}

export function restoreDatabase({ container, inputFile, databaseName }) {
  validateContainer(container);
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(databaseName ?? '')) {
    throw new Error(
      'An explicit new database name (lowercase letters, digits, underscores) is required',
    );
  }
  if (!inputFile)
    throw new Error('An explicit custom-format archive path is required');
  const fd = openSync(resolve(inputFile), 'r');
  let created = false;
  let restored = false;
  let failure;
  try {
    const header = Buffer.alloc(5);
    readSync(fd, header, 0, 5, 0);
    if (header.toString() !== 'PGDMP')
      throw new Error('Expected a pg_dump custom-format archive');
    const create = execPostgres(
      container,
      'exec createdb --no-password --username="$POSTGRES_USER" --template=template0 "$1"',
      [databaseName],
    );
    if (create.error || create.status !== 0)
      throw new Error(
        'Restore destination already exists or cannot be created; nothing was overwritten',
      );
    created = true;
    const restore = execPostgres(
      container,
      'exec pg_restore --single-transaction --exit-on-error --no-owner --no-acl --no-password --username="$POSTGRES_USER" --dbname="$1"',
      [databaseName],
      fd,
    );
    if (restore.error || restore.status !== 0)
      throw new Error(
        'pg_restore failed; the new restore database will be removed',
      );
    restored = true;
  } catch (error) {
    failure = error;
  } finally {
    closeSync(fd);
    if (created && !restored) {
      const cleanup = execPostgres(
        container,
        'exec dropdb --no-password --username="$POSTGRES_USER" "$1"',
        [databaseName],
      );
      if (cleanup.error || cleanup.status !== 0)
        failure = new Error(
          'Restore failed; cleanup of the newly created database also failed',
        );
    }
  }
  if (failure) throw failure;
  return { databaseName };
}

export function readArguments(argv, allowed) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!allowed.includes(key) || !value || Object.hasOwn(result, key)) {
      throw new Error(`Expected argument pairs: ${allowed.join(', ')}`);
    }
    result[key] = value;
  }
  return result;
}
