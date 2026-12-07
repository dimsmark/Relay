// A print-friendly copy of one conversation. The browser's print dialog saves it as a PDF.
import { esc, markdown, fileURL } from './markdown.js';

const params = new URL(location.href).searchParams, project = params.get('project') || '', session = params.get('session') || '';
const names = {user: 'You', codex: 'Codex', claude: 'Claude Code', qwen: 'Qwen'};
const colors = {user: '#9a93ad', codex: '#7770c5', claude: '#f0915f', qwen: '#4f9689'};
const $ = s => document.querySelector(s);
const get = async url => { const r = await fetch(url); const j = await r.json(); if (!r.ok) throw Error(j.error || 'Request failed.'); return j; };

try {
  const q = 'project=' + encodeURIComponent(project);
  const [state, data] = await Promise.all([get('/api/state?' + q), get('/api/session?' + q + '&id=' + encodeURIComponent(session))]);
  const info = state.sessions.find(s => s.id === session);
  document.title = (info?.title || 'Conversation') + ' · Relay';
  $('#title').textContent = info?.title || 'Conversation';
  $('#meta').textContent = state.project.name + ' · ' + state.project.folder + ' · exported ' + new Date().toLocaleString();
  $('#messages').innerHTML = data.messages.filter(m => m.state !== 'skipped').map(m => {
    const tags = [m.stage, m.attempt > 1 ? 'attempt ' + m.attempt : '', m.state !== 'done' ? m.state : ''].filter(Boolean);
    const files = m.attachments?.length ? '<div class="files">' + m.attachments.map(a => a.kind === 'image'
      ? '<img src="' + esc(fileURL(project, a.path)) + '" alt="' + esc(a.name) + '">' : '<span>📎 ' + esc(a.name) + '</span>').join('') + '</div>' : '';
    return '<article style="--agent:' + (colors[m.author] || '#bbb') + '"><h2>' + esc(names[m.author] || m.author) + tags.map(t => '<span class="tag">' + esc(t) + '</span>').join('') +
      '<small>' + esc(new Date(m.created).toLocaleString()) + '</small></h2>' + (m.text ? '<div class="md">' + markdown(m.text, project, {}) + '</div>' : '') + files +
      (m.detail && ['error', 'stopped', 'interrupted'].includes(m.state) ? '<p class="err">' + esc(String(m.detail).split('\n\nDetails: ')[0]) + '</p>' : '') +
      (m.files?.length ? '<p class="changed">' + m.files.length + ' file' + (m.files.length > 1 ? 's' : '') + ' changed</p>' : '') + '</article>';
  }).join('');
  // Wait for images so they appear in the PDF.
  await Promise.all([...document.images].map(img => img.complete ? null : new Promise(done => { img.onload = img.onerror = done; })));
  $('#status').textContent = 'Ready. Choose “Save as PDF” as the printer to make a PDF.';
  $('#print').hidden = false;
  $('#print').onclick = () => print();
  setTimeout(() => print(), 300);
} catch (e) {
  $('#status').textContent = 'Could not load the conversation: ' + e.message;
}
