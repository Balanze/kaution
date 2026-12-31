// Line diff, shared by the server (src/story.ts) and the dashboard. Returns [op, line] pairs; op is '+', '-' or ' '.
export function lineDiff(a, b) {
  const x = a ? a.split('\n') : [], y = b ? b.split('\n') : [];
  let s = 0, e = 0; // skip the shared start and end: most edits touch a small part of a file
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const p = x.slice(s, x.length - e), q = y.slice(s, y.length - e), out = x.slice(0, s).map(l => [' ', l]);
  if (p.length * q.length > 4e6) out.push(...p.map(l => ['-', l]), ...q.map(l => ['+', l])); // too big to align
  else {
    const dp = Array.from({ length: p.length + 1 }, () => new Uint32Array(q.length + 1));
    for (let i = p.length - 1; i >= 0; i--) for (let j = q.length - 1; j >= 0; j--)
      dp[i][j] = p[i] === q[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < p.length && j < q.length) {
      if (p[i] === q[j]) { out.push([' ', p[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', p[i++]]); else out.push(['+', q[j++]]);
    }
    while (i < p.length) out.push(['-', p[i++]]);
    while (j < q.length) out.push(['+', q[j++]]);
  }
  return out.concat(x.slice(x.length - e).map(l => [' ', l]));
}

// Keep `around` unchanged lines next to each change; a skipped run becomes ['…', count].
export function hunks(lines, around = 2) {
  const keep = new Uint8Array(lines.length);
  lines.forEach(([op], i) => { if (op !== ' ') for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) keep[k] = 1; });
  const out = []; let skipped = 0;
  lines.forEach((l, i) => {
    if (!keep[i]) { skipped++; return; }
    if (skipped) { out.push(['…', skipped]); skipped = 0; }
    out.push(l);
  });
  if (skipped && out.length) out.push(['…', skipped]);
  return out;
}
