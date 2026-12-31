// Speed, errors and refusals, and what you did with an agent's edits, which no log holds. Agents that support OpenTelemetry
// send them here, to this computer only (POST /v1/logs, /v1/traces, /v1/metrics as JSON). Only the few numbers below are kept.
// Prompts, answers, names, addresses and accounts are never read out of what arrives, even when an agent sends them.
// Fields: code.claude.com/docs/en/monitoring-usage, learn.chatgpt.com/docs/config-file/config-advanced, docs.github.com
// (Copilot's OpenTelemetry reference), code.visualstudio.com/docs/agents/guides/monitoring-agents and geminicli.com/docs/cli/telemetry,
// read December 2026. Any other agent is read by OpenTelemetry's own names for calls to a model (gen_ai.*).
import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import type { Range } from './filters.ts';
import { slugOf } from './newcomers.ts';

// call: an answer (ms: the wait until it began). error, refusal: a call that gave none. edit: 1 kept, 0 undone by you.
// survive: the share of an edit still there later. vote: 1 thumbs up, 0 down
type Kind = 'call' | 'error' | 'refusal' | 'edit' | 'survive' | 'vote';
type Row = { kind: Kind; ms?: number | null; value?: number | null; model?: string | null; key?: string };
type Seen = { name: string; at: Record<string, any>; failed: boolean };

const plain = (v: any): any => v == null ? undefined : 'stringValue' in v ? v.stringValue : 'intValue' in v ? Number(v.intValue) : 'doubleValue' in v ? Number(v.doubleValue) : 'boolValue' in v ? v.boolValue : v.arrayValue ? (v.arrayValue.values ?? []).map(plain) : undefined;
const attrs = (l: any): Record<string, any> => Object.fromEntries((Array.isArray(l) ? l : []).filter(a => typeof a?.key === 'string').map(a => [a.key, plain(a.value)]));
const num = (v: any): number | null => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null; };
const yes = (v: any) => v === true || v === 'true';
const EDITS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;

function rowOf({ name, at, failed }: Seen): Row | null {
  const model = at.model ?? at['gen_ai.response.model'] ?? at['gen_ai.request.model'] ?? at.model_name, key = at.request_id ?? at.client_request_id;
  switch (name.replace(/^claude_code\./, 'claude.')) {
    case 'claude.api_request': return at.request_status === 'failed' ? { kind: 'error', model, key } : { kind: 'call', ms: num(at.ttft_ms), model, key };
    case 'claude.api_error': return { kind: 'error', model, key };
    case 'claude.api_refusal': return yes(at.server_fallback_hop) ? null : { kind: 'refusal', model, key }; // answered by another model: you never saw it
    case 'claude.tool_decision': return EDITS.test(at.tool_name) && /^user/.test(at.source ?? '') ? { kind: 'edit', value: at.decision === 'accept' ? 1 : 0, key: at.tool_use_id } : null;
    case 'claude.feedback_survey': { const v = /good|fine|great/i.test(at.response) ? 1 : /bad|poor/i.test(at.response) ? 0 : null; return at.event_type === 'responded' && at.survey_type === 'session' && v !== null ? { kind: 'vote', value: v, key: at.appearance_id } : null; }
    case 'codex.sse_event': return at['event.kind'] !== 'response.completed' ? null : at['error.message'] ? { kind: 'error', model } : { kind: 'call', ms: num(at.ttft_ms), model };
    case 'codex.api_request': return at['error.message'] || (num(at['http.response.status_code']) ?? 0) >= 400 ? { kind: 'error', model } : null; // one that worked is told by the event above
    case 'gemini_cli.api_response': return { kind: 'call', ms: null, model };
    case 'gemini_cli.api_error': return { kind: 'error', model };
    case 'copilot_chat.edit.feedback': return /^(accepted|rejected)$/.test(at.outcome) ? { kind: 'edit', value: at.outcome === 'accepted' ? 1 : 0 } : null;
    case 'copilot_chat.inline.done': return typeof at.accepted === 'boolean' ? { kind: 'edit', value: +at.accepted } : null;
    case 'copilot_chat.edit.survival': { const v = num(at.survival_rate_no_revert); return v === null || yes(at.did_branch_change) ? null : { kind: 'survive', value: Math.min(1, v), key }; } // measured several times: the last one stays
    case 'copilot_chat.user.feedback': { const v = /up|positive|helpful/i.test(at.rating) && !/un/i.test(at.rating) ? 1 : /down|negative|unhelpful/i.test(at.rating) ? 0 : null; return v === null ? null : { kind: 'vote', value: v, key }; }
  }
  return null;
}
// A call to a model as a span, by the standard names. Claude Code's and Codex's own spans say what their events do, so those are left.
function rowOfSpan({ name, at, failed }: Seen): Row | null {
  if (/^(claude_code|codex)[._]/.test(name) || !/^(chat|text_completion|generate_content)$/.test(at['gen_ai.operation.name'] ?? '')) return null;
  const model = at['gen_ai.response.model'] ?? at['gen_ai.request.model'], ends = [at['gen_ai.response.finish_reasons']].flat().join();
  if (/refusal|content_filter/.test(ends)) return { kind: 'refusal', model };
  if (failed || at['error.type']) return { kind: 'error', model };
  const s = num(at['gen_ai.response.time_to_first_chunk']) ?? num(at['gen_ai.server.time_to_first_token']);
  return { kind: 'call', ms: num(at['copilot_chat.time_to_first_token']) ?? (s === null ? null : s * 1000), model };
}

