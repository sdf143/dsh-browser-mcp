#!/usr/bin/env node
// DSH Browser MCP Server — stdio MCP server exposing persistent browser tools.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { loadConfig, PLUGIN_ROOT } from './config.js';
import { BrowserManager } from './browser.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const cfg = loadConfig();
const manager = new BrowserManager(cfg);

const server = new McpServer(
  { name: 'dsh-browser-mcp', version: VERSION },
  { capabilities: { tools: {} } }
);

const SESSION = z.string().optional().describe('Browser session name; reused across calls. Default: default');
const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({
  isError: true,
  content: [{ type: 'text', text: `ERROR: ${e?.message || String(e)}` }]
});
const wrap = (fn) => async (args) => {
  try { return json(await fn(args)); } catch (e) { return fail(e); }
};

// --- diagnostics ---
server.registerTool('ping', {
  title: 'Ping browser service',
  description: 'Check that the browser MCP server is alive and report its configuration.',
  inputSchema: {}
}, wrap(() => ({
  status: 'ok', version: VERSION, executablePath: manager.executablePath,
  headless: cfg.headless, sessionCount: manager.sessions.size, pluginRoot: PLUGIN_ROOT
})));

server.registerTool('browser_status', {
  title: 'Browser status',
  description: 'List live browser sessions, their URLs and whether the browser process is connected.',
  inputSchema: {}
}, wrap(() => manager.status()));

server.registerTool('browser_config', {
  title: 'Browser effective config',
  description: 'Return the effective configuration used by this server.',
  inputSchema: {}
}, wrap(() => ({ ...cfg })));

server.registerTool('browser_sessions', {
  title: 'List browser sessions',
  description: 'List persistent browser sessions with their current URL and page count.',
  inputSchema: {}
}, wrap(() => ({ sessions: manager.status().sessions })));

// --- navigation & reading ---
server.registerTool('browser_open', {
  title: 'Open URL',
  description: 'Navigate a session to a URL. Only http/https allowed; local/private hosts blocked unless enabled.',
  inputSchema: {
    url: z.string().describe('Absolute http(s) URL'),
    session: SESSION,
    waitUntil: z.enum(['domcontentloaded', 'load', 'networkidle', 'commit']).optional().describe('Navigation wait condition (default domcontentloaded)')
  }
}, wrap(({ url, session, waitUntil }) => manager.goto(session, url, waitUntil || 'domcontentloaded')));

server.registerTool('browser_text', {
  title: 'Page text',
  description: 'Return the visible text (innerText) of the current page, truncated with a saved file when very long.',
  inputSchema: { session: SESSION, maxChars: z.number().int().min(100).max(200000).optional() }
}, wrap(({ session, maxChars }) => manager.text(session, maxChars)));

server.registerTool('browser_html', {
  title: 'Page HTML',
  description: 'Return the raw HTML of the current page. When longer than maxChars it is truncated and the complete HTML is saved to a file whose path is returned as savedTo.',
  inputSchema: { session: SESSION, maxChars: z.number().int().min(100).max(200000).optional() }
}, wrap(({ session, maxChars }) => manager.html(session, maxChars)));

server.registerTool('browser_snapshot', {
  title: 'Interactive snapshot',
  description: 'List interactive elements (links, buttons, inputs, etc.) with text and attributes — useful for choosing selectors.',
  inputSchema: { session: SESSION, interactiveOnly: z.boolean().optional().describe('true: interactive only; false: include headings/paragraphs/list items') }
}, wrap(({ session, interactiveOnly }) => manager.snapshot(session, interactiveOnly !== false)));

server.registerTool('browser_save_state', {
  title: 'Persist session state',
  description: 'Explicitly save cookies/storage of a session to disk. State is also saved automatically (debounced) after page actions, on browser_close and on shutdown.',
  inputSchema: { session: SESSION }
}, wrap(async ({ session }) => {
  const id = session || cfg.defaultSession;
  if (!manager.sessions.has(id)) return { saved: false, reason: 'no such session' };
  await manager.persist(id);
  return { saved: true, session: id, path: manager.stateFile(id) };
}));

server.registerTool('browser_links', {
  title: 'List links',
  description: 'List links (text + href) on the current page.',
  inputSchema: { session: SESSION, limit: z.number().int().min(1).max(200).optional() }
}, wrap(async ({ session, limit }) => ({ links: await manager.links(session, limit) })));

// --- interaction ---
server.registerTool('browser_click', {
  title: 'Click element',
  description: 'Click an element by CSS selector.',
  inputSchema: { session: SESSION, selector: z.string().describe('CSS selector'), nth: z.number().int().min(0).optional() }
}, wrap(({ session, selector, nth }) => manager.click(session, selector, nth ?? 0)));

server.registerTool('browser_fill', {
  title: 'Fill input',
  description: 'Fill an input/textarea by CSS selector; optionally press Enter after filling.',
  inputSchema: { session: SESSION, selector: z.string(), value: z.string(), submit: z.boolean().optional() }
}, wrap(({ session, selector, value, submit }) => manager.fill(session, selector, value, submit === true)));

