// Agents that keep sessions in a SQLite database. Each is opened read-only, and only the tables and columns that are
// there are asked for: an agent that changes its tables is then read as far as it still can be, never written to.
import { connectorTool } from '../names.ts';
import { basename, dirname, join, resolve, isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { paired, type Provider, type Parsed, type Rec, type Ctx, ls, isFile, json, jsonl, sqlite, hasTable, cols, ms, n, textOf, est, pathOf, parseMaybe } from './generic.ts';
import { clawEvents, CLAW, unzstd, hostChats, hostRoots, hostChat } from './agents-files.ts';
import { hermesHome } from '../agent-homes.ts';
import { editorUserDir } from '../platform.ts';

const env = (c: Ctx, k: string) => c.env[k] && String(c.env[k]).trim() ? String(c.env[k]).trim() : null;
const all = (db: DatabaseSync, sql: string, ...a: any[]): any[] => db.prepare(sql).all(...a) as any[];
const str = (v: unknown) => v == null ? '' : typeof v === 'string' ? v : Buffer.isBuffer(v) || v instanceof Uint8Array ? Buffer.from(v as Uint8Array).toString('utf8') : String(v);
const obj = (v: unknown) => parseMaybe(str(v)) ?? {};

// --- OpenCode and Kilo's CLI: sessions, messages and parts, in either generation of their tables ------------------
function opencodeDb(agent: string, file: string): Parsed[] {
  return sqlite(file, db => {
    const v2 = hasTable(db, 'session_v2') && hasTable(db, 'session_message');
    const sTable = v2 ? 'session_v2' : hasTable(db, 'session') ? 'session' : null;
    if (!sTable) return [];
    const sc = cols(db, sTable);
    const sessions = all(db, `SELECT id, CAST(directory AS BLOB) directory, CAST(title AS BLOB) title, time_created${sc.has('parent_id') ? ', parent_id' : ''} FROM ${sTable}`);
    const msgs = v2 ? all(db, 'SELECT session_id, id, time_created, CAST(data AS BLOB) data FROM session_message ORDER BY time_created, seq')
      : hasTable(db, 'message') ? all(db, 'SELECT session_id, id, time_created, CAST(data AS BLOB) data FROM message ORDER BY time_created, id') : [];
    const pTable = v2 ? 'session_part' : 'part';
    const parts = hasTable(db, pTable) ? all(db, `SELECT message_id, CAST(data AS BLOB) data FROM ${pTable} ORDER BY message_id${v2 ? ', ordinal' : ', id'}`) : [];
    const partsOf = new Map<string, any[]>();
    for (const p of parts) (partsOf.get(p.message_id) ?? partsOf.set(p.message_id, []).get(p.message_id)!).push(obj(p.data));
    const by = new Map<string, any[]>();
    for (const m of msgs) (by.get(m.session_id) ?? by.set(m.session_id, []).get(m.session_id)!).push(m);
    return sessions.map(s => {
      const sid = `${agent}:${s.id}`, recs: Rec[] = [];
      for (const m of by.get(s.id) ?? []) toRecs(sid, String(m.id), ms(m.time_created), obj(m.data), partsOf.get(m.id) ?? [], recs);
      return { sid, cwd: str(s.directory) || null, title: str(s.title) || null, started: ms(s.time_created), parent: s.parent_id ? `${agent}:${s.parent_id}` : null, recs };
    });
  }, [] as Parsed[]);
}
// One OpenCode message, from the database or its older one-file-a-message store.
function toRecs(sid: string, mid: string, ts: number | null, d: any, parts: any[], recs: Rec[]) {
  const id = `${sid}:${mid}`, at = ts ?? ms(d.time?.created), text = parts.filter(p => p.type === 'text' && !p.synthetic).map(p => p.text).join('\n') || textOf(d.content);
  if (d.role === 'user') { if (text) recs.push({ k: 'prompt', id, ts: at, text }); return; }
  if (d.role !== 'assistant') return;
  if (text) recs.push({ k: 'reply', id: id + ':r', ts: at, text });
  parts.forEach((p, j) => p.type === 'tool' && recs.push({ k: 'tool', id: p.callID ? `${sid}:${p.callID}` : `${id}:t${j}`, ts: at, name: p.tool ?? p.name ?? 'tool', args: p.state?.input, end: ms(p.state?.time?.end), failed: p.state?.status === 'error', output: p.state && { text: p.state.output, exit: p.state.metadata?.exit } }));
  const t = d.tokens, u = d.usage, model = d.modelID ?? d.model?.id ?? (typeof d.model === 'string' ? d.model : null);
  if (t) recs.push({ k: 'usage', id, ts: at, model, input: n(t.input), output: n(t.output) + n(t.reasoning), cacheRead: n(t.cache?.read), cacheWrite: n(t.cache?.write) });
  else if (u) recs.push({ k: 'usage', id, ts: at, model, input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) });
}
const opencodeDir = (c: Ctx) => env(c, 'OPENCODE_DATA_DIR') ?? join(c.data, 'opencode');
const opencode: Provider = {
  id: 'opencode', name: 'OpenCode', cli: ['opencode'],
  roots: c => [[opencodeDir(c), 'sessions']],
  files: c => {
    const d = opencodeDir(c), prefix = env(c, 'OPENCODE_DB_PREFIX') ?? 'opencode', store = join(d, 'storage', 'session');
    return [...ls(d).filter(f => f.startsWith(prefix) && f.endsWith('.db')).map(f => join(d, f)),
      ...ls(store).flatMap(p => ls(join(store, p)).filter(f => f.endsWith('.json')).map(f => join(store, p, f)))];
  },
  parse(file) {
    if (file.endsWith('.db')) return opencodeDb('opencode', file);
    // the older store: storage/session/<project>/<id>.json, storage/message/<id>/*.json, storage/part/<message>/*.json
    const meta = json(file); if (!meta?.id) return [];
    const storage = dirname(dirname(dirname(file))), sid = `opencode:${meta.id}`, recs: Rec[] = [];
    const mdir = join(storage, 'message', meta.id);
    const msgs = ls(mdir).filter(f => f.endsWith('.json')).map(f => json(join(mdir, f))).filter(Boolean).sort((a: any, b: any) => n(a.time?.created) - n(b.time?.created));
    for (const m of msgs) { const pdir = join(storage, 'part', m.id); toRecs(sid, m.id, ms(m.time?.created), m, ls(pdir).sort().map(f => json(join(pdir, f))).filter(Boolean), recs); }
    return [{ sid, cwd: meta.directory, title: meta.title, started: ms(meta.time?.created), parent: meta.parentID ? `opencode:${meta.parentID}` : null, recs }];
  },
};
const kiloDir = (c: Ctx) => join(c.data, 'kilo');
const kiloCli: Provider = {
  id: 'kilo-code', name: 'Kilo Code', cli: ['kilo', 'kilocode'],
  roots: c => [[kiloDir(c), 'sessions']],
  files: c => ls(kiloDir(c)).filter(f => f.startsWith('kilo') && f.endsWith('.db')).map(f => join(kiloDir(c), f)),
  parse: f => opencodeDb('kilo-code', f),
};

