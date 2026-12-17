// Configuration loading for the browser MCP server.
// Resolution order:
//   1. BROWSER_MCP_CONFIG env var (explicit path)
//   2. <server-root>/config.json   (pluginRoot fallback for older layouts)
//   3. built-in defaults
// Every path is resolved to an absolute path so the server behaves the same
// no matter what cwd the MCP client launches it from.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// server/src -> server is one level up, plugin root is two levels up
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

export const DEFAULT_CONFIG = {
  executablePath: '',
  headless: true,
  userAgent: '',
  viewport: { width: 1440, height: 900 },
  navigationTimeoutMs: 30000,
  actionTimeoutMs: 15000,
  maxTextChars: 20000,
  maxListItems: 60,
  allowEvaluate: true,
  allowLocalNetwork: false,
  ignoreHTTPSErrors: false,
  allowedHosts: [],
  blockedHosts: [],
  outputDir: 'output',
  stateDir: 'state',
  antiDetection: true,
  extraArgs: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  defaultSession: 'default'
};

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return { ...base };
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function loadConfig() {
  let fileConfig = {};
  const candidates = [];
  if (process.env.BROWSER_MCP_CONFIG) candidates.push(process.env.BROWSER_MCP_CONFIG);
  candidates.push(path.join(SERVER_ROOT, 'config.json'));
  candidates.push(path.join(PLUGIN_ROOT, 'config.json'));
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) {
        fileConfig = deepMerge(fileConfig, JSON.parse(fs.readFileSync(p, 'utf8')));
        break;
      }
    } catch (e) {
      process.stderr.write(`[browser-mcp] failed to read config ${p}: ${e.message}\n`);
    }
  }
  const cfg = deepMerge(DEFAULT_CONFIG, fileConfig);
  // Relative output/state paths are relative to the server folder, which is
  // the natural location when the plugin folder is moved as a whole.
  const resolve = (p) => (path.isAbsolute(p) ? p : path.resolve(SERVER_ROOT, p));
  cfg.outputDir = resolve(cfg.outputDir);
  cfg.stateDir = resolve(cfg.stateDir);
  // config.json can be edited while DSH is running; surface bad JSON clearly
  // instead of silently falling back to defaults and confusing the user.
  if (typeof cfg.headless !== 'boolean') {
    process.stderr.write('[browser-mcp] headless must be a boolean; using default\n');
    cfg.headless = DEFAULT_CONFIG.headless;
  }
  for (const key of ['navigationTimeoutMs', 'actionTimeoutMs', 'maxTextChars', 'maxListItems']) {
    const v = cfg[key];
    if (!Number.isInteger(v) || v <= 0) {
      process.stderr.write(`[browser-mcp] invalid ${key}=${JSON.stringify(v)}; using default\n`);
      cfg[key] = DEFAULT_CONFIG[key];
    }
  }
  if (typeof cfg.allowEvaluate !== 'boolean') cfg.allowEvaluate = DEFAULT_CONFIG.allowEvaluate;
  if (typeof cfg.allowLocalNetwork !== 'boolean') cfg.allowLocalNetwork = DEFAULT_CONFIG.allowLocalNetwork;
  if (typeof cfg.ignoreHTTPSErrors !== 'boolean') cfg.ignoreHTTPSErrors = DEFAULT_CONFIG.ignoreHTTPSErrors;
  if (typeof cfg.antiDetection !== 'boolean') cfg.antiDetection = DEFAULT_CONFIG.antiDetection;
  if (!Array.isArray(cfg.allowedHosts)) cfg.allowedHosts = DEFAULT_CONFIG.allowedHosts;
  if (!Array.isArray(cfg.blockedHosts)) cfg.blockedHosts = DEFAULT_CONFIG.blockedHosts;
  if (!Array.isArray(cfg.extraArgs) || !cfg.extraArgs.every((a) => typeof a === 'string')) {
    cfg.extraArgs = DEFAULT_CONFIG.extraArgs;
  }
  if (!cfg.viewport || !Number.isInteger(cfg.viewport.width) || !Number.isInteger(cfg.viewport.height)) {
    cfg.viewport = DEFAULT_CONFIG.viewport;
  }
  if (typeof cfg.executablePath !== 'string') cfg.executablePath = '';
  if (typeof cfg.userAgent !== 'string') cfg.userAgent = '';
  if (typeof cfg.defaultSession !== 'string' || !cfg.defaultSession) cfg.defaultSession = DEFAULT_CONFIG.defaultSession;
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  fs.mkdirSync(cfg.stateDir, { recursive: true });
  return cfg;
}
