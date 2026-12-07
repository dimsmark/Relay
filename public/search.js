// Search across every project's conversations.
import { esc } from './markdown.js';

const names = {user: 'You', codex: 'Codex', claude: 'Claude Code', qwen: 'Qwen'};

function highlight(text, query) {
  if (!query) return esc(text);
  const lower = text.toLowerCase(), q = query.toLowerCase();
  let out = '', at = 0;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
    out += esc(text.slice(at, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>';
    at = i + q.length;
  }
  return out + esc(text.slice(at));
}

export function createSearch({input, box, api, currentProject, onOpen}) {
  let timer = 0, ticket = 0, results = [];
  async function run() {
    const q = input.value.trim(), t = ++ticket;
    if (q.length < 2) { box.innerHTML = '<p class="empty">Type at least two characters to search every project’s conversations.</p>'; return; }
    box.innerHTML = '<p class="empty">Searching…</p>';
    try {
      const data = await api('search?q=' + encodeURIComponent(q));
      if (t !== ticket) return;
      results = data.results;
      if (!results.length) { box.innerHTML = '<p class="empty">Nothing found for “' + esc(q) + '”.</p>'; return; }
      box.innerHTML = '<p class="muted small">' + results.length + (results.length >= 60 ? '+' : '') + ' result' + (results.length === 1 ? '' : 's') + ', newest first</p>' + results.map((r, i) =>
        '<button type="button" class="hit" data-hit="' + i + '"><span class="hitmeta">' +
        (r.project !== currentProject() ? '<span class="hitproject">' + esc(r.projectName) + '</span>' : '') +
        '<b>' + highlight(r.title, q) + '</b><small>' + (r.titleMatch ? 'Session title' : esc(names[r.author] || r.author) + (r.stage ? ' · ' + esc(r.stage) : '')) + ' · ' + esc(new Date(r.created).toLocaleDateString()) + '</small></span>' +
        (r.snippet ? '<span class="hitsnip">' + highlight(r.snippet, q) + '</span>' : '') + '</button>').join('');
    } catch (e) { if (t === ticket) box.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 220); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
  box.addEventListener('click', e => {
    const hit = e.target.closest('[data-hit]');
    if (hit) { const r = results[Number(hit.dataset.hit)]; if (r) onOpen(r); }
  });
  return {focus() { input.focus(); input.select(); if (!box.innerHTML) run(); }};
}
