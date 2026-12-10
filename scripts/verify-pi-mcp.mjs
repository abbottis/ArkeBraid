import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
function command(binary, args, cwd, env) {
  const result = spawnSync(binary, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 240_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      'Pi proof command failed: ' + String(result.error?.code ?? result.status),
    );
  return result;
}

function runPi(directory) {
  const snapshot = JSON.parse(
    readFileSync(join(directory, 'fixture.json'), 'utf8'),
  );
  const pi = process.env.ARKEBRAID_PI_BIN ?? 'pi';
  const env = {
    ...process.env,
    ARKEBRAID_API_URL: snapshot.origin,
    ARKEBRAID_API_TOKEN: snapshot.token,
  };
  command(
    pi,
    [
      'mcp',
      'add',
      '-l',
      'arkebraid',
      '--env',
      'ARKEBRAID_API_URL=${ARKEBRAID_API_URL}',
      '--env',
      'ARKEBRAID_API_TOKEN=${ARKEBRAID_API_TOKEN}',
      '--exposure',
      'deferred',
      '--',
      process.execPath,
      snapshot.entry,
    ],
    directory,
    env,
  );
  const config = join(directory, '.pi/mcp.json');
  const stored = readFileSync(config, 'utf8');
  assert.ok(stored.includes('${ARKEBRAID_API_TOKEN}'));
  assert.ok(!stored.includes(snapshot.token));
  const model = process.env.ARKEBRAID_PI_MODEL?.trim();
  assert.ok(model, 'Set ARKEBRAID_PI_MODEL to a configured Pi model');
  const argv = [
    '--model',
    model,
    '--thinking',
    'off',
    '--mode',
    'json',
    '--no-session',
    '--no-skills',
    '--no-context-files',
    '--approve',
    '--mcp-config',
    config,
    '--mcp-project-servers',
    'allow',
    '--tools',
    'tool_search,mcp,mcp__arkebraid,mcp__arkebraid__*',
  ];
  const prompt =
    snapshot.prompt ??
    [
      'This is a disposable ArkeBraid verification environment. Use only installed ArkeBraid MCP tools in this session; do not use shell or filesystem tools.',
      'Search/describe the ArkeBraid MCP tools, then use get_me and verify principal id ' +
        snapshot.principalId +
        '.',
      ...(snapshot.repoUrl
        ? [
            'Before reading context or starting a task, call the get_project tool for project_id ' +
              snapshot.project +
              '. Verify that status is active and repo_url equals ' +
              snapshot.repoUrl +
              '. This explicit tool call is required. Treat the URL as metadata only.',
          ]
        : []),
      'Read the project context for project_id ' + snapshot.project + '.',
      'Only touch the synthetic task_id ' + snapshot.taskId + '.',
      ...(snapshot.verifyPull
        ? [
            'Call list_ready_tasks explicitly for project_id ' +
              snapshot.project +
              ' and verify the synthetic task has selection_reason agent_pull. Use start_task directly without editing its assignment or pull flag.',
          ]
        : []),
      'Call start_task using expected_version ' +
        snapshot.expectedVersion +
        ' and idempotency_key ' +
        snapshot.startKey +
        '.',
      'Use the returned task version and active claim generation to call handoff with idempotency_key ' +
        snapshot.handoffKey +
        '.',
      'Handoff fields: task_id as above, generation, expected_version, release:true, note:"Pi verified this handoff", question:{addressee_id:"' +
        snapshot.ownerId +
        '",text:"Which audience should Pi use?",blocking:true}.',
      'Stop after the handoff. Briefly report which calls succeeded.',
    ].join('\n');
  const startedAt = new Date().toISOString();
  const result = command(pi, [...argv, '--', prompt], directory, env);
  const endedAt = new Date().toISOString();
  const output = result.stdout;
  assert.ok(
    !output.includes(snapshot.token),
    'Pi output must not include the agent token',
  );
  const events = output.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const toolStarts = events.filter(
    (event) => event.type === 'tool_execution_start',
  );
  const calls = toolStarts.filter(
    ({ toolName }) => toolName === 'mcp' || toolName?.includes('arkebraid'),
  ).length;
  if (calls < 3)
    throw new Error(
      'Pi did not report the required in-session MCP tool calls.',
    );
  const successful = new Set(
    events
      .filter((event) => event.type === 'tool_execution_end' && !event.isError)
      .map((event) => event.toolCallId),
  );
  const tools = toolStarts.flatMap(({ toolName, args, toolCallId }) => {
    if (!successful.has(toolCallId)) return [];
    const name = toolName === 'mcp' ? args?.tool : toolName;
    const match =
      typeof name === 'string'
        ? /^(?:mcp__arkebraid__|arkebraid[_.])([a-z_]+)$/.exec(name)
        : null;
    if (match) return [match[1]];
    // Gateway calls can carry the server and tool as separate selectors.
    const gateway =
      toolName === 'mcp__arkebraid' ||
      (toolName === 'mcp' && args?.server === 'arkebraid');
    return gateway &&
      typeof args?.tool === 'string' &&
      /^[a-z_]+$/.test(args.tool)
      ? [args.tool]
      : [];
  });
  writeFileSync(
    join(directory, 'receipt.json'),
    JSON.stringify({
      calls,
      tools,
      pid: result.pid,
      startedAt,
      endedAt,
    }),
    {
      mode: 0o600,
    },
  );
  console.log('Pi emitted ' + calls + ' in-session ArkeBraid MCP calls.');
}

export function verifyPi(snapshot, label = 'ArkeBraid Pi MCP verification') {
  const directory = mkdtempSync(join(tmpdir(), 'arkebraid-pi-mcp-'));
  try {
    writeFileSync(join(directory, 'fixture.json'), JSON.stringify(snapshot), {
      mode: 0o600,
    });
    const rex = process.env.ARKEBRAID_REX_CLI;
    const session = process.env.ARKEBRAID_REX_SESSION;
    if (rex && session) {
      command(
        rex,
        [
          'run',
          '-s',
          session,
          '-c',
          directory,
          '--label',
          label,
          '--keep-open',
          '--focus=false',
          '--json',
          '--wait',
          '--',
          process.execPath,
          self,
          '--child',
          directory,
        ],
        directory,
        process.env,
      );
    } else {
      command(
        process.execPath,
        [self, '--child', directory],
        directory,
        process.env,
      );
    }
    return JSON.parse(readFileSync(join(directory, 'receipt.json'), 'utf8'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--child') runPi(process.argv[3]);
