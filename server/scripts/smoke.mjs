// Smoke test: launch a real browser session, open a public data-free page,
// verify text/screenshot, then verify that a cookie set in one server process
// survives a hard client close (the regression that motivated v1.2.0).
// Requires network access to https://example.com and an installed Chrome/Edge.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const serverEntry = path.join(serverRoot, 'src', 'index.js');
const stateFile = path.join(serverRoot, 'state', 'smoke.json');
const SESSION = 'smoke';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(name) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverEntry], stderr: 'pipe', env: { ...process.env }
  });
  const client = new Client({ name, version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  const call = async (tool, args = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    const text = r.content?.[0]?.text || '{}';
    if (r.isError) throw new Error(`${tool}: ${text}`);
    try { return JSON.parse(text); } catch { return { raw: text }; }
  };
  return { client, transport, call };
}

let first;
let second;
try {
  fs.rmSync(stateFile, { force: true });
  first = await launch('browser-smoke');
  const ping = await first.call('ping');
  console.log('PING:', JSON.stringify(ping));
  const opened = await first.call('browser_open', { url: 'https://example.com/', session: SESSION });
  console.log('OPEN:', JSON.stringify(opened));
  const text = await first.call('browser_text', { session: SESSION, maxChars: 500 });
  console.log('TEXT:', (text.text || '').slice(0, 120).replace(/\n/g, ' '));
  const shot = await first.call('browser_screenshot', { session: SESSION, filename: 'smoke.png' });
  console.log('SHOT:', shot.path);
  await first.call('browser_evaluate', { session: SESSION, expression: "document.cookie = 'smoke_persist=ok; path=/'" });
  await sleep(1500); // let the debounced state write land before the hard close
  const pid = first.transport.pid;
  const t0 = Date.now();
  await first.client.close(); // ends stdin; the server must persist state and exit on its own
  const closeMs = Date.now() - t0;
  await sleep(300);
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  console.log('CLOSE ms:', closeMs, 'server alive:', alive);
  if (alive) throw new Error('server process did not exit after client.close()');
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (!saved.cookies.some((c) => c.name === 'smoke_persist')) throw new Error('cookie was not persisted to disk');

  second = await launch('browser-smoke-2');
  await second.call('browser_open', { url: 'https://example.com/', session: SESSION });
  const cookie = await second.call('browser_evaluate', { session: SESSION, expression: 'document.cookie' });
  console.log('COOKIE AFTER RESTART:', cookie.result);
  if (!String(cookie.result).includes('smoke_persist=ok')) throw new Error('cookie did not survive a server restart');
  const closed = await second.call('browser_close', { session: SESSION });
  console.log('CLOSED:', closed.closed);
  console.log('SMOKE OK');
} catch (e) {
  console.error('SMOKE FAILED:', e.message);
  process.exitCode = 1;
} finally {
  try { await first?.client.close(); } catch { /* already closed */ }
  try { await second?.client.close(); } catch { /* ignore */ }
  try { fs.rmSync(stateFile, { force: true }); } catch { /* ignore */ }
  const outDir = path.join(serverRoot, 'output');
  for (const name of fs.existsSync(outDir) ? fs.readdirSync(outDir) : []) {
    if (name === 'smoke.png' || name.startsWith('capture-smoke-')) {
      try { fs.rmSync(path.join(outDir, name), { force: true }); } catch { /* ignore */ }
    }
  }
}
