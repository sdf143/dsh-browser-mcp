// Self-check: launch the MCP server as a child process, speak MCP over stdio,
// list tools, call ping and browser_status, then shut down cleanly.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, '..', 'src', 'index.js');
const node = process.execPath;

const transport = new StdioClientTransport({
  command: node,
  args: [serverEntry],
  stderr: 'inherit',
  env: { ...process.env }
});
const client = new Client({ name: 'browser-selfcheck', version: '1.0.0' }, { capabilities: {} });

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name);
  console.log(`TOOLS(${names.length}):`, names.join(', '));
  const required = ['ping', 'browser_open', 'browser_text', 'browser_click', 'browser_screenshot', 'browser_search'];
  for (const r of required) {
    if (!names.includes(r)) throw new Error(`Missing required tool: ${r}`);
  }
  const ping = await client.callTool({ name: 'ping', arguments: {} });
  console.log('PING:', ping.content?.[0]?.text);
  const status = await client.callTool({ name: 'browser_status', arguments: {} });
  console.log('STATUS:', status.content?.[0]?.text);
  console.log('SELFCHECK OK');
} finally {
  await client.close();
}
