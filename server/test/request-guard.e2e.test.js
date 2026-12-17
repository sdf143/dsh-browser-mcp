// Integration test: the request guard must cover in-page requests and redirects,
// not only direct browser_open calls. Launches a real headless browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserManager } from '../src/browser.js';

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('request guard blocks disallowed subresources and redirects', async (t) => {
  const server = await listen((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: `http://localhost:${server.address().port}/target` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' });
    res.end('<html><body><h1>guard test</h1></body></html>');
  });
  const port = server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-mcp-test-'));
  const cfg = {
    executablePath: '', headless: true, userAgent: '', viewport: { width: 800, height: 600 },
    navigationTimeoutMs: 15000, actionTimeoutMs: 5000, maxTextChars: 20000, maxListItems: 60,
    allowEvaluate: true, allowLocalNetwork: true, ignoreHTTPSErrors: false,
    allowedHosts: [], blockedHosts: ['localhost'], outputDir: tmp, stateDir: tmp,
    antiDetection: false, extraArgs: [], defaultSession: 'default'
  };
  const mgr = new BrowserManager(cfg);
  t.after(async () => {
    await mgr.shutdown();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  if (!mgr.executablePath) {
    t.skip('No Chrome/Edge executable found');
    return;
  }

  const base = `http://127.0.0.1:${port}`;
  await mgr.goto('default', `${base}/`);
  const probe = (host) => `fetch('http://${host}:${port}/data').then(r => 'status:' + r.status).catch(() => 'blocked')`;

  // 127.0.0.1 is allowed (allowLocalNetwork=true, only localhost is blocked).
  const direct = await mgr.evaluate('default', probe('127.0.0.1'));
  assert.equal(direct.result, 'status:200');

  // Same server, but addressed via the blocked hostname: the in-page request must be aborted.
  const blocked = await mgr.evaluate('default', probe('localhost'));
  assert.equal(blocked.result, 'blocked');

  // A redirect from an allowed URL to a blocked host must not complete either.
  await assert.rejects(() => mgr.goto('default', `${base}/redirect`));
  // Let the browser finish committing its error page before navigating again.
  await new Promise((resolve) => setTimeout(resolve, 400));
  await mgr.goto('default', `${base}/`);

  // Removing the block makes the very same in-page request succeed again.
  cfg.blockedHosts = [];
  const allowed = await mgr.evaluate('default', probe('localhost'));
  assert.equal(allowed.result, 'status:200');
});
