// Gathers the licence of every Rust package that ends up in the app, as most of them ask to go with it. Returns the text of one file.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LICENCE_FILE = /^(licen[cs]e|copying|notice|copyright)/i;

// The packages the app is linked with. Those only needed to build or test it are not in it
function linkedPackages(metadata) {
  const packages = new Map(metadata.packages.map(p => [p.id, p]));
  const nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]));
  const found = new Set();
  const visit = id => {
    if (found.has(id)) return;
    found.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(k => k.kind === null)) visit(dep.pkg);
    }
  };
  visit(metadata.resolve.root);
  found.delete(metadata.resolve.root);
  return [...found].map(id => packages.get(id)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function rustLicences(crate, env) {
  const target = /^host: (.+)$/m.exec(execFileSync('rustc', ['-vV'], { env, encoding: 'utf8' }))[1].trim();
  const args = ['metadata', '--format-version', '1', '--locked', '--filter-platform', target];
  const metadata = JSON.parse(execFileSync('cargo', args, { cwd: crate, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }));

  // Many packages share one text, so each text is given once, under the names of all that use it
  const texts = new Map();
  const without = [];
  for (const p of linkedPackages(metadata)) {
    const folder = dirname(p.manifest_path);
    const title = `${p.name} ${p.version} (${p.license ?? 'see its repository'})`;
    const files = readdirSync(folder).filter(f => LICENCE_FILE.test(f)).map(f => join(folder, f)).filter(f => existsSync(f) && statSync(f).isFile());
    if (!files.length) without.push(`${title} ${p.repository ?? ''}`.trim());
    for (const f of files) {
      const text = readFileSync(f, 'utf8').replace(/\r\n/g, '\n').trim();
      texts.set(text, [...(texts.get(text) ?? []), title]);
    }
  }
  const line = '-'.repeat(80);
  const parts = [...texts].map(([text, names]) => `${line}\n${[...new Set(names)].join('\n')}\n${line}\n\n${text}\n`);
  if (without.length) parts.push(`${line}\nThese name their licence but do not carry its text:\n${line}\n\n${without.join('\n')}\n`);
  return `Kaution's app is made with the packages below. Thank you to the people who wrote them.\n\n${parts.join('\n')}`;
}
