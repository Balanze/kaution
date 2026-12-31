// What a project or session is called on the dashboard. Your own name wins, then the name the agent's app gives it
// (the GitHub Copilot app's Projects), then what the agent recorded. Renaming changes only KAUTION's database:
// no agent, log, folder or file is touched.
import type { Db } from './db.ts';
import { redact } from './detect.ts';

export type Kind = 'project' | 'session';
export const MAX_NAME = 120;

export const renamed = (db: Db, kind: Kind, id: string): string | null =>
  (db.prepare('SELECT name FROM renames WHERE kind=? AND id=?').get(kind, id ?? '') as any)?.name ?? null;

// The app's name for a project folder, before any rename.
export const appName = (db: Db, path: string | null): string | null =>
  path ? (db.prepare('SELECT name FROM project_names WHERE path=?').get(path) as any)?.name ?? null : null;

export const projectName = (db: Db, path: string | null): string | null => path ? renamed(db, 'project', path) ?? appName(db, path) : null;

// Your name for it, or null to go back to the recorded one. Masked like everything else stored.
export function rename(db: Db, kind: unknown, id: unknown, name: unknown): { name: string | null } {
  if (kind !== 'project' && kind !== 'session') throw new Error('Only a project or a session can be renamed.');
  const key = String(id ?? '');
  const there = kind === 'project' ? db.prepare('SELECT 1 FROM projects WHERE path=?').get(key) : db.prepare('SELECT 1 FROM sessions WHERE id=?').get(key);
  if (!there) throw new Error(`That ${kind} is not in the audit log.`);
  const clean = redact(String(name ?? '').replace(/\s+/g, ' ').trim());
  if (clean.length > MAX_NAME) throw new Error(`Use at most ${MAX_NAME} characters.`);
  if (!clean) { db.prepare('DELETE FROM renames WHERE kind=? AND id=?').run(kind, key); return { name: null }; }
  db.prepare('INSERT OR REPLACE INTO renames VALUES (?, ?, ?, ?)').run(kind, key, clean, Date.now());
  return { name: clean };
}

// ---------- Connector (MCP) calls, however an agent writes them ----------
// Named the way Claude names them, mcp__<server>__<tool>, so every agent's calls count alike. Two ways are turned into that
// as a log is read: a name with its own separators ("mcp--tickets--find" Roo, "tickets___find" Droid, "@tickets/find" Kiro),
// and one tool that calls every connector ("CallMcpTool", "CallDynamicTool", "use_mcp_tool"), with the connector and its tool in the arguments.
const SERVER = /^(mcp_?)?server(_?(name|id|identifier))?$|^provider_?identifier$|^namespace$/i, TOOL = /^(mcp_?)?tool_?name$|^mcp_?tool$/i;
// Asking what a connector's tools are ("GetDynamicTools", "get_mcp_tool_schema") is not a call to one
const LOOKUP = /^(mcp_?)?(get|list|search|find|describe|discover|inspect|load)_?(\w*_)?\w*tools?(_?(schemas?|info|details?|definitions?))?$/i;
export function connectorTool(name: string, args?: any): string {
  if (/^mcp__.+?__./.test(name)) return name;
  const m = /^mcp--(.+?)--(.+)$/i.exec(name) ?? /^@([^/\s]+)\/(\S+)$/.exec(name) ?? /^([a-z0-9][^\s/]*?)___(\S+)$/i.exec(name);
  if (m) return `mcp__${m[1]}__${m[2]}`.slice(0, 200);
  if (!args || typeof args !== 'object' || LOOKUP.test(name)) return name;
  const say = (is: RegExp) => Object.entries(args).find(([k, v]) => is.test(k) && typeof v === 'string' && v.trim())?.[1] as string | undefined;
  const server = say(SERVER), tool = say(TOOL) ?? (/mcp|dynamic_?tool/i.test(name) ? say(/^(tool|name)$/i) : undefined);
  return server && tool ? `mcp__${server.trim()}__${tool.trim()}`.slice(0, 200) : name;
}
// A name as agents squeeze it: "Google Calendar" is google_calendar or google-calendar inside a tool's name
export const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
// Is this connector the one a call names? Cursor says where it is set up too: "user-tickets", "project-0-shop-tickets", "plugin-made-up-tickets"
export const isServer = (said: string, name: string) => { const a = squash(said), n = squash(name); return !!n && (a === n || a === `user_${n}` || /^(project_\d+|plugin)_/.test(a) && a.endsWith(`_${n}`)); };
// Is this tool one of that connector's? The rest write the connector's name first, with separators of their own: mcp_tickets_find
// (Gemini, Crush, VS Code), tickets__find (Codex, Goose), tickets_find (OpenCode, Continue, Mux, Vibe), tickets-find (Copilot).
// strict: only when the name says it is a connector's, for agents that always say so
export function isCallTo(tool: string, name: string, strict = false): boolean {
  const said = /^mcp__(.+?)__/i.exec(tool)?.[1]; if (said) return isServer(said, name);
  if (strict && !/^mcp[^a-z0-9]|__/i.test(tool)) return false;
  const t = squash(tool), n = squash(name); if (!n) return false;
  for (const x of t.startsWith('mcp_') ? [t, t.slice(4)] : [t]) if (x.startsWith(n + '_') || x.startsWith(`user_${n}_`)) return true;
  const short = name.toLowerCase().replace(/[^a-z0-9_.-]+/g, '_'); // VS Code keeps 13 characters of a longer name, and a number when two are alike
  return short.length > 13 && new RegExp(`^mcp_${squash(short.slice(0, 13))}_?\\d*_`).test(t);
}
