// The discovery check: does KAUTION see everything the agents on this computer have? The skill library and connector list
// take in every skill and MCP file found in an agent's folders (sweep.ts), known place or not. This lists what still was
// not read: a file that could not be opened, or one in a folder whose name says it is not in use. It also lists tool names
// in the logs that look like connector calls but were not counted as one.
import type { Db } from './db.ts';
import { type Places, placesOf, skills, mcpServers, serversIn } from './inventory.ts';
import { sweepAll } from './sweep.ts';
import { isCallTo } from './names.ts';

export type Missed = { kind: 'skill' | 'mcp'; path: string; root: string };
export type Unmatched = { agent: string; tool: string; calls: number; looksLike: string };
export type Coverage = { checked: string[]; files: number; missed: Missed[]; tools: Unmatched[] };

export function coverage(db: Db, p: Places = placesOf()): Coverage {
  const swept = sweepAll(db, p), read = new Set<string>(), servers = mcpServers(db, p, read, swept);
  skills(db, p, read, swept);
  const key = (f: string) => p.os === 'win32' ? f.replace(/\//g, '\\').toLowerCase() : f, was = new Set([...read].map(key));
  const { roots, files, count } = swept, missed: Missed[] = [];
  for (const f of files) if (!was.has(key(f.path)) && (f.kind === 'skill' || serversIn(f.path))) missed.push({ kind: f.kind === 'skill' ? 'skill' : 'mcp', path: f.path, root: f.root });
  // calls that look like a connector's but count for none: its agent has no such connector set up, or writes calls a new way
  const names = [...new Set(servers.map(s => s.name))].filter(n => n.length > 2), counted = (agent: string, t: string) => servers.some(s => [s.agent, ...(s.readBy ?? [])].includes(agent) && isCallTo(t, s.name, agent === 'claude-code' || agent === 'codex'));
  const tools: Unmatched[] = [];
  for (const r of db.prepare(`SELECT s.agent, e.tool, count(*) n FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool NOT LIKE 'mcp\\_\\_%' ESCAPE '\\' GROUP BY 1, 2`).all() as any[]) {
    const t = String(r.tool), hit = names.find(n => isCallTo(t, n)) ?? /^mcp[-_.]+([a-z0-9]+)/i.exec(t)?.[1];
    if (hit && !counted(r.agent, t)) tools.push({ agent: r.agent, tool: r.tool, calls: r.n, looksLike: hit });
  }
  return { checked: roots, files: count, missed, tools: tools.sort((a, b) => b.calls - a.calls) };
}