const KNOWN: [RegExp, string][] = [[/^claude[-_ ]?code/i, 'claude-code'], [/^codex/i, 'codex'], [/copilot/i, 'copilot'], [/^gemini[-_ ]?cli/i, 'gemini']];
// kind: which signal. known: turns the name an agent gives itself into the one KAUTION lists it by, when it has it
export function receive(db: Db, kind: 'logs' | 'traces' | 'metrics', body: any, known: (name: string) => string | null = () => null, now = Date.now()): number {
  if (kind === 'metrics') return 0; // totals of what the events above say one by one
  const rows: any[] = [], outer = kind === 'logs' ? 'resourceLogs' : 'resourceSpans', inner = kind === 'logs' ? 'scopeLogs' : 'scopeSpans', leaf = kind === 'logs' ? 'logRecords' : 'spans';
  for (const r of Array.isArray(body?.[outer]) ? body[outer] : []) {
    const res = attrs(r?.resource?.attributes), service = String(res['service.name'] ?? '').slice(0, 80), agent = KNOWN.find(([re]) => re.test(service))?.[1] ?? known(service) ?? slugOf(service);
    if (!agent || /^unknown[-_]service/.test(service)) continue;
    for (const s of Array.isArray(r.scopeLogs ?? r.scopeSpans) ? r[inner] ?? [] : []) for (const o of Array.isArray(s?.[leaf]) ? s[leaf] : []) {
      const at = attrs(o.attributes), said = String(o.eventName || at['event.name'] || plain(o.body) || o.name || ''), name = agent === 'claude-code' && !said.includes('.') ? `claude_code.${said}` : said;
      const seen = { name, at, failed: o.status?.code === 2 || o.status?.code === 'STATUS_CODE_ERROR' }, row = kind === 'logs' ? rowOf(seen) : rowOfSpan(seen); if (!row) continue;
      const nano = String(o.startTimeUnixNano ?? o.timeUnixNano ?? o.observedTimeUnixNano ?? ''), t = Number(nano) / 1e6, ts = t > 1e12 && t < now + 86_400_000 ? Math.round(t) : now;
      const sid = at['session.id'] && agent !== 'copilot' ? at['session.id'] : at['gen_ai.conversation.id'] ?? at['conversation.id'] ?? at.conversation_id ?? null; // Copilot's session.id is the VS Code window's
      const id = createHash('sha256').update([agent, row.kind, row.key ?? o.spanId ?? `${nano}:${sid}:${at['event.sequence'] ?? ''}:${row.value ?? row.ms ?? ''}`].join('|')).digest('hex').slice(0, 32);
      rows.push([id, ts, agent, sid === null ? null : String(sid).slice(0, 200), typeof row.model === 'string' && row.model ? row.model.replace(/\[1m\]$/, '').slice(0, 120) : null, row.kind, row.ms ?? null, row.value ?? null]);
    }
  }
  if (!rows.length) return 0;
  const put = db.prepare('INSERT OR REPLACE INTO telemetry VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN IMMEDIATE'); try { for (const r of rows) put.run(...r as [any]); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return rows.length;
}

export type Speed = { speed: { calls: number; typical: number | null; slow: number | null }; service: { calls: number; errors: number; refused: number }; edits: { all: number; kept: number }; survive: { n: number; share: number | null }; votes: { all: number; good: number } };
const FEW = 20; // the slowest 5% of fewer says nothing
function sum(l: any[]): Speed {
  const n = (k: Kind) => l.filter(r => r.kind === k).length, waits = l.filter(r => r.kind === 'call' && r.ms != null).map(r => r.ms).sort((a, b) => a - b), at = (p: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * p))] ?? null;
  const stay = l.filter(r => r.kind === 'survive');
  return { speed: { calls: waits.length, typical: at(0.5), slow: waits.length >= FEW ? at(0.95) : null }, service: { calls: n('call') + n('error'), errors: n('error'), refused: n('refusal') },
    edits: { all: n('edit'), kept: l.filter(r => r.kind === 'edit' && r.value).length }, survive: { n: stay.length, share: stay.length ? stay.reduce((s, r) => s + r.value, 0) / stay.length : null }, votes: { all: n('vote'), good: l.filter(r => r.kind === 'vote' && r.value).length } };
}