// --- Crush: a list of projects, each with its own .crush/crush.db ------------------------------------------------
const crushList = (c: Ctx) => env(c, 'CRUSH_GLOBAL_DATA') ? join(env(c, 'CRUSH_GLOBAL_DATA')!, 'projects.json')
  : c.os === 'win32' ? join(c.env.LOCALAPPDATA ?? join(c.home, 'AppData', 'Local'), 'crush', 'projects.json') : join(c.data, 'crush', 'projects.json');
const crush: Provider = {
  id: 'crush', name: 'Crush', cli: ['crush'],
  roots: c => [[crushList(c), 'project list']],
  files: c => {
    const r = json(crushList(c)), list: any[] = Array.isArray(r) ? r : Array.isArray(r?.projects) ? r.projects : r && typeof r === 'object' ? Object.values(r) : [];
    return list.filter(e => typeof e?.path === 'string').map(e => { const d = e.data_dir ?? '.crush'; return join(isAbsolute(d) ? d : resolve(e.path, d), 'crush.db'); }).filter(isFile);
  },
  parse(file) {
    const cwd = dirname(dirname(file)); // <project>/.crush/crush.db
    return sqlite(file, db => {
      if (!hasTable(db, 'sessions')) return [];
      const sc = cols(db, 'sessions'), mc = hasTable(db, 'messages') ? cols(db, 'messages') : new Set<string>();
      return all(db, `SELECT * FROM sessions${sc.has('parent_session_id') ? ' WHERE parent_session_id IS NULL' : ''}`).map(s => {
        const sid = `crush:${s.id}`, recs: Rec[] = [];
        const msgs = mc.size ? all(db, `SELECT * FROM messages WHERE session_id=? ORDER BY created_at`, s.id) : [];
        let model: string | null = null;
        for (const m of msgs) {
          const parts = obj(m.parts), ts = ms(m.created_at), id = `${sid}:${m.id}`;
          const list: any[] = Array.isArray(parts) ? parts : []; if (m.role !== 'assistant') paired(recs, list);
          const text = list.map(p => p?.data?.text ?? p?.text ?? '').filter(Boolean).join('\n');
          if (m.model) model = m.model;
          if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
          if (m.role === 'assistant') {
            if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
            list.forEach((p, j) => p?.type === 'tool_call' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: p.data?.name ?? 'tool', args: p.data?.input, call: p.data?.id }));
          }
        }
        const end = ms(s.updated_at) ?? ms(s.created_at);
        recs.push({ k: 'usage', id: `${sid}:total`, ts: end, model, input: n(s.prompt_tokens), output: n(s.completion_tokens) });
        return { sid, cwd, title: s.title ?? null, model, started: ms(s.created_at), ended: end, recs };
      });
    }, [] as Parsed[]);
  },
};

