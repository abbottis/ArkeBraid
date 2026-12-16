import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import manifest from '../package.json' with { type: 'json' };
import { ApiClient, readApiConfig } from './client.js';
import { readMcpProfile } from './profiles.js';
import { registerArkeBraidResources, registerArkeBraidTools } from './tools.js';

async function main(): Promise<void> {
  const client = new ApiClient(readApiConfig(process.env));
  const profile = readMcpProfile(process.env);
  const server = new McpServer({
    name: 'arkebraid',
    version: manifest.version,
  });
  registerArkeBraidTools(server, client, { profile });
  registerArkeBraidResources(server, client);
  await server.connect(new StdioServerTransport());
}

void main().catch(() => {
  process.stderr.write(
    'ArkeBraid MCP could not start. Check ARKEBRAID_API_URL, ARKEBRAID_API_TOKEN and ARKEBRAID_MCP_PROFILE.\n',
  );
  process.exitCode = 1;
});
