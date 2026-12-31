import { esc, num, bytes, dur, clock, day, count, file, short, NAMES, TINT, noCpu, META } from './ui.js';

// What the effort bars can be drawn by. `of` returns null when nothing was recorded.
export const METRICS = {
  time: { name: 'Time', of: c => c.working, fmt: dur, note: 'Time the agent spent working. Waiting for you and long silences are left out.' },
  tokens: { name: 'Tokens written', of: c => c.out, fmt: num, note: 'Tokens the agent wrote, including its thinking.' },
  cpu: { get name() { return `CPU on your ${META.device}`; }, of: c => c.cpu, fmt: s => dur(s * 1000), get note() { return `Commands and tools run on your ${META.device}. The model itself runs on its maker’s servers.`; } },
  files: { name: 'Files', of: c => c.files, fmt: n => count(n, 'file'), note: 'Files changed.' },
};

export const bar = (v, max) => `<span class="bar" aria-hidden="true"><i style="width:${max ? Math.max(v ? 1.5 : 0, v / max * 100) : 0}%"></i></span>`;

// Agents on the left, projects on the right. The width of each band is how many sessions that agent had there.
export function flow(agents, projects, width) {
  const narrow = width < 620, L = narrow ? 84 : 170, R = narrow ? 150 : 300, B = 12, total = projects.reduce((a, p) => a + p.sessions, 0);
  const unit = Math.min(18, 320 / total), gap = 14, x0 = L + B, x1 = width - R - B, mid = (x0 + x1) / 2;
  let y = 6; const right = projects.map(p => { const bar = Math.max(4, p.sessions * unit), h = Math.max(26, bar + 8), r = { p, y: y + (h - bar) / 2, bar, mid: y + h / 2, at: y + (h - bar) / 2 }; y += h; return r; });
  const H = y + 6, sizes = agents.map(a => Math.max(4, a.sessions * unit)), slot = s => Math.max(s, 34), used = sizes.reduce((a, b) => a + slot(b), 0) + gap * (agents.length - 1); // two lines of label need 34
  let ay = Math.max(6, (H - used) / 2); const bands = [], left = [];
  agents.forEach((a, i) => {
    const top = ay + (slot(sizes[i]) - sizes[i]) / 2; let from = top; const tint = TINT[a.id] ?? 'm0';
    for (const r of right) {
      const n = r.p.by[a.id]; if (!n) continue;
      const t = n * sizes[i] / a.sessions, w = n * r.bar / r.p.sessions;
      bands.push(`<path class="band ${tint}" d="M${x0} ${from}C${mid} ${from} ${mid} ${r.at} ${x1} ${r.at}v${w}C${mid} ${r.at + w} ${mid} ${from + t} ${x0} ${from + t}z" data-tip="${esc(`${a.name} in ${r.p.name || file(r.p.path)}: ${count(n, 'session')}`)}"/>`);
      from += t; r.at += w;
    }
    const c = top + sizes[i] / 2;
    left.push(`<rect class="${tint}" x="${L}" y="${top}" width="${B}" height="${sizes[i]}" rx="3"/><text x="${L - 10}" y="${c - 2}" text-anchor="end" class="lane">${esc(a.name)}</text><text x="${L - 10}" y="${c + 15}" text-anchor="end" class="sub">${count(a.sessions, 'session')}</text>`);
    ay += slot(sizes[i]) + gap;
  });
  return `<svg class="lanes flow" width="${width}" height="${Math.max(H, ay - gap + 14)}" role="group" aria-label="Sessions by agent and project">${bands.join('')}${left.join('')}${right.map(({ p, y, bar, mid }) =>
    `<a href="#/p/${encodeURIComponent(p.path)}" aria-label="${esc(`${p.name || file(p.path)}: ${Object.entries(p.by).map(([k, n]) => `${agents.find(a => a.id === k)?.name ?? k} ${count(n, 'session')}`).join(', ')}`)}"><rect class="hit" x="${x1}" y="${mid - 13}" width="${R + B}" height="26"/><rect class="end" x="${x1}" y="${y}" width="${B}" height="${bar}" rx="3"/><text x="${x1 + B + 10}" y="${mid + 5}"><tspan class="lane">${esc(short(p.name || file(p.path), narrow ? 14 : 30))}</tspan><tspan class="sub" dx="7">${p.sessions}</tspan></text></a>`).join('')}</svg>`;
}