// --- Goose: one sessions.db ----------------------------------------------------------------------------------------
const gooseDb = (c: Ctx) => env(c, 'GOOSE_PATH_ROOT') ? join(env(c, 'GOOSE_PATH_ROOT')!, 'data', 'sessions', 'sessions.db')
  : c.os === 'win32' ? join(c.env.APPDATA ?? join(c.home, 'AppData', 'Roaming'), 'Block', 'goose', 'sessions', 'sessions.db') : join(c.data, 'goose', 'sessions', 'sessions.db');
const goose: Provider = {
  id: 'goose', name: 'Goose', apps: ['Goose'], cli: ['goose'],
  roots: c => [[dirname(gooseDb(c)), 'sessions']],
  files: c => isFile(gooseDb(c)) ? [gooseDb(c)] : [],
  parse: file => sqlite(file, db => {
    if (!hasTable(db, 'sessions')) return [];
    const ledger = hasTable(db, 'usage_ledger'), msgs = hasTable(db, 'messages');
    return all(db, 'SELECT * FROM sessions').map(s => {
      const sid = `goose:${s.id}`, recs: Rec[] = [], model = obj(s.model_config_json).model_name ?? null;
      for (const m of msgs ? all(db, 'SELECT * FROM messages WHERE session_id=? ORDER BY created_timestamp', s.id) : []) {
        const items: any[] = Array.isArray(obj(m.content_json)) ? obj(m.content_json) : []; if (m.role !== 'assistant') paired(recs, items); const ts = ms(m.created_timestamp), id = `${sid}:${m.message_id ?? m.id ?? ts}`;
        const text = items.filter(x => x.type === 'text').map(x => x.text).join('\n');
        if (m.role === 'user' && text && !items.some(x => x.type === 'toolResponse')) recs.push({ k: 'prompt', id, ts, text });
        if (m.role === 'assistant') {
          if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
          items.forEach((x, j) => x.type === 'toolRequest' && recs.push({ k: 'tool', id: x.id ? `${sid}:${x.id}` : `${id}:t${j}`, ts, name: x.toolCall?.value?.name ?? 'tool', args: x.toolCall?.value?.arguments, call: x.id }));
        }
      }
      const rows = ledger ? all(db, 'SELECT * FROM usage_ledger WHERE session_id=? ORDER BY created_timestamp, id', s.id) : [];
      for (const r of rows) recs.push({ k: 'usage', id: `${sid}:ledger:${r.id}`, ts: ms(r.created_timestamp), model: r.model || model, input: Math.max(0, n(r.input_tokens) - n(r.cache_read_tokens) - n(r.cache_write_tokens)), output: n(r.output_tokens), cacheRead: n(r.cache_read_tokens), cacheWrite: n(r.cache_write_tokens) });
      if (!rows.length && (n(s.accumulated_input_tokens) || n(s.accumulated_output_tokens))) recs.push({ k: 'usage', id: `${sid}:total`, ts: ms(s.updated_at) ?? ms(s.created_at), model, input: n(s.accumulated_input_tokens), output: n(s.accumulated_output_tokens) });
      return { sid, cwd: s.working_dir || null, group: 'Goose', title: s.name ?? null, model, started: ms(s.created_at), ended: ms(s.updated_at), recs };
    });
  }, [] as Parsed[]),
};

