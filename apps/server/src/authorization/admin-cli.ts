import { pathToFileURL } from 'node:url';
import { createDatabase, type Database } from '@arkebraid/db';
import { revokeProjectAccess, setProjectAccess } from '@arkebraid/domain';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AccessCliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const defaultIo: AccessCliIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

type ParsedArguments =
  | {
      readonly ok: true;
      readonly command: 'grant-project';
      readonly databaseUrl: string;
      readonly projectId: string;
      readonly agentId: string;
      readonly level: 'read' | 'write';
      readonly pullEnabled: boolean;
    }
  | {
      readonly ok: true;
      readonly command: 'revoke-project';
      readonly databaseUrl: string;
      readonly projectId: string;
      readonly agentId: string;
    }
  | { readonly ok: false };

function parseUuid(value: string | undefined): string | undefined {
  if (value === undefined || !UUID_PATTERN.test(value)) {
    return undefined;
  }
  return value;
}

function parsePullEnabled(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return false;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return undefined;
}

/**
 * Validate every argument before a database connection is opened. The result
 * carries no raw environment text, so a rejected call can never echo it.
 */
export function parseAccessCliArguments(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): ParsedArguments {
  const command = argv[2];
  if (
    (command !== 'grant-project' && command !== 'revoke-project') ||
    argv.length > 3
  ) {
    return { ok: false };
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    return { ok: false };
  }

  const projectId = parseUuid(env.PROJECT_ID);
  if (projectId === undefined) {
    return { ok: false };
  }
  const agentId = parseUuid(env.AGENT_ID);
  if (agentId === undefined) {
    return { ok: false };
  }

  const pullEnabled = parsePullEnabled(env.PROJECT_PULL_ENABLED);
  if (pullEnabled === undefined) {
    return { ok: false };
  }

  if (command === 'grant-project') {
    const level = env.PROJECT_ACCESS_LEVEL;
    if (level !== 'read' && level !== 'write') {
      return { ok: false };
    }
    if (level === 'read' && pullEnabled) {
      return { ok: false };
    }
    return {
      ok: true,
      command,
      databaseUrl,
      projectId,
      agentId,
      level,
      pullEnabled,
    };
  }

  return { ok: true, command, databaseUrl, projectId, agentId };
}

/**
 * Trusted local project-access administration. Exactly two commands are
 * accepted; all environment values are validated before the pool is created,
 * and the pool is always closed. Failures are reported generically.
 */
export async function runAccessCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: AccessCliIo = defaultIo,
): Promise<number> {
  const args = parseAccessCliArguments(argv, env);
  if (!args.ok) {
    io.stderr(`${JSON.stringify({ ok: false, error: 'invalid_arguments' })}\n`);
    return 1;
  }

  let database: Database | undefined;
  let changed: boolean | undefined;
  try {
    database = createDatabase(args.databaseUrl);
    if (args.command === 'grant-project') {
      const result = await setProjectAccess(database.pool, {
        projectId: args.projectId,
        principalId: args.agentId,
        level: args.level,
        pullEnabled: args.pullEnabled,
      });
      changed = result.changed;
    } else {
      const result = await revokeProjectAccess(database.pool, {
        projectId: args.projectId,
        principalId: args.agentId,
      });
      changed = result.changed;
    }
  } catch {
    changed = undefined;
  } finally {
    if (database !== undefined) {
      try {
        await database.close();
      } catch {
        // A failed close must not turn a completed operation into success.
        changed = undefined;
      }
    }
  }

  if (changed === undefined) {
    io.stderr(`${JSON.stringify({ ok: false, error: 'operation_failed' })}\n`);
    return 1;
  }

  io.stdout(`${JSON.stringify({ ok: true, changed })}\n`);
  return 0;
}

const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  // Project access is environment-driven; standard input is never read.
  process.exitCode = await runAccessCli(process.argv, process.env);
}
