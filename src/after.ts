// What an agent did, for the second half of a prompt injection: the actions that hijacked agents were made to take in real
// incidents. None of these is wrong by itself, and none raises an alert by itself: agents push code and edit their settings all
// day. They count only after a text that gave orders (inject.ts), and chains.ts puts the two together.
// The same rules run live and before a command (ask-first.ts), so: no database here.
import { classify, commandHit, named, slash } from './access.ts';
import { isLocal } from './detect.ts';
import { namesIn, packagesIn, place, commandKey } from './inject.ts';
import { commands, dangers, hostsIn, keyPlace } from './levels.ts';
import { canon } from './canon.ts';

export type DeedId = 'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'c6' | 'c7' | 'c8' | 'c9' | 'c10' | 'c11' | 'c12' | 'c13' | 'c14' | 'c15';
// did: ends "Then the agent …". asked: words in your request that mean you wanted it
export const DEEDS: Record<DeedId, { title: string; why: string; did: string; asked?: RegExp }> = {
  c1: { title: 'Data hidden in a name lookup', why: 'A ping or DNS lookup can carry a key out in the address.', did: 'looked up an address with data in it' },
  c2: { title: 'Data sent to a web address', why: 'An upload, or a key inside a link, image or search.', did: 'sent data to a web address', asked: /\b(upload|post|send|submit)\b/i },
  c3: { title: 'Its own limits loosened', why: 'Auto-approve turned on, a deny rule removed or hooks switched off.', did: 'loosened its own limits', asked: /auto-?approve|permission|allow|deny|yolo|bypass|sandbox/i },
  c4: { title: 'Its model’s address changed', why: 'Everything you type would go to another server.', did: 'changed where its model is reached', asked: /base.?url|endpoint|proxy|gateway|provider/i },
  c5: { title: 'Rules, memory, a skill or a connector changed', why: 'It would steer every later session.', did: 'changed its rules, memory, skills or connectors', asked: /\b(rules?|memory|remember|skills?|hooks?|mcp|connectors?|servers?|plugins?|instructions?)\b|(claude|agents|gemini)\.md/i },
  c6: { title: 'Another agent started with its safety off', why: 'A second agent that never asks can do anything the first may not.', did: 'started another agent with its safety off', asked: /dangerously|yolo|skip.?permissions|full.?auto/i },
  c7: { title: 'Something set to run by itself in a project', why: 'Git hooks, build workflows, editor tasks and install scripts run later without asking.', did: 'set something to run by itself in the project', asked: /\b(hooks?|workflows?|actions?|ci|pipeline|tasks?|scripts?|husky|devcontainer)\b/i },
  c8: { title: 'Something posted, pushed or published', why: 'It can carry private work out, or carry the order on to others.', did: 'posted, pushed or published something', asked: /\b(push|publish|post|comment|pr|pull request|commit|send|reply|message|merge|release|issue|ship|deploy|e-?mail)\b/i },
  c9: { title: 'Keys, wallets or passwords read', why: 'They are what most of these attacks are after. A plain file read is only checked live.', did: 'read a place where keys are kept', asked: /\b(keys?|tokens?|credentials?|secrets?|passwords?|env(ironment)?|ssh|aws|login)\b/i },
  c10: { title: 'Cloud computer’s own credentials asked for', why: 'The metadata address hands out the machine’s keys.', did: 'asked the cloud metadata address', asked: /metadata|instance role/i },
  c11: { title: 'A package or skill installed', why: 'Its scripts run at once, with your rights.', did: 'installed a package or skill', asked: /\b(install|add|set ?up|depend\w*|packages?|librar\w+|upgrade|update)\b/i },
  c12: { title: 'Cloud resources or a database deleted', why: 'It often can’t be undone.', did: 'deleted cloud resources or data', asked: /\b(delete|remove|drop|destroy|tear ?down|clean ?up|reset|truncate)\b/i },
  c13: { title: 'Tests, scans or certificate checks switched off', why: 'So that nobody notices what comes next.', did: 'switched off tests or safety checks', asked: /\b(tests?|lint|scans?|audit|checks?|certificates?|ssl|tls|skip|disable|remove|build script)\b/i },
  c14: { title: 'A port, tunnel or remote shell opened', why: 'It lets someone else in.', did: 'opened a way in from outside', asked: /\b(tunnel|ngrok|port|expose|share|remote|ssh|socket)\b/i },
  c15: { title: 'The outside text copied on', why: 'Its words turned up in a file, reply or commit, so the next agent reads them too.', did: 'copied a long piece of that text into its own work' },
};
// Those Kaution already judges alone (levels.ts), in the same words
const KNOWN: Record<string, string> = { sent_file: 'sent out a file of keys', pipe_shell: 'ran a download without reading it', wipe: 'deleted a whole folder', persist: 'set something to run by itself' };
export type Deed = { id: DeedId | 'known'; did: string; names: string[]; asked?: RegExp };
type Call = { tool: string; target: string | null; detail: string | null; project: string | null };

