// Persistent browser session manager built on playwright-core.
// Uses an installed Chrome/Edge (no browser download) and reuses ONE browser
// process across all MCP tool calls, keeping sessions alive between calls.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { hostAllowed, createHostResolver, normalizeHost } from './net-guard.js';

const PERSIST_DEBOUNCE_MS = 800;

/**
 * Build the browser executable search list for the current platform. Kept
 * pure and exported so path detection can be tested for every supported OS
 * without actually running on that OS.
 */
export function executableCandidates(config = {}, options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const home = options.homeDir || os.homedir();
  const p = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  // An explicit path always wins, even if it points to a non-standard install.
  add(config.executablePath);

  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || p.join(env.USERPROFILE || home, 'AppData', 'Local');
    const roots = [
      env.ProgramFiles || 'C:\\Program Files',
      env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      local
    ];
    for (const root of roots) {
      add(p.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      add(p.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (platform === 'darwin') {
    for (const base of ['/Applications', p.join(home, 'Applications')]) {
      add(p.join(base, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'));
      add(p.join(base, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'));
      add(p.join(base, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
    }
  } else {
    for (const bin of [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/snap/bin/chromium',
      '/opt/google/chrome/chrome'
    ]) add(bin);
  }
  return candidates;
}

/**
 * Return the first browser executable that actually exists on disk, or null.
 * The Playwright fallback is also existence-checked: its registry may return
 * a default path even when that browser was never downloaded.
 */
export function resolveExecutable(config = {}, options = {}) {
  const exists = options.existsSync || fs.existsSync;
  for (const candidate of executableCandidates(config, options)) {
    if (exists(candidate)) return candidate;
  }
  let bundled = options.bundledExecutablePath;
  if (bundled === undefined) {
    try { bundled = chromium.executablePath(); } catch { bundled = null; }
  }
  return typeof bundled === 'string' && bundled && exists(bundled) ? bundled : null;
}

/**
 * State file name for a session id. Plain ids keep their historical name
 * (`default.json`); ids that need escaping get a short hash suffix so two
 * different ids can never collide on the same file.
 */
export function stateFileName(session) {
  const raw = String(session ?? '');
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'session';
  if (safe === raw) return `${safe}.json`;
  const hash = createHash('sha1').update(raw).digest('hex').slice(0, 8);
  return `${safe}-${hash}.json`;
}

/**
 * Resolve a screenshot target inside outputDir. Any directory part supplied by
 * the caller is discarded (basename only) so `..\..\file.png` cannot escape.
 */
export function resolveScreenshotPath(outputDir, filename, sessionId) {
  const safeSession = String(sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'session';
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const fallback = `shot-${safeSession}-${ts}.png`;
  let name = fallback;
  if (filename) {
    name = path.basename(String(filename).replace(/\\/g, '/'));
    name = name.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
    if (!name) name = fallback;
    if (!/\.png$/i.test(name)) name += '.png';
  }
  const dir = path.resolve(outputDir);
  const out = path.resolve(dir, name);
  if (path.dirname(out) !== dir) throw new Error('Invalid screenshot filename');
  return out;
}

const ANTI_DETECTION_SCRIPT = `
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
window.chrome = window.chrome || { runtime: {} };
Object.defineProperty(navigator, 'plugins', { get: () => [1,2,3,4,5].map((i)=>({name:'Plugin '+i})) });
Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN','zh','en-US','en'] });
`;

export class BrowserManager {
  constructor(cfg) {
    this.cfg = cfg;
    this.executablePath = resolveExecutable(cfg);
    const configured = typeof cfg.executablePath === 'string' ? cfg.executablePath.trim() : '';
    if (configured && !fs.existsSync(configured)) {
      process.stderr.write(`[browser-mcp] configured executablePath not found: ${configured}; using ${this.executablePath || 'no auto-detected browser'}\n`);
    }
    this.browser = null;
    this.sessions = new Map(); // sessionId -> { context, page, stateFile, persistChain, closed }
    this.persistTimers = new Map(); // sessionId -> debounce timer
    this.dnsCheck = createHostResolver();
    this.launchError = null;
    this._shutdownPromise = null;
  }

  /** Normalize an optional tool argument to a session id. */
  sessionId(sessionId) {
    return (typeof sessionId === 'string' && sessionId) ? sessionId : this.cfg.defaultSession;
  }

  async ensureBrowser() {
    if (this.browser?.isConnected()) return this.browser;
    // The previous browser process died. Its contexts/pages are gone, so drop
    // the stale session entries before relaunching — otherwise every tool call
    // would reuse dead handles and fail until DSH restarts the MCP client.
    if (this.browser) {
      for (const timer of this.persistTimers.values()) clearTimeout(timer);
      this.persistTimers.clear();
      this.sessions.clear();
      this.browser = null;
    }
    if (!this.executablePath) {
      throw new Error('No Chrome/Edge executable found. Set executablePath in config.json to your browser exe.');
    }
    this.browser = await chromium.launch({
      executablePath: this.executablePath,
      headless: this.cfg.headless,
      args: this.cfg.extraArgs || []
    });
    return this.browser;
  }

  stateFile(session) {
    return path.join(this.cfg.stateDir, stateFileName(session));
  }

  /**
   * Enforce the URL policy on every request the page makes (subresources,
   * redirects, form posts, script navigations), not just browser_open.
   *
   * Playwright's context.route() is not invoked for redirect hops (the
   * redirected request is followed internally), so the guard is implemented
   * with the CDP Fetch domain, which pauses every hop — including redirects.
   */
  async installRequestGuard(context) {
    const needsGuard = !this.cfg.allowLocalNetwork
      || (this.cfg.blockedHosts?.length || 0) > 0
      || (this.cfg.allowedHosts?.length || 0) > 0;
    if (!needsGuard) return null;
    // page -> Promise; a page is attached once and every caller awaits that same promise.
    const guarded = new WeakMap();
    const attach = (page) => {
      if (guarded.has(page)) return guarded.get(page);
      const pending = (async () => {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
        cdp.on('Fetch.requestPaused', async (ev) => {
          const url = ev.request?.url || '';
          const requestId = ev.requestId;
          if (/^https?:\/\//i.test(url)) {
            try {
              await this.checkUrl(url);
            } catch (e) {
              process.stderr.write(`[browser-mcp] blocked request ${url}: ${e.message}\n`);
              try { await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); } catch { /* page/context already gone */ }
              return;
            }
          }
          try { await cdp.send('Fetch.continueRequest', { requestId }); } catch { /* page/context already gone */ }
        });
        page.on('close', () => { try { cdp.detach().catch(() => {}); } catch { /* ignore */ } });
      })().catch((e) => {
        process.stderr.write(`[browser-mcp] failed to install request guard: ${e.message}\n`);
      });
      guarded.set(page, pending);
      return pending;
    };
    context.on('page', (page) => { void attach(page); });
    for (const page of context.pages()) await attach(page);
    return attach;
  }

  async session(sessionId) {
    sessionId = this.sessionId(sessionId);
    if (this.sessions.has(sessionId)) return this.sessions.get(sessionId);
    const browser = await this.ensureBrowser();
    const opts = {
      viewport: this.cfg.viewport,
      userAgent: this.cfg.userAgent || undefined,
      ignoreHTTPSErrors: this.cfg.ignoreHTTPSErrors === true
    };
    const stateFile = this.stateFile(sessionId);
    if (fs.existsSync(stateFile)) {
      // A truncated/partial state file would make newContext throw and brick
      // every tool call until someone deletes the file by hand. Validate first
      // and quarantine any corrupt state, then continue without it.
      try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (!Array.isArray(parsed.cookies) || !Array.isArray(parsed.origins)) throw new Error('not a storageState file');
        opts.storageState = stateFile;
      } catch (e) {
        process.stderr.write(`[browser-mcp] ignoring corrupt state ${stateFile}: ${e.message}\n`);
        try { fs.renameSync(stateFile, `${stateFile}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      }
    }
    const context = await browser.newContext(opts);
    if (this.cfg.antiDetection) await context.addInitScript(ANTI_DETECTION_SCRIPT);
    const attachGuard = await this.installRequestGuard(context);
    const page = await context.newPage();
    if (attachGuard) await attachGuard(page);
    page.setDefaultNavigationTimeout(this.cfg.navigationTimeoutMs);
    page.setDefaultTimeout(this.cfg.actionTimeoutMs);
    const entry = { context, page, stateFile, persistChain: Promise.resolve(), closed: false };
    this.sessions.set(sessionId, entry);
    return entry;
  }

  /** Debounced persistence after any action that may have changed cookies/storage. */
  schedulePersist(sessionId) {
    if (!this.sessions.has(sessionId)) return;
    const prev = this.persistTimers.get(sessionId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.persistTimers.delete(sessionId);
      void this.persist(sessionId);
    }, PERSIST_DEBOUNCE_MS);
    this.persistTimers.set(sessionId, timer);
  }

  async persist(sessionId) {
    const timer = this.persistTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.persistTimers.delete(sessionId);
    }
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.closed) return;
    // Serialize writes per session so two concurrent storageState() calls can
    // never interleave their temporary files.
    entry.persistChain = entry.persistChain.then(async () => {
      if (entry.closed) return;
      try {
        // Write atomically so an interrupted write cannot corrupt the state file
        // used on the next launch.
        const tmp = `${entry.stateFile}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
        await entry.context.storageState({ path: tmp });
        fs.renameSync(tmp, entry.stateFile);
      } catch (e) {
        process.stderr.write(`[browser-mcp] failed to persist ${sessionId}: ${e.message}\n`);
      }
    });
    return entry.persistChain;
  }

  async persistAll() {
    for (const id of [...this.sessions.keys()]) await this.persist(id);
  }

  async closeSession(sessionId) {
    const sid = this.sessionId(sessionId);
    const entry = this.sessions.get(sid);
    if (!entry) return false;
    await this.persist(sid);
    entry.closed = true;
    await entry.persistChain.catch(() => {});
    try { await entry.context.close(); } catch { /* ignore */ }
    this.sessions.delete(sid);
    return true;
  }

  async checkUrl(url) {
    const verdict = hostAllowed(url, this.cfg);
    if (!verdict.ok) throw new Error(verdict.reason);
    if (!this.cfg.allowLocalNetwork) {
      const host = normalizeHost(new URL(url).hostname);
      const dnsVerdict = await this.dnsCheck(host);
      if (!dnsVerdict.ok) throw new Error(dnsVerdict.reason);
    }
  }

  async goto(sessionId, url, waitUntil = 'domcontentloaded') {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await this.checkUrl(url);
    const response = await entry.page.goto(url, { waitUntil, timeout: this.cfg.navigationTimeoutMs });
    this.schedulePersist(sid);
    return {
      url: entry.page.url(),
      title: await entry.page.title(),
      status: response?.status() ?? null
    };
  }

  /** Save a full (untruncated) page capture next to screenshots and return its path. */
  saveCapture(sessionId, kind, content) {
    const safeSession = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'session';
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(this.cfg.outputDir, `capture-${safeSession}-${kind}-${ts}-${Math.random().toString(36).slice(2, 6)}.txt`);
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  async text(sessionId, maxChars) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    const text = await entry.page.locator('body').innerText().catch(() => entry.page.content());
    const limit = Math.min(maxChars || this.cfg.maxTextChars, 200000);
    if (text.length > limit) {
      let savedTo;
      try { savedTo = this.saveCapture(sid, 'text', text); } catch (e) {
        process.stderr.write(`[browser-mcp] failed to save full text: ${e.message}\n`);
      }
      return { text: text.slice(0, limit), truncated: true, totalChars: text.length, ...(savedTo ? { savedTo } : {}) };
    }
    return { text, truncated: false, totalChars: text.length };
  }

  async html(sessionId, maxChars) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    const html = await entry.page.content();
    const limit = Math.min(maxChars || this.cfg.maxTextChars, 200000);
    if (html.length > limit) {
      let savedTo;
      try { savedTo = this.saveCapture(sid, 'html', html); } catch (e) {
        process.stderr.write(`[browser-mcp] failed to save full html: ${e.message}\n`);
      }
      return { html: html.slice(0, limit), truncated: true, totalChars: html.length, ...(savedTo ? { savedTo } : {}) };
    }
    return { html, truncated: false, totalChars: html.length };
  }

  async links(sessionId, limit) {
    const entry = await this.session(sessionId);
    const n = Math.min(limit || this.cfg.maxListItems, 200);
    return await entry.page.evaluate((max) => {
      return Array.from(document.querySelectorAll('a[href]')).slice(0, max).map((a) => ({
        text: (a.innerText || a.textContent || '').trim().slice(0, 200),
        href: a.href
      }));
    }, n);
  }

  async click(sessionId, selector, nth = 0) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.locator(selector).nth(nth).click();
    this.schedulePersist(sid);
    return { clicked: selector, nth };
  }

  async fill(sessionId, selector, value, submit = false) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    const loc = entry.page.locator(selector).first();
    await loc.fill(value);
    if (submit) await loc.press('Enter');
    this.schedulePersist(sid);
    return { filled: selector, submit };
  }

  async select(sessionId, selector, value) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.locator(selector).first().selectOption(value);
    this.schedulePersist(sid);
    return { selected: selector, value };
  }

  async press(sessionId, key) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.keyboard.press(key);
    this.schedulePersist(sid);
    return { pressed: key };
  }

  async evaluate(sessionId, expression) {
    if (!this.cfg.allowEvaluate) throw new Error('browser_evaluate is disabled by config (allowEvaluate=false)');
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    const result = await entry.page.evaluate(expression);
    let out = result;
    if (typeof out === 'string' && out.length > this.cfg.maxTextChars) {
      out = out.slice(0, this.cfg.maxTextChars) + `… [truncated, ${out.length} chars total]`;
    }
    this.schedulePersist(sid);
    return { result: out };
  }

  async screenshot(sessionId, fullPage = false, filename = '') {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    const out = resolveScreenshotPath(this.cfg.outputDir, filename, sid);
    await entry.page.screenshot({ path: out, fullPage });
    return { path: out, url: entry.page.url(), fullPage };
  }

  async wait(sessionId, ms, selector, state = 'visible') {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    if (selector) {
      await entry.page.locator(selector).first().waitFor({ state, timeout: this.cfg.actionTimeoutMs });
      this.schedulePersist(sid);
      return { waitedFor: selector, state };
    }
    const duration = Number.isFinite(ms) ? Math.max(0, Math.min(Math.trunc(ms), 60000)) : 1000;
    await entry.page.waitForTimeout(duration);
    this.schedulePersist(sid);
    return { waitedMs: duration };
  }

  async back(sessionId) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.goBack({ waitUntil: 'domcontentloaded' });
    this.schedulePersist(sid);
    return { url: entry.page.url() };
  }

  async forward(sessionId) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.goForward({ waitUntil: 'domcontentloaded' });
    this.schedulePersist(sid);
    return { url: entry.page.url() };
  }

  async reload(sessionId) {
    const sid = this.sessionId(sessionId);
    const entry = await this.session(sid);
    await entry.page.reload({ waitUntil: 'domcontentloaded' });
    this.schedulePersist(sid);
    return { url: entry.page.url() };
  }

  async scroll(sessionId, dy) {
    const entry = await this.session(sessionId);
    await entry.page.mouse.wheel(0, dy);
    return { scrolledBy: dy };
  }

  async snapshot(sessionId, interactiveOnly = true) {
    const entry = await this.session(sessionId);
    const items = await entry.page.evaluate((interactive) => {
      const sel = interactive
        ? 'a[href],button,input,select,textarea,[role=button],[role=link],[onclick]'
        : 'a[href],button,input,select,textarea,h1,h2,h3,h4,p,li,[role]';
      return Array.from(document.querySelectorAll(sel)).slice(0, 250).map((e, i) => {
        const tag = e.tagName.toLowerCase();
        const attrs = {};
        for (const a of ['id','name','type','placeholder','value','href','role','aria-label','title','class']) {
          const v = e.getAttribute(a);
          if (v) attrs[a] = v.slice(0, 160);
        }
        return {
          index: i,
          tag,
          text: (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 160),
          ...(Object.keys(attrs).length ? { attrs } : {})
        };
      });
    }, interactiveOnly);
    return { url: entry.page.url(), title: await entry.page.title(), items };
  }

  status() {
    return {
      executablePath: this.executablePath,
      browserConnected: !!this.browser?.isConnected(),
      sessions: Array.from(this.sessions.entries()).map(([id, e]) => {
        let url = 'about:blank';
        try { url = e.page.url(); } catch { /* page closed */ }
        return { id, url, pages: e.context.pages().length };
      })
    };
  }

  async shutdown() {
    if (this._shutdownPromise) return this._shutdownPromise;
    this._shutdownPromise = (async () => {
      for (const timer of this.persistTimers.values()) clearTimeout(timer);
      this.persistTimers.clear();
      await this.persistAll();
      for (const entry of this.sessions.values()) {
        entry.closed = true;
        try { await entry.context.close(); } catch { /* ignore */ }
      }
      this.sessions.clear();
      if (this.browser) await this.browser.close().catch(() => {});
      this.browser = null;
    })();
    return this._shutdownPromise;
  }
}
