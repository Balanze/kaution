// Tokens, and what they would cost. Dollars are in `cost` only.
import { usage } from '../usage.ts';
import { agentName, AGENT, DATES, filters, head, JSON_OPT, LIMIT, limit, nameOf, out, PROJECT, s, show, tip, type Command, type Ctx } from './kit.ts';
import { num } from '../../web/ui.js';

const BY = ['day', 'project', 'agent', 'model'], by = { by: { value: 'what', about: `Group by ${BY.join(', ')}`, of: BY } }, pct = (n: number, of: number) => of ? `${Math.round(n / of * 100)}%` : null;
const title: Record<string, string> = { day: 'Day', project: 'Project', agent: 'Agent', model: 'Model' };
const label = (c: Ctx, k: string, key: string) => k === 'agent' ? agentName(key) : k === 'project' ? nameOf(c.db, key) ?? key : key;
const usd = (n: number) => n > 0 && n < 0.01 ? '<$0.01' : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default [
  { name: 'usage', group: 'MEASURE', lines: [['usage', 'Tokens by day, project, agent or model']], more: 'The last 30 days by day, unless you say otherwise.', opts: { ...by, ...PROJECT, ...AGENT, ...DATES, ...LIMIT, ...JSON_OPT }, examples: ['kaution usage', 'kaution usage --by project --since month', 'kaution usage --by model --agent codex --json'],
    run(c) {
      const f = filters(c, '30d'), k = c.flags.by ?? 'day', u = usage(c.db, f), rows = k === 'day' ? u.days.map(d => ({ key: d.day, ...d })).reverse() : k === 'project' ? u.byProject : k === 'agent' ? u.byAgent : u.byModel, list = rows.slice(0, limit(c.flags, 31)), t = u.total;
      const pick = (b: any) => ({ sessions: b.sessions, input: b.input, output: b.output, cacheRead: b.cacheRead, cacheWrite: b.cacheWrite, tokens: b.tokens, estimated: b.estimated });
      out(c, { by: k, total: pick(t), rows: list.map(b => ({ [k]: b.key, ...pick(b) })) }, () => {
        head(c, `${num(t.tokens)} tokens in ${s(t.sessions, 'session')}`, f.said);
        show(c, [{ h: title[k], grow: true }, { h: 'Sessions', right: true }, { h: 'New input', right: true, drop: 3 }, { h: 'Output', right: true, drop: 1 }, { h: 'From cache', right: true, drop: 2 }, { h: 'Tokens', right: true }, { h: 'Share', right: true }], list.map(b => [label(c, k, b.key), b.sessions, num(b.input + b.cacheWrite), num(b.output), num(b.cacheRead), num(b.tokens), pct(b.tokens, t.tokens)]), `No tokens recorded, ${f.said}.`);
        if (list.length < rows.length) tip(c, `${rows.length - list.length} more: --limit ${rows.length}`);
        if (t.estimated) tip(c, `${num(t.estimated)} of these are estimated from text: the agent records none.`);
      });
    } },
  { name: 'cost', group: 'MEASURE', lines: [['cost', 'Estimated cost by project, agent or model']], more: 'At each maker\'s published prices. An estimate, never a bill: a subscription or a discount is not in any log. A model with no published price is named and left out, never guessed.', opts: { ...by, ...PROJECT, ...AGENT, ...DATES, ...LIMIT, ...JSON_OPT }, examples: ['kaution cost', 'kaution cost --by model --since month', 'kaution cost --by day --project shop-api'],
    run(c) {
      const f = filters(c, '30d'), k = c.flags.by ?? 'project', r = c.api.costs(f), rows: any[] = k === 'day' ? r.days.map(d => ({ key: d.day, cost: d.tokens, tokens: null, sessions: null, unpriced: null })).reverse() : k === 'project' ? r.byProject : k === 'agent' ? r.byAgent : r.byModel, list = rows.slice(0, limit(c.flags, 31));
      out(c, { by: k, currency: 'USD', estimate: true, total: r.total.cost, rows: list.map(b => ({ [k]: b.key, cost: b.cost, ...(k === 'day' ? {} : { tokens: b.tokens, sessions: b.sessions, unpricedTokens: b.unpriced }) })), noPrice: r.missing, pricesChecked: r.checked }, () => {
        head(c, `About ${usd(r.total.cost)}`, f.said); const none = (b: any) => b.unpriced && b.unpriced === b.tokens;
        show(c, [{ h: title[k], grow: true }, ...(k === 'day' ? [] : [{ h: 'Sessions', right: true, drop: 2 }, { h: 'Tokens', right: true, drop: 1 }]), { h: 'Cost', right: true }, { h: 'Share', right: true }], list.map(b => [label(c, k, b.key), ...(k === 'day' ? [] : [b.sessions, num(b.tokens)]), none(b) ? { v: 'no price', c: 'yellow' as const } : usd(b.cost), none(b) ? null : pct(b.cost, r.total.cost)]), `No tokens recorded, ${f.said}.`);
        if (list.length < rows.length) tip(c, `${rows.length - list.length} more: --limit ${rows.length}`);
        if (r.missing.length) tip(c, `Left out, as no price is published: ${r.missing.map(m => `${m.model} (${num(m.tokens)} tokens)`).join(', ')}.`);
        tip(c, `An estimate at published prices, checked ${r.checked}. Not a bill: subscriptions and discounts are not included.`);
      });
    } },
] satisfies Command[] as Command[];
