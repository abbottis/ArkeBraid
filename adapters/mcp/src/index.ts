import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ApiClient, readApiConfig } from './client.js';
import { registerArkeBraidResources, registerArkeBraidTools } from './tools.js';

async function main(): Promise<void> {
  const client = new ApiClient(readApiConfig(process.env));
  const server = new McpServer({ name: 'arkebraid', version: '0.0.0' });
  registerArkeBraidTools(server, client);
  registerArkeBraidResources(server, client);
  await server.connect(new StdioServerTransport());
}

void main().catch(() => {
  process.stderr.write(
    'ArkeBraid MCP could not start. Check ARKEBRAID_API_URL and ARKEBRAID_API_TOKEN.\n',
  );
  process.exitCode = 1;
});
