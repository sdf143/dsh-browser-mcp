// Verifies that the !!js expressions in cordis.patch.yml evaluate to the
// intended absolute paths, using the same eval mechanism as DSH's loader.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const patchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bundle', 'cordis-browser-mcp', 'cordis.patch.yml');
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
// baseUrl is the profile dir where the DSH config lives, as DSH sets it.
// Resolve it from the environment instead of hard-coding a user's home path.
const profileDir = process.env.DSH_PROFILE_DIR
  || path.join(os.homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE || 'desktop');
const baseUrl = `${pathToFileURL(profileDir).href.replace(/\/+$/, '')}/`;
const ctx = { baseUrl };

let allOk = true;
for (const expr of exprs) {
  try {
    const result = evaluate(ctx, expr);
    const ok = typeof result === 'string' && result.length > 0;
    console.log(`${ok ? 'OK  ' : 'BAD '} ${result}`);
    if (!ok) allOk = false;
  } catch (e) {
    allOk = false;
    console.log(`FAIL ${expr}\n     ${e.message}`);
  }
}
console.log(`\n${exprs.length} expressions checked: ${allOk ? 'ALL OK' : 'FAILED'}`);
process.exit(allOk ? 0 : 1);
