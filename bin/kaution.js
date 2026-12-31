#!/usr/bin/env node
// What npm links on every platform (on Windows it writes kaution.cmd, which runs this with node). A clone runs the TypeScript as
// it is (Node strips the types); the npm package has dist/ instead. All in this one
// process, so a command starts quicker and a stop reaches it. Node's warnings that types and SQLite are new are left out.
import { existsSync } from 'node:fs';

// Before 22.20 and 24.7, Node's SQLite mixes up numbered values (?1) and most of KAUTION fails. npm only warns about "engines"
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || major === 22 && minor < 20 || major === 23 || major === 24 && minor < 7) {
  console.error(`KAUTION needs Node.js 22.20 or later, or 24.7 or later. This is ${process.versions.node}. Get a newer one: https://nodejs.org`);
  process.exit(1);
}

const warn = process.emitWarning;
process.emitWarning = (w, ...a) => { if (a[0] !== 'ExperimentalWarning' && a[0]?.type !== 'ExperimentalWarning') warn.call(process, w, ...a); };
const src = new URL('../src/cli.ts', import.meta.url);
await import(existsSync(src) ? src.href : new URL('../dist/cli.js', import.meta.url).href);