// --- Cursor (the editor): every chat in User/globalStorage/state.vscdb, as composerData and bubbleId keys --------
// Each workspace's own state.vscdb says which chats were opened in it, and its workspace.json which folder that is.
function cursorFolders(user: string): Map<string, string> {
  const map = new Map<string, string>(), ws = join(user, 'workspaceStorage');
  for (const h of ls(ws)) {
    const folder = pathOf(json(join(ws, h, 'workspace.json'))?.folder);
    if (!folder) continue;
    sqlite(join(ws, h, 'state.vscdb'), db => {
      for (const key of ['composer.composerData', 'composer.composerHeaders']) {
        const row = db.prepare('SELECT value FROM ItemTable WHERE key=?').get(key) as any;
        for (const c of obj(row?.value).allComposers ?? []) if (c?.composerId) map.set(c.composerId, folder);
      }
    }, undefined);
  }
  return map;
}
// What a tool was given. Since 3.x the arguments may be empty or not JSON, with the command or file beside them, and an edit
// names the file's text before and after: only the lines that differ are kept, with enough around them to be found once.
function cursorArgs(r: any, kept: (id: unknown) => string | null): any {
  const o = (v: unknown) => { const x = obj(v); return typeof x === 'object' ? x : {}; }, raw = o(r.args), p = o(r.params), path = p.targetFile ?? p.relativeWorkspacePath, res = o(r.result);
  const args = Object.keys(raw).length ? raw : p.command ? { command: p.command, description: p.commandDescription } : path ? { file_path: path } : Object.keys(p).length ? p : r.args;
  const before = kept(res.beforeContentId), after = kept(res.afterContentId);
  if (!path || before == null || after == null || before === after) return args;
  if (!before) return { file_path: path, content: after };
  const a = before.split('\n'), b = after.split('\n'); let top = 0, end = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const cut = (l: string[]) => l.slice(top, l.length - end).join('\n');
  while ((top || end) && (!cut(a) || before.indexOf(cut(a)) !== before.lastIndexOf(cut(a)))) { if (top) top--; if (end) end--; }
  return { file_path: path, old_string: cut(a), new_string: cut(b) };
}
const cursorUser = (c: Ctx) => editorUserDir('Cursor', c.os, c.home, c.env);
const cursor: Provider = {
  id: 'cursor', name: 'Cursor', apps: ['Cursor'], ext: [],
  roots: c => [[join(cursorUser(c), 'globalStorage', 'state.vscdb'), 'chats'], ...hostRoots(c)],
  files: c => { const f = join(cursorUser(c), 'globalStorage', 'state.vscdb'); return [...(isFile(f) ? [f] : []), ...hostChats(c)]; },
  parse(file, c) {
    if (file.endsWith('.jsonl')) return hostChat(file, c);
    const folders = cursorFolders(dirname(dirname(file)));
    return sqlite(file, db => {
      if (!hasTable(db, 'cursorDiskKV')) return [];
      const heads = new Map<string, any>();
      for (const r of all(db, "SELECT substr(key, 14) id, value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;'")) heads.set(r.id, obj(r.value));
      const by = new Map<string, Rec[]>(), asked = new Map<string, string>(), drop = new Map<string, Set<string>>();
      const kept = (id: unknown): string | null => typeof id === 'string' ? (db.prepare('SELECT CAST(value AS TEXT) v FROM cursorDiskKV WHERE key=?').get(id) as any)?.v ?? null : null;
      for (const r of all(db, `SELECT key, json_extract(value,'$.type') type, json_extract(value,'$.text') text, json_extract(value,'$.createdAt') at,
          json_extract(value,'$.tokenCount.inputTokens') tin, json_extract(value,'$.tokenCount.outputTokens') tout, json_extract(value,'$.modelInfo.modelName') model,
          json_extract(value,'$.toolFormerData.name') tool, json_extract(value,'$.toolFormerData.rawArgs') args, json_extract(value,'$.toolFormerData.status') status,
          json_extract(value,'$.toolFormerData.params') params, json_extract(value,'$.toolFormerData.additionalData.reviewData.serverId') server, json_extract(value,'$.toolFormerData.additionalData.reviewData.toolName') called,
          json_extract(value,'$.toolFormerData.result') result
          FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND json_valid(value) ORDER BY rowid`)) {
        // a turn's steps share its id: "<turn>/s:0", "<turn>/t:<call>", so all of what follows the chat's is the step's
        const [, comp, ...rest] = String(r.key).split(':'), bubble = rest.join(':');
        if (!comp || /[\r\n]/.test(comp)) continue;
        const sid = `cursor:${comp}`, recs = by.get(sid) ?? by.set(sid, []).get(sid)!, id = `${sid}:${bubble}`, ts = ms(r.at) ?? ms(heads.get(comp)?.createdAt), text = str(r.text);
        if (rest.length > 1) { const was = `${sid}:${rest[0]}`, d = drop.get(sid) ?? drop.set(sid, new Set()).get(sid)!; for (const x of [was, was + ':r', was + ':t']) d.add(x); } // how these were recorded before: all of a turn's steps as one
        if (r.type === 1) { if (text) { recs.push({ k: 'prompt', id, ts, text }); asked.set(sid, text); } continue; }
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        // a connector's call: Cursor keeps which connector and tool beside it
        const mcp = r.tool && /mcp/i.test(r.tool) ? { server: r.server, serverName: obj(r.params).tools?.[0]?.serverName, toolName: r.called ?? obj(r.params).tools?.[0]?.name } : null;
        const args = mcp || !r.tool ? r.args : cursorArgs(r, kept);
        if (r.tool) recs.push({ k: 'tool', id: id + ':t', ts, name: mcp ? connectorTool(r.tool, mcp) : /^edit_file_v/.test(r.tool) && args?.content ? 'Write' : r.tool, args, failed: r.status === 'error', output: /^run_terminal/.test(r.tool) ? obj(r.result) : /^edit_file/.test(r.tool) ? undefined : r.result ?? undefined });
        const model = r.model && r.model !== 'default' ? r.model : null;
        if (n(r.tin) || n(r.tout)) recs.push({ k: 'usage', id, ts, model, input: n(r.tin), output: n(r.tout) });
        else if (text) { recs.push({ k: 'usage', id, ts, model: model ?? 'cursor-auto', input: est(asked.get(sid) ?? ''), output: est(text), estimated: true }); asked.delete(sid); }
      }
      return [...by].map(([sid, recs]) => { const comp = sid.slice(7), h = heads.get(comp) ?? {}; return { sid, cwd: folders.get(comp) ?? null, group: 'Cursor chats', title: h.name ?? null, started: ms(h.createdAt), ended: ms(h.lastUpdatedAt), recs, drop: [...drop.get(sid) ?? []] }; });
    }, [] as Parsed[]);
  },
};

