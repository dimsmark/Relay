// Project files in the app: the file viewer, clickable paths in replies, and attachments in the composer.
import { esc, markdown, fileURL } from './markdown.js';
import { annotate, annotatable } from './annotate.js';
import { assetView } from './asset-view.js';

export const sizeLabel = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const basename = file => String(file).split(/[\\/]/).filter(Boolean).pop() || String(file);
const dirname = file => String(file).split('/').slice(0, -1).join('/');
const extension = file => (basename(file).match(/\.([a-z0-9]{1,10})$/i)?.[1] || '').toLowerCase();
export const extLabel = file => (extension(file) || 'file').slice(0, 4).toUpperCase();
// "src/app.js:42" or "src/app.js#L42" → line 42.
const lineOf = source => Number(String(source).match(/(?::(\d+)(?::\d+)?|#L(\d+))$/)?.slice(1).find(Boolean)) || 0;

function parseDelimited(text, separator, limit = 1000) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; if (rows.length >= limit) return {rows, more: true}; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return {rows, more: false};
}

/* ---------- Viewer ---------- */

export function createViewer({project, api, loaded, onRender, onAnnotate, gameScale}) {
  const dialog = document.querySelector('#viewer');
  const body = dialog.querySelector('#viewBody'), name = dialog.querySelector('#viewName'), meta = dialog.querySelector('#viewMeta');
  const openLink = dialog.querySelector('#viewOpen'), downloadLink = dialog.querySelector('#viewDownload'), annotateButton = dialog.querySelector('#viewAnnotate');
  let ticket = 0;
  // The close event arrives later; skip it if another file was opened meanwhile.
  dialog.addEventListener('close', () => { if (!dialog.open) { ticket++; body.replaceChildren(); } });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  dialog.querySelector('#viewClose').onclick = () => dialog.close();
  function links(view, download) {
    openLink.hidden = !view; downloadLink.hidden = !download;
    if (view) openLink.href = view;
    if (download) downloadLink.href = download;
  }
  function frame(title, subtitle) {
    name.textContent = title; name.title = title; meta.textContent = subtitle || '';
    body.replaceChildren(); body.className = 'viewbody';
    links(null, null);
    if (annotateButton) { annotateButton.hidden = true; annotateButton.onclick = null; }
    if (!dialog.open) dialog.showModal();
  }
  const note = (html, extra = '') => { body.innerHTML = '<div class="viewempty">' + html + extra + '</div>'; };
  // A small Rendered / Source switch for Markdown and tables.
  function toggle(views) {
    const bar = document.createElement('div'); bar.className = 'viewtabs';
    const pane = document.createElement('div'); pane.className = 'viewpane';
    const show = key => {
      for (const b of bar.children) b.classList.toggle('active', b.dataset.view === key);
      pane.replaceChildren(views[key]()); onRender?.();
    };
    for (const key of Object.keys(views)) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'button'; b.dataset.view = key; b.textContent = key;
      b.onclick = () => show(key); bar.append(b);
    }
    body.append(bar, pane); show(Object.keys(views)[0]);
  }
  function codeView(text, line) {
    const pre = document.createElement('pre'); pre.className = 'viewcode';
    const lines = text.split('\n');
    if (lines.length > 20000) { pre.textContent = text; return pre; }
    pre.innerHTML = lines.map((l, i) => '<span class="ln' + (i + 1 === line ? ' hit' : '') + '" data-n="' + (i + 1) + '">' + esc(l) + '</span>').join('');
    if (line) requestAnimationFrame(() => pre.querySelector('.hit')?.scrollIntoView({block: 'center'}));
    return pre;
  }
  function tableView(text, separator) {
    const {rows, more} = parseDelimited(text, separator);
    const wrap = document.createElement('div'); wrap.className = 'viewtable md';
    const width = Math.max(0, ...rows.map(r => r.length));
    wrap.innerHTML = '<div class="mdtable"><table>' + rows.map((r, i) => '<tr>' + Array.from({length: width}, (_, j) => (i ? '<td>' : '<th>') + esc(r[j] ?? '') + (i ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table></div>' +
      (more ? '<p class="muted small">Showing the first 1,000 rows. Download the file to see the rest.</p>' : '');
    return wrap;
  }
  async function openFile(source) {
    const t = ++ticket;
    frame(basename(String(source).replace(/(?::\d+(?::\d+)?|#L\d+)$/, '')), 'Loading…');
    let info;
    try { info = await api('file-info?path=' + encodeURIComponent(source)); }
    catch (e) { if (t === ticket) { meta.textContent = ''; note(esc(e.message), '<small>' + esc(source) + '</small>'); } return; }
    if (t !== ticket) return;
    const view = fileURL(project(), info.path), download = fileURL(project(), info.path, true);
    name.textContent = info.path.startsWith('relay-attachments/') ? info.name.replace(/^[0-9a-f]{8}-/, '') : info.name; name.title = info.path;
    meta.textContent = info.path + ' · ' + sizeLabel(info.size) + ' · ' + new Date(info.modified).toLocaleString();
    links(view, download);
    body.classList.add('kind-' + info.kind);
    if (info.kind === 'image') {
      const img = assetView({body, url: view, name: info.name, path: info.path, gameScale: gameScale?.()});
      img.title = 'Click to switch between fit and actual size';
      if (onAnnotate && annotateButton && annotatable(info.name)) {
        const start = () => {
          if (t !== ticket) return;
          annotateButton.hidden = false;
          annotateButton.onclick = () => {
            annotateButton.hidden = true;
            annotate({body, image: img, name: info.name, path: info.path,
              onDone: async result => { await onAnnotate(result); if (t === ticket) dialog.close(); },
              onCancel: () => openFile(source)});
          };
        };
        if (img.complete && img.naturalWidth) start(); else img.addEventListener('load', start, {once: true});
      }
    } else if (info.kind === 'pdf') {
      const frameEl = document.createElement('iframe'); frameEl.src = view; frameEl.title = info.name; frameEl.className = 'viewframe';
      body.append(frameEl);
    } else if (info.kind === 'video' || info.kind === 'audio') {
      const media = document.createElement(info.kind); media.src = view; media.controls = true; media.className = 'viewmedia';
      body.append(media);
    } else if (info.kind === 'text') {
      if (info.size > info.previewLimit) { note('This file is ' + sizeLabel(info.size) + ', too large to preview here.', '<br><a class="button" href="' + esc(download) + '">Download</a>'); return; }
      let text;
      try { const r = await fetch(view); if (!r.ok) throw Error(); text = await r.text(); }
      catch { if (t === ticket) note('The file could not be read.'); return; }
      if (t !== ticket) return;
      const ext = extension(info.path), line = lineOf(source);
      if (['md', 'markdown'].includes(ext) && !line) toggle({
        Rendered: () => { const d = document.createElement('div'); d.className = 'md viewmd'; d.innerHTML = markdown(text, project(), {loaded, base: dirname(info.path)}); return d; },
        Source: () => codeView(text, 0)});
      else if (['csv', 'tsv'].includes(ext) && !line) toggle({Table: () => tableView(text, ext === 'tsv' ? '\t' : ','), Source: () => codeView(text, 0)});
      else body.append(codeView(text, line));
    } else {
      note('Relay can’t preview this kind of file.', '<br><a class="button" href="' + esc(download) + '">Download ' + esc(info.name) + '</a>');
    }
  }
  function openImage(url, alt) {
    ticket++;
    frame(alt || basename(new URL(url, location.href).pathname), url);
    links(url, null);
    assetView({body, url, name: alt, path: null, gameScale: gameScale?.(), referrer: true});
  }
  // A blank viewer page for other views (such as a task's changes). Returns the body and a ticket check.
  function openPanel(title, subtitle) {
    const t = ++ticket;
    frame(title, subtitle);
    return {body, meta, current: () => t === ticket && dialog.open};
  }
  return {openFile, openImage, openPanel, gameScale: () => gameScale?.(), get open() { return dialog.open; }};
}

/* ---------- Paths in replies ---------- */

// Inline code that looks like a path becomes a link once the project confirms the file exists.
export function createPathLinks(api) {
  const known = new Map();
  let running = false, again = false;
  async function check() {
    if (running) { again = true; return; }
    const elements = Array.from(document.querySelectorAll('code.path:not([data-checked])'));
    if (!elements.length) return;
    running = true;
    try {
      const now = Date.now();
      const unknown = [...new Set(elements.map(e => e.dataset.path))].filter(p => { const k = known.get(p); return !k || (!k.ok && now - k.at > 15000); }).slice(0, 200);
      if (unknown.length) {
        const {found} = await api('files-exist', {paths: unknown});
        const hits = new Set(found);
        for (const p of unknown) known.set(p, {ok: hits.has(p), at: Date.now()});
      }
      for (const el of document.querySelectorAll('code.path:not([data-checked])')) {
        const k = known.get(el.dataset.path);
        if (!k) continue;
        el.dataset.checked = '';
        if (k.ok) { el.classList.add('exists'); el.title = 'Open ' + el.dataset.path; el.tabIndex = 0; el.setAttribute('role', 'link'); }
      }
    } catch {} finally {
      running = false;
      if (again) { again = false; queueMicrotask(check); }
    }
  }
  return check;
}

/* ---------- Composer attachments ---------- */

export const attachmentLimit = 25 * 1024 * 1024, maxAttachments = 10;

export function createAttachments({box, project, token, storageKey, api, onChange, onError}) {
  let items = [], seq = 0;
  const read = () => { try { return JSON.parse(localStorage.getItem(storageKey()) || '[]'); } catch { return []; } };
  function persist() {
    const ready = items.filter(a => a.status === 'ready').map(({path, name, size, kind}) => ({path, name, size, kind}));
    try { ready.length ? localStorage.setItem(storageKey(), JSON.stringify(ready)) : localStorage.removeItem(storageKey()); } catch {}
  }
  function release() { for (const a of items) if (a.preview) URL.revokeObjectURL(a.preview); }
  function render() {
    box.hidden = !items.length;
    box.innerHTML = items.map(a => {
      const thumb = a.kind === 'image' ? '<img src="' + esc(a.preview || fileURL(project(), a.path)) + '" alt="">' : '<b>' + esc(extLabel(a.name)) + '</b>';
      return '<div class="attach ' + a.status + '" data-key="' + a.key + '"' + (a.status === 'ready' ? ' data-file="' + esc(a.path) + '" title="Open ' + esc(a.name) + '" tabindex="0" role="button"' : '') + '>' +
        '<span class="athumb">' + thumb + '</span><span class="aname">' + esc(a.name) + '<small>' + (a.status === 'uploading' ? 'Uploading…' : sizeLabel(a.size)) + '</small></span>' +
        '<button type="button" class="aremove" data-remove-attach="' + a.key + '" aria-label="Remove ' + esc(a.name) + '">✕</button></div>';
    }).join('');
    onChange?.();
  }
  async function upload(item, file) {
    try {
      const r = await fetch('/api/attachments?' + new URLSearchParams({project: project(), name: file.name}), {
        method: 'POST', headers: {'X-Relay-Token': token(), 'Content-Type': 'application/octet-stream'}, body: file});
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Error(data.error || 'The upload failed.');
      Object.assign(item, {status: 'ready', path: data.path, name: data.name, size: data.size, kind: data.kind});
      if (!items.includes(item)) { api('attachments/remove', {path: data.path}).catch(() => {}); return; }
    } catch (e) {
      items = items.filter(a => a !== item);
      if (item.preview) URL.revokeObjectURL(item.preview);
      onError?.(file.name + ': ' + (e instanceof TypeError ? 'the upload failed. Files can be up to 25 MB.' : e.message));
    }
    persist(); render();
  }
  function add(list) {
    for (let file of list) {
      if (items.length >= maxAttachments) { onError?.('Attach up to ' + maxAttachments + ' files per message.'); break; }
      if (file.size > attachmentLimit) { onError?.(file.name + ' is larger than 25 MB.'); continue; }
      if (!file.size) { onError?.(file.name + ' is empty.'); continue; }
      // Pasted screenshots arrive as "image.png"; give them a findable name.
      if (/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
        const d = new Date(), two = n => String(n).padStart(2, '0');
        const stamp = d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
        file = new File([file], 'pasted-' + stamp + '.' + file.name.split('.').pop(), {type: file.type});
      }
      const image = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/.test(file.type);
      const item = {key: ++seq, status: 'uploading', name: file.name, size: file.size, kind: image ? 'image' : 'other', preview: image ? URL.createObjectURL(file) : null};
      items.push(item);
      upload(item, file);
    }
    render();
  }
  function remove(key) {
    const item = items.find(a => a.key === key);
    if (!item) return;
    items = items.filter(a => a !== item);
    if (item.preview) URL.revokeObjectURL(item.preview);
    if (item.status === 'ready') api('attachments/remove', {path: item.path}).catch(() => {});
    persist(); render();
  }
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-remove-attach]');
    if (b) { e.stopPropagation(); remove(Number(b.dataset.removeAttach)); }
  });
  return {
    add,
    load() { release(); items = read().filter(a => a?.path).map(a => ({...a, key: ++seq, status: 'ready'})); render(); },
    // After sending: the files stay in the project, only the composer is cleared.
    clear(key) { release(); items = []; try { localStorage.removeItem(key || storageKey()); } catch {} render(); },
    ready: () => items.filter(a => a.status === 'ready').map(a => a.path),
    get uploading() { return items.some(a => a.status === 'uploading'); },
    get count() { return items.length; },
  };
}
