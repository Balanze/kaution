// Makes dist/ for the npm package: Node runs the .ts files as they are, but not from inside node_modules. Types are taken out
// by Node itself, line for line, so there is nothing to install and an error still names the right line. A clone needs none of this.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), from = join(root, 'src'), to = join(root, 'dist');
rmSync(to, { recursive: true, force: true });
let n = 0;
for (const f of readdirSync(from, { recursive: true }) as string[]) {
  const src = join(from, f); if (statSync(src).isDirectory()) continue;
  const band = /^claude-band[\\/]/.test(f);
  const out = join(to, band ? f : f.replace(/\.ts$/, '.js')); mkdirSync(dirname(out), { recursive: true });
  if (band || !f.endsWith('.ts')) { copyFileSync(src, out); continue; } // Claude Code runs the band's files as they are
  // './db.ts' is './db.js' there: imports, and the files started by their address (watcher.ts, cli.ts)
  writeFileSync(out, stripTypeScriptTypes(readFileSync(src, 'utf8')).replace(/(['"])(\.{1,2}\/[^'"\n]+)\.ts\1/g, '$1$2.js$1')); n++;
}
console.log(`dist: ${n} files`);