// What was sent, for the Performance page's filters. A row belongs to the session it names, so a custom agent that runs on
// another's engine keeps its own; one whose session isn't known counts under the agent that sent it.
export function speeds(db: Db, r: Range = {}) {
  const w: string[] = [], a: any[] = []; if (r.from != null) { w.push('t.ts >= ?'); a.push(r.from); } if (r.to != null) { w.push('t.ts < ?'); a.push(r.to); }
  const own = new Map<string, any>(); for (const s of db.prepare("SELECT id, agent, project_path project, coalesce(label_sens, 'Internal') label FROM sessions").all() as any[]) { own.set(s.id, s); const cut = String(s.id).split(':').at(-1)!; if (cut !== s.id && cut.length > 7) own.set(cut, s); }
  const rows = (db.prepare(`SELECT t.* FROM telemetry t ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`).all(...a) as any[]).map(t => { const s = t.session_id ? own.get(t.session_id) : null; return { ...t, agent: s?.agent ?? t.agent, project: s?.project ?? null, label: s?.label ?? null }; })
    .filter(t => (!r.agent || t.agent === r.agent) && (!r.project || t.project === r.project) && (!r.label || t.label === r.label));
  const by = (k: 'agent' | 'model' | 'project') => { const g = new Map<string, any[]>(); for (const t of rows) if (t[k]) g.get(t[k])?.push(t) ?? g.set(t[k], [t]); return new Map([...g].map(([key, l]) => [key, sum(l)])); };
  const last = db.prepare('SELECT agent, max(ts) last FROM telemetry GROUP BY agent ORDER BY last DESC').all() as any[];
  return { last: last[0]?.last ?? null, senders: last.map(x => ({ agent: x.agent as string, last: x.last as number })), all: sum(rows), byAgent: by('agent'), byModel: by('model'), byProject: by('project') };
}

// How to turn it on in each agent. KAUTION shows this; it never changes an agent's settings itself. Prompts stay switched off.
export function telemetryWays(port: number, os: NodeJS.Platform = process.platform): { id: string; name: string; file: string | null; note: string; text: string }[] {
  const url = `http://127.0.0.1:${port}`, j = (v: any) => JSON.stringify(v, null, 2), set = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => os === 'win32' ? `$env:${k} = '${v}'` : `export ${k}=${v}`).join('\n');
  return [
    { id: 'claude-code', name: 'Claude Code', file: '~/.claude/settings.json', note: 'Add these to the “env” part of the file, then start a new session.', text: j({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${url}/v1/logs` } }) },
    { id: 'codex', name: 'Codex', file: '~/.codex/config.toml', note: 'Add this to the file, then restart Codex. The last line stops the usage totals Codex otherwise sends to its maker; leave it out to keep that as it is.', text: `[otel]\nlog_user_prompt = false\nexporter = { otlp-http = { endpoint = "${url}/v1/logs", protocol = "json" } }\nmetrics_exporter = "none"` },
    { id: 'copilot', name: 'Copilot in VS Code', file: 'User settings (JSON)', note: 'Open the Command Palette, choose “Preferences: Open User Settings (JSON)”, and add these. Copilot also reports which edits you kept.', text: j({ 'github.copilot.chat.otel.enabled': true, 'github.copilot.chat.otel.exporterType': 'otlp-http', 'github.copilot.chat.otel.otlpEndpoint': url, 'github.copilot.chat.otel.captureContent': false, 'chat.agentHost.otel.enabled': true, 'chat.agentHost.otel.exporterType': 'otlp-http', 'chat.agentHost.otel.otlpEndpoint': url, 'chat.agentHost.otel.captureContent': false }) },
    { id: 'copilot-cli', name: 'Copilot CLI', file: null, note: 'Run these in the terminal you start Copilot from. They last until you close it.', text: set({ OTEL_EXPORTER_OTLP_ENDPOINT: url, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', COPILOT_OTEL_ENABLED: 'true' }) },
    { id: 'gemini', name: 'Gemini CLI', file: '~/.gemini/settings.json', note: 'Add this to the file. It turns prompt logging off, which is on unless you say so. Gemini CLI reports errors but not how long an answer takes to begin.', text: j({ telemetry: { enabled: true, target: 'local', useCollector: true, otlpEndpoint: url, otlpProtocol: 'http', logPrompts: false } }) },
    { id: 'other', name: 'Any other agent', file: null, note: 'For an agent that supports OpenTelemetry. Look for its telemetry settings, or run these in the terminal you start it from.', text: set({ OTEL_EXPORTER_OTLP_ENDPOINT: url, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' }) },
  ];
}