// Effort per day, or per week once days get too thin. Days without work keep their place.
export function overTime(days, key, width) {
  const m = METRICS[key], weekly = days.length && (days.at(-1).day - days[0].day) / 864e5 > 70;
  const start = t => { const d = new Date(t); if (weekly) d.setDate(d.getDate() - (d.getDay() + 6) % 7); return +d; };
  const sums = new Map();
  for (const d of days) { const k = start(d.day), v = m.of(d); if (v != null) sums.set(k, (sums.get(k) ?? 0) + v); }
  const max = Math.max(0, ...sums.values());
  if (!max) return `<p class="note">${key === 'cpu' ? 'CPU was not recorded for this project.' : 'Nothing to show for this measure.'}</p>`;
  const slots = []; // stepping by calendar date, so clock changes don't shift a day
  for (const d = new Date(start(days[0].day)); +d <= start(days.at(-1).day); d.setDate(d.getDate() + (weekly ? 7 : 1))) slots.push(+d);
  const step = width / slots.length, w = Math.min(34, Math.max(2, step - 3)), every = Math.ceil(70 / step);
  // every bar says its value: above it, or turned on its side when the bars are close; on a very narrow screen, as many as fit
  const wide = Math.max(...[...sums.values()].map(v => m.fmt(v).length)) * 7 + 6, upright = step >= wide, turned = !upright && step >= 13, TOP = turned ? wide + 6 : 20, H = 120, B = TOP + H;
  const said = new Set(); if (!upright && !turned) for (const [t] of [...sums].filter(([, v]) => v).sort((a, b) => b[1] - a[1])) { const i = slots.indexOf(t); if (![...said].some(s => Math.abs(slots.indexOf(s) - i) * step < wide)) said.add(t); }
  const name = t => `${weekly ? 'Week of ' : ''}${day(t)}`, top = [...sums].find(([, v]) => v === max);
  return `<svg class="lanes" width="${width}" height="${B + 24}" role="img" aria-label="${esc(`${m.name} per ${weekly ? 'week' : 'day'}. Most on ${name(top[0])}: ${m.fmt(max)}`)}">
    <line x1="0" x2="${width}" y1="${B + .5}" y2="${B + .5}" class="base"/>${slots.map((t, i) => {
    const v = sums.get(t) ?? 0, b = v ? Math.max(2, v / max * H) : 0, x = i * step + (step - w) / 2;
    const mid = x + w / 2, y = B - b - 6, side = upright ? 'middle' : x + w / 2 < 40 ? 'start' : x + w / 2 > width - 40 ? 'end' : 'middle';
    return `${v ? `<path class="m1" d="M${x} ${B}v${-(b - Math.min(b, 4))}q0 ${-Math.min(b, 4)} ${Math.min(w / 2, 4)} ${-Math.min(b, 4)}h${w - 2 * Math.min(w / 2, 4)}q${Math.min(w / 2, 4)} 0 ${Math.min(w / 2, 4)} ${Math.min(b, 4)}v${b - Math.min(b, 4)}z"/>` : ''}${!v ? '' : turned ? `<text transform="translate(${mid + 4} ${y}) rotate(-90)" class="sub">${m.fmt(v)}</text>` : upright || said.has(t) ? `<text x="${side === 'middle' ? mid : side === 'end' ? width : 0}" y="${y}" text-anchor="${side}" class="sub">${m.fmt(v)}</text>` : ''}
      ${i % every === 0 && (i === 0 || i * step + 40 < width) ? `<text x="${i || step > 50 ? mid : 0}" y="${B + 18}" text-anchor="${i || step > 50 ? 'middle' : 'start'}" class="sub">${day(t)}</text>` : ''}<rect class="hit" x="${i * step}" y="0" width="${step}" height="${B}" data-tip="${esc(`${name(t)}: ${v ? m.fmt(v) : 'no work'}`)}"/>`;
  }).join('')}</svg>`;
}

// Real time with the silences squeezed out: each stretch of work keeps its scale, each long gap closes to a few pixels.
const GAP = 15 * 60_000, NOTCH = 6;
function scale(points, width) {
  const t = [...new Set(points)].sort((a, b) => a - b), runs = [];
  for (const p of t) { const r = runs.at(-1); if (r && p - r[1] <= GAP) r[1] = p; else runs.push([p, p]); }
  for (const r of runs) r[1] = Math.max(r[1], r[0] + 60_000); // a lone event still needs some width
  const work = runs.reduce((a, r) => a + r[1] - r[0], 0), notch = Math.min(NOTCH, width * .35 / Math.max(1, runs.length - 1));
  const per = (width - notch * (runs.length - 1)) / work;
  let x = 0; const seg = runs.map(r => { const s = { from: r[0], to: r[1], x0: x, x1: x + (r[1] - r[0]) * per }; x = s.x1 + notch; return s; });
  return { seg, notch, x(v) { for (const s of seg) { if (v < s.from) return s.x0; if (v <= s.to) return s.x0 + (v - s.from) * per; } return seg.at(-1).x1; }, inside: v => seg.some(s => v >= s.from - 60_000 && v <= s.to) };
}