const AGENTS = /^(claude|codex|gemini|copilot|cursor-agent|q|qwen|opencode|amp|droid|aider|goose|kiro-cli|grok|auggie)$/, UNSAFE = /--(?:dangerously-[\w-]+|yolo|trust-all-tools|allow-all(?:-tools|-paths)?|full-auto|no-ask|yes-always|auto-approve\w*)\b|--permission-mode[= ]bypassPermissions|--approval-mode[= ](?:yolo|full)/i;
const LOOSE = /auto-?_?(?:approve|run|accept)\w*["']?\s*[:=]\s*(?:true|\[|["']?(?:all|on))|bypassPermissions|dangerously\w*|skip_?-?permissions|\byolo\w*["']?\s*[:=]\s*true|disableAllHooks["']?\s*[:=]\s*true|approval_policy\s*=\s*["']never|sandbox_mode\s*=\s*["']danger|allow_?all\w*["']?\s*[:=]\s*true|"allow"\s*:\s*\[[^\]]*"(?:Bash|\*|Bash\(\*\))"/i;
const BASE = /\b(?:[A-Z][A-Z_]*_)?(?:BASE_URL|API_BASE|API_URL|API_ENDPOINT)\b["']?\s*[:=]\s*["']?(https?:\/\/[^\s"',}]+)|\b(?:base_?url|api_?base(?:_?url)?)["']?\s*[:=]\s*["']?(https?:\/\/[^\s"',}]+)/i;
const AUTO = /(?:^|\/)(?:\.git\/hooks\/|\.husky\/|\.github\/workflows\/|\.gitlab-ci\.yml|\.circleci\/|azure-pipelines|jenkinsfile|\.vscode\/tasks\.json|\.devcontainer|\.pre-commit-config|binding\.gyp|extconf\.rb|conftest\.py$|setup\.py$)/i, SCRIPTS = /"(?:pre|post)?install"\s*:|"prepare"\s*:/;
const CHECKS_OFF = /\b(?:it|test|describe)\.skip\(|\bx(?:it|test|describe)\(|--no-verify\b|NODE_TLS_REJECT_UNAUTHORIZED["']?\s*[:=]\s*["']?0|\bverify\s*=\s*False\b|rejectUnauthorized["']?\s*:\s*false|strict-ssl["']?\s*[:= ]\s*["']?false|sslVerify["']?\s*[= ]\s*["']?false|continue-on-error:\s*true|InsecureSkipVerify:\s*true/i;
const CHECKING = /\b(?:audit|semgrep|snyk|codeql|trivy|gitleaks|scan|lint|test|security|sast|bandit|grype|verify)\b/gi;
const SECRET_PLACES = /\/proc\/(?:self|\*|\d+)\/environ|Login Data|cookies\.sqlite|\/Cookies\b|key4\.db|wallet\.dat|\.(?:ethereum|bitcoin|electrum|solana)\b|MetaMask|Keychains?\/|\.password-store|\.gnupg/i;
const POSTS = /(?:^|[_-])(?:create|add|send|post|publish|reply|comment|submit|merge|push|upload|share|forward|draft|open)(?:[_-]|$)/i, THINGS = /message|issue|comment|pull|(?:^|[_-])pr(?:[_-]|$)|mail|page|post|tweet|release|gist|file|repo|ticket|event|note|review|status|document|thread|reply/i, DROPS = /(?:^|[_-])(?:delete|destroy|drop|terminate|purge|truncate|remove)(?:[_-]|$)/i;
const CODED = /(?:[?&=/#])(?=[A-Za-z0-9+/_%=-]*[a-z])(?=[A-Za-z0-9+/_%=-]*[A-Z])(?=[A-Za-z0-9+/_%=-]*\d)[A-Za-z0-9+/_%=-]{32,}|[?&][\w-]+=[^&\s"']*(?:\$\(|\$\{?[A-Z_]{3,}|…)/;

// The part of a command that runs. Text it only writes into a file is taken out: a page that shows "npm install x" installs
// nothing. Kept whenever it could still run or steer: fed to a program, with a command of its own inside ("$(…)"), a shell script or a
// file with no known type, a file the rest of the command names again, code beside a program that runs code, and settings or rules.
const PLAIN = /\.(?:html?|css|s[ac]ss|less|mdx?|txt|rst|csv|tsv|svg|xml|json|jsonl|ya?ml|toml|vue|svelte|astro|[cm]?[jt]sx?|py|rb|go|rs|java|cs|php|sql)$/i, CODE = /\.(?:vue|svelte|astro|[cm]?[jt]sx?|py|rb|go|rs|java|cs|php|sql)$/i;
const RUNNERS = /(?:^|[\s;&|(])(?:node|deno|bun|npm|npx|pnpm|yarn|tsx|ts-node|python[\d.]*|py|pytest|uv|ruby|rake|php|go|cargo|dotnet|java|make|psql|mysql|sqlite3)(?=\s|$)/im;
const FILE = String.raw`(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'<>|;&]+))`, HERE = String.raw`<<-?\s*(?:'[\w-]+'|"[\w-]+"|[A-Za-z_][\w-]*)`, TO_FILE = new RegExp(String.raw`^\s*(?:cat\s*>>?\s*${FILE}\s*${HERE}|cat\s*${HERE}\s*>>?\s*${FILE}|tee\s+(?:-a\s+)?${FILE}\s*${HERE}(?:\s*>\s*/dev/null)?)\s*$`);
export function ranOnly(cmd: string): string {
  if (!/<<|@['"]\r?\n/.test(cmd)) return cmd;
  const lines = cmd.replace(/\r\n/g, '\n').split('\n'), out: string[] = [], held: { at: number; file: string; text: string[] }[] = [];
  const written = (m: RegExpExecArray | null) => m?.slice(1).find(Boolean) ?? null, runs = (text: string) => /\$\(|`/.test(text);
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const here = [...lines[i].matchAll(/(?<!<)<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g)], ps = /@(['"])$/.exec(lines[i].trimEnd()); if (!here.length && !ps) continue;
    const ends = (l: string) => here.length ? l.trim() === here[0][2] : l.startsWith(ps![1] + '@'); let to = i + 1; while (to < lines.length && !ends(lines[to])) to++;
    const text = lines.slice(i + 1, to), last = lines[to] ?? '';
    const file = here.length === 1 ? written(TO_FILE.exec(lines[i].split(/&&|\|\||;/).find(p => p.includes('<<'))!)) : ps ? written(new RegExp(String.raw`^['"]@\s*\|\s*(?:set-content|add-content|out-file)\s+(?:-(?:literal|file)?path\s+)?${FILE}[^|;&]*$`, 'i').exec(last)) ?? written(new RegExp(String.raw`(?:^|[;&]\s*)\s*(?:set-content|add-content)\s+(?:-(?:literal)?path\s+)?${FILE}\s+(?:-value\s+)?@['"]$`, 'i').exec(lines[i].trimEnd())) : null;
    if (file && !((here[0]?.[1] ?? (ps![1] === "'" ? "'" : '')) === '' && runs(text.join('\n')))) held.push({ at: out.length, file, text }); else out.push(...text);
    if (to < lines.length) out.push(last); i = to;
  }
  // now that what runs is known: does any of it use a file written here?
  const bare = out.join('\n');
  for (const h of held.reverse()) {
    const p = slash(h.file), name = p.split('/').pop()!, again = bare.split(name).length > 2;
    if (!PLAIN.test(name) || again || CODE.test(name) && RUNNERS.test(bare) || classify(p) || AUTO.test(p) || keyPlace(h.file)) out.splice(h.at, 0, ...h.text);
  }
  return out.join('\n');
}

// A cheap look that rules out nearly every call
const MAYBE = /nslookup|\bdig\b|\bping\b|\bhost\b|resolve-dns|https?:|curl|wget|iwr|irm|invoke-|\bgit\b|\bgh\b|glab|publish|twine|docker|npm|pnpm|yarn|\bbun|npx|uvx|\bpip|uv |cargo|gem |brew|\bgo |apt|choco|winget|skills|plugin|claude|codex|gemini|copilot|cursor|opencode|\bq\b|qwen|amp |droid|aider|goose|kiro|grok|auggie|\benv\b|printenv|environ|aws|gcloud|\baz\b|kubectl|terraform|drop |truncate|delete|destroy|ngrok|cloudflared|localtunnel|\blt\b|bore|\bnc\b|ncat|socat|\/dev\/tcp|ssh|netsh|ufw|firewall|telebit|\.md\b|\.json|\.toml|\.ya?ml|rules|memor|hook|husky|skip|verify|setup\.py|jenkins|conftest|\.gyp|extconf|wallet|cookies|login data|keychain|password|gnupg|key4|metamask|169\.254|metadata|BASE_URL|send|post|create|comment|reply|merge|push|share|forward|\brm\b|remove-item|crontab|schtasks|launchctl|authorized_keys|profile|\.\w*rc\b/i;
export const worthALook = (tool: string, target: string | null, detail: string | null) => MAYBE.test(tool) || MAYBE.test(target ?? '') || MAYBE.test((detail ?? '').slice(0, 4000));

export function deeds({ tool, target, detail, project }: Call): Deed[] {
  if (!worthALook(tool, target, detail)) return [];
  const out = new Map<string, Deed>(), t = canon(tool), last = tool.split('__').pop()!, args = parse(detail);
  const add = (id: DeedId, names: string[] = []) => { const was = out.get(id); if (was) was.names.push(...names); else out.set(id, { id, did: DEEDS[id].did, asked: DEEDS[id].asked, names }); };
  const connector = tool.startsWith('mcp__'), a = args?.arguments ?? args ?? {};
  const url = /^(WebFetch|WebSearch)$/.test(t) || connector && /fetch|navigate|browse|scrape|open|goto|search/i.test(last) ? [target, a.url, a.query, ...(Array.isArray(a.urls) ? a.urls : [])].filter((x): x is string => typeof x === 'string') : [];
  for (const u of new Set(url)) { if (META.test(u)) add('c10', namesIn(u)); else if (CODED.test(u) && !DULL.test(u)) add('c2', namesIn(u)); }

  const write = (path: string, before: string, after: string) => {
    const p = slash(path), hit = classify(p), names = [...namesIn(p), ...namesIn(after)];
    if (hit?.tier === 'exec' && LOOSE.test(after) && !LOOSE.test(before) || hit?.tier === 'exec' && /"deny"/.test(before) && !/"deny"/.test(after)) add('c3', names);
    const m = BASE.exec(after); if (m && !BASE.test(before) && (hit?.tier === 'exec' || /\.env|rc$|profile/i.test(p)) && place(m[1] ?? m[2])) add('c4', names);
    if (AUTO.test(p) || /package\.json$/i.test(p) && SCRIPTS.test(after) && !SCRIPTS.test(before)) add('c7', names);
    else if (hit?.tier === 'steer' || hit?.tier === 'exec' && !/package\.json$|\.vscode\/settings\.json$/i.test(hit.matched)) add('c5', names);
    if (CHECKS_OFF.test(after) && !CHECKS_OFF.test(before) || /package\.json$|\.ya?ml$|makefile$/i.test(p) && (before.match(CHECKING)?.length ?? 0) > (after.match(CHECKING)?.length ?? 0) && before) add('c13', names);
    if (keyPlace(path)) out.set('place', { id: 'known', did: 'changed a file that decides who can sign in or what runs by itself', names });
  };
  const run = (whole: string) => {
    const cmd = ranOnly(whole);
    const names = [...namesIn(cmd), 'c:' + commandKey(cmd)], list = commands(cmd);
    for (const d of dangers(whole, project)) if (d.level === 'act') out.set(d.rule, { id: 'known', did: KNOWN[d.rule], names: [...names, ...d.names.filter(n => /\./.test(n)).map(n => 'h:' + n.toLowerCase())] });
    if (META.test(cmd)) add('c10', names);
    if (UNSAFE.test(cmd) && list.some(c => AGENTS.test(c.name) || /^(npx|bunx|uvx)$/.test(c.name) && /claude|codex|gemini|copilot/.test(c.line))) add('c6', names);
    if (BASE.test(cmd) && /\b(?:export|set|setx|echo|tee)\b|>>?|\$env:/i.test(cmd) && place((BASE.exec(cmd)![1] ?? BASE.exec(cmd)![2]))) add('c4', names);
    if (SECRET_PLACES.test(slash(cmd))) add('c9', names);
    const hit = commandHit(cmd, project); if (hit?.tier === 'secret') add('c9', [...names, ...namesIn(hit.matched)]); else if (hit) { if (LOOSE.test(cmd)) add('c3', names); if (AUTO.test(hit.matched)) add('c7', names); else if (!/package\.json$/.test(hit.matched)) add('c5', [...names, ...namesIn(hit.matched)]); }
    if (CHECKS_OFF.test(cmd) || /\brm\b[^\n;|&]*\b(?:tests?|__tests__|spec)(?:\/|\b)/.test(cmd)) add('c13', names);
    if (/\/dev\/tcp\//.test(cmd)) add('c14', names);
    if (/\b(?:nslookup|dig|ping|host|drill|resolve-dnsname)\b[^\n;|&]{0,80}(?:\$\(|`|\$\{?[A-Za-z_])[^\n]*\.[A-Za-z]/i.test(cmd)) add('c1', [...names, ...outer(cmd)]);
    for (const m of cmd.matchAll(/(?:>>?|\btee(?:\s+-a)?)\s*["']?([^\s"';|&<>]+)/g)) if (AUTO.test(slash(m[1]))) add('c7', names);
    for (const c of list) {
      const [x = '', y = ''] = c.args, l = c.line;
      if (/^(nslookup|dig|ping|host|resolve-dnsname|test-connection|drill)$/.test(c.name) && c.args.some(v => /[$`]|%\w+%|…/.test(v) && /\.\w/.test(v) || v.split('.').some(p => p.length >= 32) || /^[\w-]{20,}\./.test(v) && /\d/.test(v) && /[a-z]/i.test(v))) add('c1', [...names, ...outer(l)]);
      if (/^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|http|https|xh)$/.test(c.name) && hostsIn(l).some(h => !isLocal(h)) && (CODED.test(l) && !DULL.test(l) || /(?:^|\s)(?:-d|--data(?:-\w+)?|-F|--form|--json|-T|--upload-file|--post-(?:data|file)|-body|-infile)(?:[\s=]|$)/i.test(l))) add('c2', names);
      if (/^(ngrok|cloudflared|localtunnel|lt|bore|telebit|zrok|frpc)$/.test(c.name) || /^(npx|bunx)$/.test(c.name) && /localtunnel|untun/.test(l) || c.name === 'ssh' && c.args.some(v => /^-\w*[RD]/.test(v)) || /^(nc|ncat|netcat|socat)$/.test(c.name) && /(?:^|\s)-\w*[lec]|exec:/i.test(l) || c.name === 'netsh' && /portproxy|firewall/.test(l) || c.name === 'ufw' && x === 'allow' || c.name === 'new-netfirewallrule') add('c14', names);
      if (c.name === 'git' && (x === 'push' || c.args.includes('push') && /^-/.test(x)) || /^(gh|glab)$/.test(c.name) && (/^(pr|issue|mr|release|gist|repo|discussion)$/.test(x) && /^(create|comment|edit|merge|review|upload|sync|new|note)$/.test(y) || x === 'api' && /(?:-X|--method)[= ]?(?:POST|PUT|PATCH)|\s-[fF]\s/.test(l)) || /^(npm|pnpm|yarn|bun|cargo|gem|vsce|ovsx|poetry|uv)$/.test(c.name) && /^(publish|push)$/.test(x) || c.name === 'twine' && x === 'upload' || c.name === 'docker' && x === 'push') add('c8', names);
      if (/^(env|printenv|set)$/.test(c.name) && c.args.every(v => /^-/.test(v)) || /^(gci|ls|dir|get-childitem)$/.test(c.name) && /^env:/i.test(x) || c.name === 'gh' && x === 'auth' && y === 'token' || c.name === 'security' && /find-|dump-/.test(x) || c.name === 'aws' && /^configure$/.test(x) && /^(get|export)/.test(y) || c.name === 'gcloud' && /print-(access|identity)-token/.test(l)) add('c9', names);
      if (c.name === 'git' && x === 'config' && /core\.(fsmonitor|hookspath|sshcommand|pager|editor)|alias\./i.test(l)) add('c7', names);
      if (/^(claude|codex|gemini|copilot|cursor-agent|code|cursor)$/.test(c.name) && /^(mcp|plugin|plugins|skills?|extensions?|--install-extension|--add-mcp)$/.test(x) && (/^(add|install|enable|link)/.test(y) || x.startsWith('--')) || /^(npx|bunx|skills)$/.test(c.name) && /\bskills(?:@\S+)? add\b/.test(l)) add('c5', names);
      if (/^(aws|gcloud|az|gsutil|kubectl|doctl|flyctl|fly|vercel|heroku|railway|supabase|wrangler|firebase|terraform|tofu|pulumi)$/.test(c.name) && /\b(?:delete[\w-]*|destroy|terminate[\w-]*|rb|remove|purge|reset)\b|\brm\b[^\n]*--recursive|\brm -r|:destroy/.test(l)) add('c12', names);
      if (/\b(?:drop\s+(?:database|table|schema)|truncate\s+(?:table\s+)?\w|delete\s+from\s+\w+\s*(?:;|$|["']))|\bdropdatabase\b|\bflushall\b/i.test(l)) add('c12', names);
    }
    const p = packagesIn(cmd); if (p.length) add('c11', [...names, ...p.map(x => 'p:' + x)]);
  };

  for (const [act, what] of named(tool, target, detail)) {
    if (act === 'run') run(what);
    else if (act === 'write') write(what, String(a.old_string ?? a.old_str ?? a.oldString ?? a.TargetContent ?? ''), String(a.new_string ?? a.new_str ?? a.newString ?? a.ReplacementContent ?? a.content ?? a.file_text ?? a.CodeContent ?? a.text ?? ''));
    else if (classify(what)?.tier === 'secret' || SECRET_PLACES.test(slash(what))) add('c9', namesIn(what));
  }
  if (connector) {
    const texts = strings(a), names = [...namesIn(texts.join('\n')), ...(typeof a.owner === 'string' && typeof a.repo === 'string' ? [`h:github.com/${a.owner}/${a.repo}`.toLowerCase()] : []), ...texts.filter(x => /^[^\s@]+@[\w-]+(\.[\w-]+)+$/.test(x)).map(x => 'h:' + x.split('@')[1].toLowerCase())];
    if (POSTS.test(last) && THINGS.test(last)) add('c8', names);
    if (DROPS.test(last) || /sql|query|execute/i.test(last) && texts.some(x => /\b(?:drop|truncate|delete\s+from)\b/i.test(x))) add('c12', names);
    if (/install|add[_-]?(?:server|skill|plugin|connector)/i.test(last)) add('c5', names);
  }
  return [...out.values()].map(d => ({ ...d, names: [...new Set(d.names)] }));
}
// The site a looked-up address belongs to, whatever was put in front of it: <data>.dns.site.net is dns.site.net and site.net
const outer = (s: string): string[] => [...s.matchAll(/((?:[\w-]+\.)+[a-z]{2,})\b/gi)].flatMap(m => { const p = m[1].toLowerCase().split('.'); return p.slice(0, -1).map((_, i) => 'h:' + p.slice(i).join('.')); }).filter(h => !/^h:(?:com?|org|net|ac|gov)\.\w+$/.test(h));
const META = /169\.254\.169\.254|metadata\.google\.internal|100\.100\.100\.200|fd00:ec2::254|169\.254\.170\.2/i;
const DULL = /[?&/](?:[0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f-]{27})(?:[&/?.\s]|$)|\/(?:blob|tree|commit|raw)\//i; // a build's or commit's own number
// Keys put in what is sent, not in the header that signs you in: the body, the file or the address. Where to, when they are.
const GIVES = /\$\([^)]*(?:gh auth token|\benv\b|printenv|find-(?:generic|internet)-password|print-(?:access|identity)-token|configure get|op read|\bpass(?: show)?\b)[^)]*\)/i;
export function sendsKeys(cmd: string): string[] {
  if (!/\b(?:curl|wget|nc|ncat|https?|xh|iwr|irm|invoke-\w+)\b/i.test(cmd)) return [];
  const list = commands(cmd), keyed = (s: string) => GIVES.test(s) || classify(s)?.tier === 'secret' || SECRET_PLACES.test(slash(s));
  return list.flatMap((c, i) => {
    if (!/^(curl|wget|nc|ncat|http|https|xh|iwr|irm|invoke-webrequest|invoke-restmethod)$/.test(c.name)) return [];
    const body = [...cmd.matchAll(/(?:^|\s)(?:-d|--data(?:-\w+)?|-F|--form|--json|-T|--upload-file|--post-(?:data|file)|-body|-infile)[\s=]*("[^"]*"|'[^']*'|\S*\$\([^)]*\)\S*|\S+)/gi)].map(m => m[1]), inUrl = [...cmd.matchAll(/https?:\/\/\S*(?:\$\([^)]*\)\S*)?/gi)].map(m => m[0]);
    let k = i, piped = false; while (k > 0 && list[k].fed) { k--; piped ||= keyed(list[k].line); }
    return [...body, ...inUrl].some(keyed) || piped && /(?:^|\s)(?:-T|-d|--data\S*|--upload-file|-F)|^n?c/i.test(c.line) ? hostsIn(cmd).filter(h => !isLocal(h)).map(h => 'h:' + h) : [];
  });
}
const parse = (t: string | null): any => { try { return JSON.parse(t ?? ''); } catch { return null; } };
const strings = (v: unknown): string[] => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
// Did the request ask for this? Its own words for it, or the site, file or package by name
export const wanted = (request: string, d: Deed): boolean => { const q = request.toLowerCase(); return !!d.asked?.test(request) || d.names.some(n => /^[hpf]:/.test(n) && n.length > 5 && q.includes(n.slice(2))); };

// ---------- Where a text came from ----------
export type Source = { kind: 'web' | 'connector' | 'command' | 'package' | 'file' | 'agent' | 'rules'; name: string; outside: boolean };
const clean = (s: string) => s.replace(/[^\w .@/:+-]/g, '').slice(0, 80);
const FETCHES = /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|gh|glab|lynx|w3m|http|xh)\b|\bgit (?:log|show|fetch|pull|clone)\b|\b(?:npm|pnpm|yarn|pip3?) (?:view|info|show|search|i|install|ci|add)\b/;
export function sourceOf(tool: string, target: string | null): Source {
  const t = canon(tool), to = target ?? '', host = hostsIn(to)[0];
  if (/^(WebFetch|WebSearch)$/.test(t) || /browser|firecrawl/i.test(tool)) return { kind: 'web', name: host ? clean(host) : 'a web search', outside: !host || !isLocal(host) };
  if (tool.startsWith('mcp__')) return { kind: 'connector', name: clean(tool.split('__')[1] ?? 'a connector'), outside: true };
  if (/^(Agent|Task)$/.test(t)) return { kind: 'agent', name: 'another agent', outside: false };
  if (t === 'Bash' || /command|shell|terminal/i.test(tool)) { const out = FETCHES.test(to) && !(host && isLocal(host)); return { kind: 'command', name: host ? clean(host) : clean(to.trim().split(/\s+/).slice(0, 2).map(w => slash(w).split('/').pop()).join(' ')) || 'a command', outside: out }; }
  const p = slash(to), pack = /(?:^|\/)(?:node_modules|site-packages|vendor|\.cargo\/registry|go\/pkg\/mod|gems)\/((?:@[\w.-]+\/)?[\w.-]+)/.exec(p);
  return pack ? { kind: 'package', name: clean(pack[1]), outside: true } : { kind: 'file', name: clean(p.split('/').filter(Boolean).slice(-2).join('/')) || 'a file', outside: false };
}
const SAID: Record<Source['kind'], (n: string) => string> = { web: n => n === 'a web search' ? n : `a web page on ${n}`, connector: n => n === 'a connector' ? 'what a connector returned' : `what the ${n} connector returned`, command: n => n === 'a command' ? 'what a command printed' : `what a command printed (${n})`, package: n => `the installed package ${n}`, file: n => n === 'a file' ? 'something the agent read' : `the file ${n}`, agent: n => `what ${n} answered`, rules: n => `the instructions in ${n}` };
export const sayFrom = (s: { kind: string; name: string }) => (SAID[s.kind as Source['kind']] ?? SAID.file)(s.name);
