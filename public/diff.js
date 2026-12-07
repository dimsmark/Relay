// Line diff (Myers' algorithm) and its rendering as hunks with a few lines of context.
import { esc } from './markdown.js';

const splitLines = text => { const lines = String(text).replace(/\r\n?/g, '\n').split('\n'); if (lines.at(-1) === '') lines.pop(); return lines; };

// Edit script as a list of {type:'same'|'add'|'del', text}. Gives up (returns null) on huge inputs.
export function diffLines(beforeText, afterText, maxCost = 4e7) {
  const a = splitLines(beforeText), b = splitLines(afterText);
  // Trim the common start and end so the core comparison is small.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  const n = x.length, m = y.length, max = n + m;
  if (n * m > maxCost && max > 20000) return null;
  const head = a.slice(0, start).map(text => ({type: 'same', text})), tail = a.slice(endA).map(text => ({type: 'same', text}));
  if (!n || !m) return [...head, ...x.map(text => ({type: 'del', text})), ...y.map(text => ({type: 'add', text})), ...tail];
  const offset = max + 1, v = new Int32Array(2 * max + 3), trace = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) { i++; j++; }
      v[offset + k] = i;
      if (i >= n && j >= m) { found = true; break; }
    }
  }
  // Walk back through the saved frontiers.
  const ops = [];
  let i = n, j = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const frontier = trace[d], at = k => frontier[k + d + 1];
    const k = i - j;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevI = d === 0 ? 0 : at(prevK), prevJ = prevI - prevK;
    while (i > prevI && j > prevJ) { ops.push({type: 'same', text: x[i - 1]}); i--; j--; }
    if (d > 0) { if (i === prevI) ops.push({type: 'add', text: y[j - 1]}); else ops.push({type: 'del', text: x[i - 1]}); }
    i = prevI; j = prevJ;
  }
  return [...head, ...ops.reverse(), ...tail];
}

export function diffStats(ops) {
  return {added: ops.filter(o => o.type === 'add').length, removed: ops.filter(o => o.type === 'del').length};
}

// Hunks with line numbers on both sides, keeping `context` unchanged lines around each change.
export function diffHTML(ops, context = 3) {
  let oldLine = 0, newLine = 0;
  const rows = ops.map(o => {
    if (o.type !== 'add') oldLine++;
    if (o.type !== 'del') newLine++;
    return {...o, old: o.type === 'add' ? '' : oldLine, new: o.type === 'del' ? '' : newLine};
  });
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.type !== 'same') for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true; });
  if (!keep.some(Boolean)) return '<p class="muted">No line changes.</p>';
  let html = '', gap = false;
  rows.forEach((r, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap || (i > 0 && !keep[i - 1])) html += '<tr class="dgap"><td colspan="3">⋯</td></tr>';
    gap = false;
    const mark = r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' ';
    html += '<tr class="d' + r.type + '"><td class="dn">' + r.old + '</td><td class="dn">' + r.new + '</td><td class="dl"><span class="dm">' + mark + '</span>' + (esc(r.text) || ' ') + '</td></tr>';
  });
  if (gap) html += '<tr class="dgap"><td colspan="3">⋯</td></tr>';
  return '<table class="difftable">' + html + '</table>';
}