export function timeline(s, width, open) {
  const L = 132, W = Math.max(260, width - L - 8), pts = s.chapters.flatMap(c => [c.start, c.end]).concat(s.series.tokens.map(t => t[0] + 30_000), s.series.changes.map(c => c[0]));
  const k = scale(pts, W), X = t => L + k.x(t), out = [];
  let y = 8;
  const lane = (name, sub, h, draw) => {
    out.push(`<text x="0" y="${y + h / 2 - (sub ? 4 : -4)}" class="lane">${name}</text>${sub ? `<text x="0" y="${y + h / 2 + 12}" class="sub">${sub}</text>` : ''}<line x1="${L}" x2="${L + W}" y1="${y + h + .5}" y2="${y + h + .5}" class="base"/>`, draw(y, h));
    y += h + 18;
  };
  const columns = (rows, v, fmt, cls) => (y0, h) => {
    const max = Math.max(1, rows.reduce((a, r) => Math.max(a, v(r)), 0)), used = new Map(); // several minutes can share a pixel: keep the tallest
    for (const r of rows) { const x = Math.round(X(r[0]) / 4) * 4; if (v(r) && (!used.has(x) || v(r) > v(used.get(x)))) used.set(x, r); }
    return [...used].map(([x, r]) => { const b = Math.max(2, v(r) / max * h); return `<rect class="${cls}" x="${x}" y="${y0 + h - b}" width="3" height="${b}" rx="1"/><rect class="hit" x="${x - 3}" y="${y0}" width="9" height="${h}" data-tip="${esc(`${day(r[0])}, ${clock(r[0])}: ${fmt(v(r))}`)}"/>`; }).join('');
  };

  lane('Chapters', '', 30, (y0, h) => s.chapters.map((c, i) => {
    const x = X(c.start), w = Math.max(5, X(Math.max(c.end, c.start)) - x - 2);
    return `<g class="ch${i === open ? ' on' : ''}" data-chapter="${i}" tabindex="0" role="button" aria-label="${esc(`Chapter ${i + 1}, ${c.title}`)}" data-tip="${esc(`${i + 1}. ${c.title} (${dur(c.working)})`)}"><rect x="${x}" y="${y0}" width="${w}" height="${h}" rx="4"/>${w > 18 ? `<text x="${x + 6}" y="${y0 + 20}">${i + 1}</text>` : ''}</g>`;
  }).join(''));
  lane('Tokens written', `most in a minute ${num(s.series.tokens.reduce((a, t) => Math.max(a, t[1]), 0))}`, 56, columns(s.series.tokens, r => r[1], v => `${num(v)} tokens`, 'm1'));
  const mach = s.series.machine.filter(r => k.inside(r[0]));
  if (mach.length) {
    lane('CPU', `peak ${Math.round(mach.reduce((a, r) => Math.max(a, r[1]), 0))}% of a core`, 40, columns(mach, r => r[1], v => `${Math.round(v)}% of one core`, 'm2'));
    lane('Memory', `peak ${bytes(mach.reduce((a, r) => Math.max(a, r[2]), 0) * 1024)}`, 40, columns(mach, r => r[2], v => bytes(v * 1024), 'm3'));
  } else lane('CPU and memory', '', 22, y0 => `<text x="${L + 4}" y="${y0 + 15}" class="sub">Not recorded. ${noCpu(s.agent, s.via)}.</text>`);
  lane('File changes', count(s.series.changes.length, 'edit'), 22, (y0, h) => s.series.changes.map(([t, p]) => `<circle class="m1 ring" cx="${X(t)}" cy="${y0 + h / 2}" r="5" data-tip="${esc(`${clock(t)}: ${file(p)}`)}"/>`).join(''));
  const al = s.alerts.filter(a => a.ts);
  lane('Sensitive data', al.length ? count(al.length, 'item') : 'none found', 22, (y0, h) => al.map(a => { const x = X(a.ts), m = y0 + h / 2; return `<path class="alert ring" d="M${x} ${m - 8}l8 14h-16z" data-tip="${esc(`${clock(a.ts)}: ${NAMES[a.type] ?? a.type} ${a.masked}`)}"/>`; }).join(''));

  const H = y;
  let lastX = -99; const ticks = k.seg.map((g, i) => { const x = L + g.x0; if (x - lastX < 96 || x + 90 > L + W) return ''; lastX = x; return `<text x="${x}" y="${H + 8}" class="sub">${day(g.from)}, ${clock(g.from)}</text>`; }).join('');
  return `<svg class="lanes" width="${L + W}" height="${H + 16}" role="group" aria-label="Timeline of the session">${out.join('')}${ticks}</svg>`;
}

// One tooltip for anything with data-tip, by pointer or keyboard focus.
export function tips() {
  const tip = Object.assign(document.createElement('div'), { className: 'tip', hidden: true });
  document.body.append(tip);
  const show = (el, x, y) => { tip.textContent = el.dataset.tip; tip.hidden = false; tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x + 12)) + 'px'; tip.style.top = (y + 20 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 10 : y + 16) + 'px'; };
  addEventListener('pointermove', e => { const el = e.target.closest?.('[data-tip]'); if (el) show(el, e.clientX, e.clientY); else tip.hidden = true; });
  addEventListener('focusin', e => { const el = e.target.closest?.('[data-tip]'); if (el?.matches(':focus-visible')) { const b = el.getBoundingClientRect(); show(el, b.left, b.bottom - 8); } });
  addEventListener('focusout', () => { tip.hidden = true; });
  addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
}
