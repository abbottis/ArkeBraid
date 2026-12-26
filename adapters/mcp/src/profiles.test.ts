import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, type ApiClient } from './client.js';
import {
  CORE_MCP_TOOLS,
  MCP_PROFILE_TOOLS,
  mcpProfileNames,
  readMcpProfile,
  type McpProfile,
} from './profiles.js';
import { registerArkeBraidResources, registerArkeBraidTools } from './tools.js';

const api = { request: vi.fn() } as unknown as Pick<ApiClient, 'request'>;
const disposables: (Client | McpServer)[] = [];

async function start(profile?: McpProfile) {
  const server = new McpServer({ name: 'test-arkebraid', version: '1.0.0' });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  disposables.push(client, server);
  registerArkeBraidTools(
    server,
    api,
    profile === undefined ? undefined : { profile },
  );
  registerArkeBraidResources(server, api);
  const [serverTransport, clientTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

afterEach(async () => {
  await Promise.all(disposables.splice(0).map(async (item) => item.close()));
});

describe('readMcpProfile', () => {
  it('falls back to full when the variable is missing or blank', () => {
    expect(readMcpProfile({})).toBe('full');
    expect(readMcpProfile({ ARKEBRAID_MCP_PROFILE: '' })).toBe('full');
    expect(readMcpProfile({ ARKEBRAID_MCP_PROFILE: '   ' })).toBe('full');
  });

  it('accepts every documented profile', () => {
    expect(mcpProfileNames).toEqual(['core', 'planning', 'full']);
    for (const profile of mcpProfileNames) {
      expect(readMcpProfile({ ARKEBRAID_MCP_PROFILE: profile })).toBe(profile);
    }
  });

  it('rejects unknown profiles with invalid_mcp_profile', () => {
    expect(() => readMcpProfile({ ARKEBRAID_MCP_PROFILE: 'admin' })).toThrow(
      new ApiClientError('invalid_mcp_profile'),
    );
  });
});

describe('MCP profile tool sets', () => {
  it('defines cumulative profile sets of the documented sizes', () => {
    expect(MCP_PROFILE_TOOLS.core.size).toBe(33);
    expect(MCP_PROFILE_TOOLS.planning.size).toBe(69);
    expect(MCP_PROFILE_TOOLS.full.size).toBe(75);
    for (const tool of CORE_MCP_TOOLS) {
      expect(MCP_PROFILE_TOOLS.core.has(tool)).toBe(true);
      expect(MCP_PROFILE_TOOLS.planning.has(tool)).toBe(true);
      expect(MCP_PROFILE_TOOLS.full.has(tool)).toBe(true);
    }
  });

  it('lists exactly the 33 core tools and keeps all resources', async () => {
    const client = await start('core');
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [...CORE_MCP_TOOLS].sort(),
    );
    expect(tools).toHaveLength(MCP_PROFILE_TOOLS.core.size);
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.name).sort()).toEqual([
      'project-context',
      'question',
      'task',
      'task-review',
    ]);
  });

  it('lists exactly the 69 planning tools', async () => {
    const client = await start('planning');
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [...MCP_PROFILE_TOOLS.planning].sort(),
    );
    expect(tools).toHaveLength(69);
  });

  it('lists exactly the 75 full tools, also by default', async () => {
    const explicit = await start('full');
    const explicitTools = await explicit.listTools();
    expect(explicitTools.tools.map((tool) => tool.name).sort()).toEqual(
      [...MCP_PROFILE_TOOLS.full].sort(),
    );
    expect(explicitTools.tools).toHaveLength(75);

    const fallback = await start();
    const fallbackTools = await fallback.listTools();
    expect(fallbackTools.tools.map((tool) => tool.name).sort()).toEqual(
      explicitTools.tools.map((tool) => tool.name).sort(),
    );
    expect(fallbackTools.tools).toHaveLength(75);
  });
});