server.registerTool('browser_select', {
  title: 'Select option',
  description: 'Select an option in a <select> element by value (or label).',
  inputSchema: { session: SESSION, selector: z.string(), value: z.string() }
}, wrap(({ session, selector, value }) => manager.select(session, selector, value)));

server.registerTool('browser_press', {
  title: 'Press key',
  description: 'Press a keyboard key (e.g. Enter, Escape, ArrowDown, Control+A).',
  inputSchema: { session: SESSION, key: z.string() }
}, wrap(({ session, key }) => manager.press(session, key)));

server.registerTool('browser_scroll', {
  title: 'Scroll page',
  description: 'Scroll the page vertically by a number of pixels (positive = down).',
  inputSchema: { session: SESSION, dy: z.number().int() }
}, wrap(({ session, dy }) => manager.scroll(session, dy)));

server.registerTool('browser_wait', {
  title: 'Wait',
  description: 'Wait a fixed number of milliseconds, or wait for a selector to reach a state.',
  inputSchema: {
    session: SESSION,
    ms: z.number().int().min(0).max(60000).optional(),
    selector: z.string().optional(),
    state: z.enum(['visible', 'hidden', 'attached', 'detached']).optional()
  }
}, wrap(({ session, ms, selector, state }) => manager.wait(session, ms, selector, state || 'visible')));

server.registerTool('browser_evaluate', {
  title: 'Evaluate JavaScript',
  description: 'Run a JavaScript expression in the page context and return its value. Disabled when allowEvaluate=false. Network requests made by evaluated code are still subject to the URL policy.',
  inputSchema: { session: SESSION, expression: z.string() }
}, wrap(({ session, expression }) => manager.evaluate(session, expression)));

// --- capture & history ---
server.registerTool('browser_screenshot', {
  title: 'Screenshot',
  description: 'Save a PNG screenshot to the configured output directory and return its absolute path.',
  inputSchema: { session: SESSION, fullPage: z.boolean().optional(), filename: z.string().optional() }
}, wrap(({ session, fullPage, filename }) => manager.screenshot(session, fullPage === true, filename)));

server.registerTool('browser_back', {
  title: 'Go back',
  description: 'Navigate back in history.',
  inputSchema: { session: SESSION }
}, wrap(({ session }) => manager.back(session)));

server.registerTool('browser_forward', {
  title: 'Go forward',
  description: 'Navigate forward in history.',
  inputSchema: { session: SESSION }
}, wrap(({ session }) => manager.forward(session)));

server.registerTool('browser_reload', {
  title: 'Reload page',
  description: 'Reload the current page.',
  inputSchema: { session: SESSION }
}, wrap(({ session }) => manager.reload(session)));

server.registerTool('browser_close', {
  title: 'Close session',
  description: 'Close one browser session and persist its cookies/storage to disk.',
  inputSchema: { session: SESSION }
}, wrap(async ({ session }) => ({ closed: await manager.closeSession(session) })));

server.registerTool('browser_search', {
  title: 'Web search via browser',
  description: 'Open a search engine results page in the browser (Bing by default) and return its URL and visible text.',
  inputSchema: {
    query: z.string().describe('Search query'),
    engine: z.enum(['bing', 'baidu', 'google', 'duckduckgo']).optional(),
    session: SESSION
  }
}, wrap(async ({ query, engine, session }) => {
  const q = encodeURIComponent(query);
  const urls = {
    bing: `https://www.bing.com/search?q=${q}`,
    baidu: `https://www.baidu.com/s?wd=${q}`,
    google: `https://www.google.com/search?q=${q}`,
    duckduckgo: `https://duckduckgo.com/?q=${q}`
  };
  const chosen = engine || 'bing';
  const nav = await manager.goto(session, urls[chosen], 'domcontentloaded');
  const content = await manager.text(session, 12000);
  return { ...nav, engine: chosen, query, text: content.text, truncated: content.truncated, ...(content.savedTo ? { savedTo: content.savedTo } : {}) };
}));

// --- start / stop ---
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`[browser-mcp] v${VERSION} ready; executable=${manager.executablePath || 'not found'}\n`);

  let stopping = false;
  const stop = async (why) => {
    if (stopping) return;
    stopping = true;
    // Never let a wedged browser block the host from exiting.
    const force = setTimeout(() => process.exit(0), 4000);
    force.unref?.();
    try { await manager.shutdown(); } catch { /* ignore */ }
    try { await server.close(); } catch { /* ignore */ }
    process.exit(0);
  };
  // The MCP client closes the connection by ending stdin (DSH does this on exit
  // and plugin reload), then escalates to SIGTERM/SIGKILL a couple of seconds
  // later. Persist state and close the browser as soon as stdin goes away.
  process.stdin.on('end', () => void stop('stdin end'));
  process.stdin.on('close', () => void stop('stdin close'));
  transport.onclose = () => void stop('transport close');
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGHUP', () => void stop('SIGHUP'));
}

main().catch((e) => {
  process.stderr.write(`[browser-mcp] fatal: ${e.stack || e}\n`);
  process.exit(1);
});
