// Verifies that the !!js expressions in cordis.patch.yml resolve to the
// intended files in this repository. It uses a temporary profile with a
// junction/symlink to the bundle, so it works on a fresh clone without
// touching (or depending on) the user's installed DSH profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');
const bundleDir = path.join(repoRoot, 'bundle', 'cordis-browser-mcp');
const patchPath = path.join(bundleDir, 'cordis.patch.yml');
const lines = fs.readFileSync(patchPath, 'utf8').split(/\r?\n/);

// Pull every `!!js ...` value out of the YAML (strip surrounding quotes).
const exprs = [];
for (const line of lines) {
  const m = line.match(/!!js\s+(.+)$/);
  if (!m) continue;
  let expr = m[1].trim();
  if ((expr.startsWith('"') && expr.endsWith('"')) || (expr.startsWith("'") && expr.endsWith("'"))) {
    expr = expr.slice(1, -1);
  }
  exprs.push(expr);
}

// Same eval shape as cordis-plugin-loader: new Function('ctx','expr', with(ctx){return eval(expr)}).
const evaluate = new Function('ctx', 'expr', 'with (ctx) { return eval(expr); }');
const expected = [
  { label: 'command', path: process.execPath },
  { label: 'server entry', path: path.join(repoRoot, 'server', 'src', 'index.js') },
  { label: 'server cwd', path: path.join(repoRoot, 'server') },
  { label: 'config', path: path.join(repoRoot, 'server', 'config.json') }
];

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-mcp-expr-'));
const scopeDir = path.join(profileDir, 'node_modules', '@local');
const packageLink = path.join(scopeDir, 'dsh-browser-mcp');
let allOk = exprs.length === expected.length;

try {
  // DSH's link: install exposes @local/dsh-browser-mcp from the profile's
  // node_modules. Mirror that layout in a disposable directory.
  fs.mkdirSync(scopeDir, { recursive: true });
  fs.symlinkSync(bundleDir, packageLink, process.platform === 'win32' ? 'junction' : 'dir');
  const baseUrl = pathToFileURL(`${profileDir}${path.sep}`).href;
  const ctx = { baseUrl };

  if (!allOk) {
    console.log(`BAD  expected ${expected.length} !!js expressions, found ${exprs.length}`);
  }
  for (let i = 0; i < Math.min(exprs.length, expected.length); i++) {
    const expr = exprs[i];
    const target = expected[i];
    try {
      const result = evaluate(ctx, expr);
      const isString = typeof result === 'string' && result.length > 0;
      let exists = false;
      let same = false;
      if (isString) {
        exists = fs.existsSync(result);
        if (exists) {
          try {
            const actualReal = fs.realpathSync.native(result);
            const expectedReal = fs.realpathSync.native(target.path);
            same = process.platform === 'win32'
              ? actualReal.toLowerCase() === expectedReal.toLowerCase()
              : actualReal === expectedReal;
          } catch { /* reported as BAD below */ }
        }
      }
      const ok = isString && exists && same;
      console.log(`${ok ? 'OK  ' : 'BAD '} ${target.label}: ${result}`);
      if (!ok) {
        allOk = false;
        console.log(`     expected ${target.path}${exists ? '' : ' (resolved path does not exist)'}`);
      }
    } catch (e) {
      allOk = false;
      console.log(`FAIL ${target.label}: ${e.message}`);
    }
  }
} finally {
  // Remove only the temporary package link; the bundle itself must stay intact.
  try {
    if (fs.existsSync(packageLink)) {
      if (process.platform === 'win32') fs.rmdirSync(packageLink);
      else fs.unlinkSync(packageLink);
    }
  } catch { /* temp cleanup below */ }
  fs.rmSync(profileDir, { recursive: true, force: true });
}

console.log(`\n${exprs.length} expressions checked: ${allOk ? 'ALL OK' : 'FAILED'}`);
process.exit(allOk ? 0 : 1);