// --- OpenClaw's newer store: <agent>/agent/openclaw-agent.sqlite, the same events in a table ---------------------
const openclawDb: Provider = {
  id: 'openclaw', name: 'OpenClaw',
  roots: () => [],
  files: c => CLAW.flatMap(d => { const r = join(c.home, d, 'agents'); return ls(r).map(a => join(r, a, 'agent', 'openclaw-agent.sqlite')).filter(isFile); }),
  parse: file => sqlite(file, db => {
    if (!hasTable(db, 'transcript_events')) return [];
    const zipped = cols(db, 'transcript_events').has('event_zstd'), agent = basename(dirname(dirname(file)));
    return all(db, 'SELECT DISTINCT session_id FROM transcript_events').map(({ session_id }) => {
      const lines = all(db, `SELECT event_json${zipped ? ', event_zstd' : ''} FROM transcript_events WHERE session_id=? ORDER BY seq`, session_id)
        .map(r => { const t = r.event_json != null ? str(r.event_json) : r.event_zstd ? unzstd(Buffer.from(r.event_zstd)) : null; try { return t ? JSON.parse(t) : null; } catch { return null; } }).filter(Boolean);
      const sid = `openclaw:${lines.find(o => o.type === 'session')?.id ?? session_id}`, { recs, started, model } = clawEvents(sid, lines);
      return { sid, group: `OpenClaw ${agent}`, started, model, recs };
    });
  }, [] as Parsed[]),
};

// --- Hermes: ~/.hermes/state.db, and one per profile --------------------------------------------------------------
const hermes: Provider = {
  id: 'hermes', name: 'Hermes Agent', cli: ['hermes'],
  roots: c => [[hermesHome(c), 'sessions']],
  files: c => [join(hermesHome(c), 'state.db'), ...ls(join(hermesHome(c), 'profiles')).map(p => join(hermesHome(c), 'profiles', p, 'state.db'))].filter(isFile),
  parse: file => sqlite(file, db => {
    if (!hasTable(db, 'sessions')) return [];
    const msgs = hasTable(db, 'messages');
    return all(db, 'SELECT * FROM sessions').map(s => {
      const sid = `hermes:${s.id}`, recs: Rec[] = [];
      for (const m of msgs ? all(db, 'SELECT * FROM messages WHERE session_id=? ORDER BY timestamp, id', s.id) : []) {
        const id = `${sid}:${m.id}`, ts = ms(m.timestamp), text = str(m.content); if (m.role === 'tool') paired(recs, m);
        if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
        if (m.role === 'assistant') {
          if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
          const calls = obj(m.tool_calls);
          (Array.isArray(calls) ? calls : []).forEach((t: any, j: number) => recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: t.function?.name ?? 'tool', args: t.function?.arguments, call: t.id }));
        }
      }
      recs.push({ k: 'usage', id: `${sid}:total`, ts: ms(s.ended_at) ?? ms(s.started_at), model: s.model, input: n(s.input_tokens), output: n(s.output_tokens) + n(s.reasoning_tokens), cacheRead: n(s.cache_read_tokens), cacheWrite: n(s.cache_write_tokens) });
      return { sid, cwd: s.git_repo_root || s.cwd || null, group: 'Hermes', title: s.title, model: s.model, started: ms(s.started_at), ended: ms(s.ended_at), recs };
    });
  }, [] as Parsed[]),
};

// --- Quick Desktop: ~/.quickwork/<profile>/sessions/sessions.db, with tokens in metrics/metrics-<day>.jsonl -------
const quickHome = (c: Ctx) => resolve(env(c, 'QUICKWORK_HOME') ?? join(c.home, '.quickwork'));
const quickProfiles = (c: Ctx): { id: string; base: string }[] => {
  const root = quickHome(c), list = json(join(root, 'profiles.json'))?.entries;
  return Array.isArray(list) ? list.filter((e: any) => e?.id && e.data_path).map((e: any) => ({ id: String(e.id), base: isAbsolute(e.data_path) ? e.data_path : resolve(root, e.data_path) })) : [{ id: 'default', base: root }];
};
const quickdesk: Provider = {
  id: 'quickdesk', name: 'Quick Desktop', apps: ['Quick Desktop', 'QuickDesk'],
  roots: c => [[quickHome(c), 'sessions']],
  files: c => quickProfiles(c).flatMap(p => [join(p.base, 'sessions', 'sessions.db'), ...ls(join(p.base, 'metrics')).filter(f => /^metrics-.*\.jsonl$/.test(f)).map(f => join(p.base, 'metrics', f))]).filter(isFile),
  parse(file, c) {
    const profile = quickProfiles(c).find(p => file.startsWith(p.base))?.id ?? 'default', group = `Quick Desktop ${profile}`;
    if (file.endsWith('.jsonl')) {
      const by = new Map<string, Parsed>();
      jsonl(file).forEach((o, i) => {
        if (!o.session_id) return;
        const sid = `quickdesk:${o.session_id}`, s = by.get(sid) ?? by.set(sid, { sid, group, recs: [] }).get(sid)!, ts = ms(o._aws?.Timestamp);
        s.recs.push({ k: 'usage', id: `${sid}:${ts}:${o.Model}:${i}`, ts, model: o.Model, input: n(o.InputTokens), output: n(o.OutputTokens) });
      });
      return [...by.values()];
    }
    return sqlite(file, db => {
      if (!hasTable(db, 'sessions')) return [];
      const msgs = hasTable(db, 'session_messages');
      return all(db, 'SELECT * FROM sessions').filter(s => !s.deleted_at).map(s => {
        const sid = `quickdesk:${s.id}`, recs: Rec[] = [];
        (msgs ? all(db, 'SELECT * FROM session_messages WHERE session_id=? ORDER BY timestamp', s.id) : []).forEach((m, i) => {
          const id = `${sid}:m${i}`, ts = ms(m.timestamp), text = str(m.content);
          if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
          if (m.role === 'assistant' && text) recs.push({ k: 'reply', id, ts, text });
          const tools = parseMaybe(str(m.tool_names));
          (Array.isArray(tools) ? tools : str(m.tool_names).split(',').filter(Boolean)).forEach((t: string, j: number) => recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: String(t).trim() }));
        });
        return { sid, group, title: s.title, started: ms(s.created_at), recs };
      });
    }, [] as Parsed[]);
  },
};

// --- Forge: ~/.forge/.forge.db, each conversation's messages in one JSON column -----------------------------------
const forge: Provider = {
  id: 'forge', name: 'Forge', cli: ['forge'],
  roots: c => [[join(c.home, '.forge'), 'conversations']],
  files: c => { const f = join(c.home, '.forge', '.forge.db'); return isFile(f) ? [f] : []; },
  parse: file => sqlite(file, db => !hasTable(db, 'conversations') ? [] : all(db, 'SELECT * FROM conversations').map(r => {
    const sid = `forge:${r.conversation_id}`, ts = ms(r.updated_at) ?? ms(r.created_at), recs: Rec[] = [];
    (obj(r.context).messages ?? []).forEach((x: any, i: number) => {
      const m = x.message?.text ?? x.text ?? {}, id = `${sid}:${i}`, text = textOf(m.content);
      if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
      if (m.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        (m.tool_calls ?? []).forEach((t: any, j: number) => recs.push({ k: 'tool', id: t.call_id ? `${sid}:${t.call_id}` : `${id}:t${j}`, ts, name: t.name, args: t.arguments, call: t.call_id }));
      }
      const u = x.usage;
      if (u) { const cached = n(u.cached_tokens?.actual ?? u.cached_tokens); recs.push({ k: 'usage', id: id + ':u', ts, model: m.model, input: Math.max(0, n(u.prompt_tokens?.actual ?? u.prompt_tokens) - cached), output: n(u.completion_tokens?.actual ?? u.completion_tokens), cacheRead: cached }); }
    });
    return { sid, group: 'Forge', title: r.title, started: ms(r.created_at), ended: ts, recs: paired(recs, (obj(r.context).messages ?? []).filter((x: any) => (x.message?.text ?? x.text)?.role !== 'assistant')) };
  }), [] as Parsed[]),
};

// --- ZCode: ~/.zcode/cli/db/db.sqlite ------------------------------------------------------------------------------
const zcode: Provider = {
  id: 'zcode', name: 'ZCode', cli: ['zcode'],
  roots: c => [[join(c.home, '.zcode', 'cli'), 'sessions']],
  files: c => { const f = join(c.home, '.zcode', 'cli', 'db', 'db.sqlite'); return isFile(f) ? [f] : []; },
  parse: file => sqlite(file, db => {
    if (!hasTable(db, 'session') || !hasTable(db, 'model_usage')) return [];
    const tools = hasTable(db, 'tool_usage'), mc = hasTable(db, 'message') ? cols(db, 'message') : new Set<string>();
    return all(db, 'SELECT * FROM session').map(s => {
      const sid = `zcode:${s.id}`, recs: Rec[] = [];
      if (mc.has('session_id')) all(db, 'SELECT * FROM message WHERE session_id=?', s.id).forEach((m, i) => { const d = obj(m.data), t = d.metadata?.inputIntent?.text; if (t) recs.push({ k: 'prompt', id: `${sid}:m${m.id ?? i}`, ts: ms(m.time_created ?? m.created_at ?? d.time?.created), text: t }); });
      for (const u of all(db, 'SELECT * FROM model_usage WHERE session_id=? ORDER BY started_at', s.id)) {
        const ts = ms(u.started_at), read = n(u.cache_read_input_tokens), wrote = n(u.cache_creation_input_tokens);
        recs.push({ k: 'usage', id: `zcode:${u.id}`, ts, model: u.model_id, input: Math.max(0, n(u.input_tokens) - read - wrote), output: n(u.output_tokens) + n(u.reasoning_tokens), cacheRead: read, cacheWrite: wrote });
        if (tools && u.turn_id) all(db, 'SELECT * FROM tool_usage WHERE turn_id=?', u.turn_id).forEach((t, j) => recs.push({ k: 'tool', id: `zcode:${u.id}:t${j}`, ts: ms(t.started_at) ?? ts, name: t.tool_name }));
      }
      return { sid, cwd: s.directory || null, recs };
    });
  }, [] as Parsed[]),
};

// --- Zed's agent panel: threads/threads.db, each thread one JSON value, often zstd-compressed -----------------------
const zedDb = (c: Ctx) => c.os === 'darwin' ? join(c.home, 'Library', 'Application Support', 'Zed', 'threads', 'threads.db')
  : c.os === 'win32' ? join(c.env.LOCALAPPDATA ?? join(c.home, 'AppData', 'Local'), 'Zed', 'threads', 'threads.db') : join(c.data, 'zed', 'threads', 'threads.db');
const zed: Provider = {
  id: 'zed', name: 'Zed', apps: ['Zed'], cli: ['zed'],
  roots: c => [[dirname(zedDb(c)), 'threads']],
  files: c => isFile(zedDb(c)) ? [zedDb(c)] : [],
  parse: file => sqlite(file, db => !hasTable(db, 'threads') ? [] : all(db, 'SELECT id, summary, updated_at, data_type, data FROM threads').flatMap(r => {
    const raw = r.data_type === 'zstd' ? unzstd(Buffer.from(r.data)) : str(r.data);
    let t: any; try { t = raw ? JSON.parse(raw) : null; } catch { t = null; }
    if (!t) return [];
    const sid = `zed:${r.id}`, ts = ms(r.updated_at) ?? ms(t.updated_at), recs: Rec[] = [];
    (t.messages ?? []).forEach((m: any, i: number) => {
      const id = `${sid}:${m.id ?? i}`, user = m.User ?? (m.role === 'user' ? m : null), agent = m.Agent ?? (m.role === 'assistant' ? m : null);
      const blocks: any[] = (user ?? agent)?.content ?? (user ?? agent)?.segments ?? [];
      const text = blocks.map(b => b.Text ?? (b.type === 'text' ? b.text : '') ?? '').filter(Boolean).join('\n');
      if (user && text) recs.push({ k: 'prompt', id, ts, text });
      if (agent) {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        blocks.forEach((b, j) => b.ToolUse && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: b.ToolUse.name, args: b.ToolUse.input, call: b.ToolUse.id }));
        (agent.tool_uses ?? []).forEach((u: any, j: number) => recs.push({ k: 'tool', id: `${id}:u${j}`, ts, name: u.name, args: u.input, call: u.id }));
        const given = agent.tool_results; if (given && !Array.isArray(given)) for (const [k, v] of Object.entries<any>(given)) paired(recs, { tool_use_id: k, content: v?.content ?? v?.output }); else paired(recs, given);
      }
    });
    const u = t.cumulative_token_usage, model = t.model?.model ?? null;
    if (u) recs.push({ k: 'usage', id: `${sid}:total`, ts, model, input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) });
    return [{ sid, group: 'Zed', title: r.summary ?? t.title, model, ended: ts, recs }];
  }), [] as Parsed[]),
};

// --- Devin's CLI: ~/.local/share/devin/cli/transcripts/*.json, with the folder each ran in in sessions.db --------
const devinDir = (c: Ctx) => join(c.data, 'devin', 'cli');
const devin: Provider = {
  id: 'devin', name: 'Devin CLI', cli: ['devin'],
  roots: c => [[devinDir(c), 'sessions']],
  files: c => ls(join(devinDir(c), 'transcripts')).filter(f => f.endsWith('.json')).map(f => join(devinDir(c), 'transcripts', f)),
  parse(file) {
    const t = json(file); if (!t) return [];
    const id0 = t.session_id ?? basename(file, '.json'), sid = `devin:${id0}`, recs: Rec[] = [], model = t.agent?.model_name ?? null;
    const row = sqlite(join(dirname(dirname(file)), 'sessions.db'), db => hasTable(db, 'sessions') ? db.prepare('SELECT * FROM sessions WHERE id=?').get(id0) as any : null, null);
    (t.steps ?? []).forEach((s: any, i: number) => {
      const id = `${sid}:${s.step_id ?? i}`, ts = ms(s.timestamp ?? s.metadata?.created_at), text = textOf(s.message ?? s.content);
      if (s.source === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
      if (s.source === 'agent' || s.source === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        (s.tool_calls ?? []).forEach((c: any, j: number) => recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: c.function_name ?? c.name, args: c.arguments, call: c.tool_call_id ?? c.id }));
        paired(recs, s.observation ?? s.tool_results);
      }
      const m = s.metrics ?? s.metadata?.metrics;
      if (m) { const cached = n(m.cached_tokens); recs.push({ k: 'usage', id: id + ':u', ts, model: s.metadata?.generation_model ?? model, input: Math.max(0, n(m.prompt_tokens) - cached), output: n(m.completion_tokens), cacheRead: cached, cacheWrite: n(m.extra?.cache_creation_input_tokens) }); }
    });
    return [{ sid, cwd: row?.working_directory ?? null, title: row?.title ?? null, model, started: ms(row?.created_at), ended: ms(row?.last_activity_at), recs }];
  },
};

export const SQLITE_AGENTS: Provider[] = [opencode, kiloCli, crush, goose, cursor, openclawDb, hermes, quickdesk, forge, zcode, zed, devin];
