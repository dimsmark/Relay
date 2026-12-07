// Output gallery in the side panel: what each task produced (images, documents, other outputs),
// preferred copies that survive later overwrites, side-by-side comparison, and "use as reference".
import { esc, fileURL } from './markdown.js';
import { sizeLabel, extLabel } from './files.js';
import { diffLines, diffHTML } from './diff.js';
import { compareImages } from './asset-view.js';

const sourceLabels = {changed: 'changed', recorded: 'edited by agent', mentioned: 'mentioned'};
const textual = name => /\.(md|markdown|csv|tsv|txt|html?|svg|log|json)$/i.test(name);

export function createGallery({box, compareButton, hint, api, project, session, viewer, onReference, onToast, onError}) {
  let data = null, loadedFor = '', refs = [], loading = false;
  const selected = new Set();
  const preferredURL = (id, download) => '/api/preferred-file?' + new URLSearchParams({project: project(), id: String(id), ...(download ? {download: '1'} : {})});
  const urlOf = ref => ref.type === 'preferred' ? preferredURL(ref.id) : fileURL(project(), ref.path);
  function tile(ref) {
    const k = refs.push(ref) - 1;
    const thumb = ref.kind === 'image' ? '<img src="' + esc(urlOf(ref)) + '" alt="" loading="lazy">' : '<b>' + esc(extLabel(ref.name)) + '</b>';
    const meta = ref.type === 'preferred' ? 'Preferred copy · ' + new Date(ref.created).toLocaleString([], {dateStyle: 'short', timeStyle: 'short'})
      : sizeLabel(ref.size) + ' · ' + ref.sources.map(s => sourceLabels[s] || s).join(', ');
    return '<div class="gtile' + (ref.type === 'preferred' ? ' preferred' : '') + (selected.has(ref.key) ? ' picked' : '') + '" data-k="' + k + '">' +
      '<button type="button" class="gthumb" data-gopen title="Open ' + esc(ref.path) + '">' + thumb + '</button>' +
      '<div class="gname" title="' + esc(ref.path) + '">' + esc(ref.name.replace(/^[0-9a-f]{8}-/, '')) + '<small>' + esc(meta) + '</small></div>' +
      '<div class="gacts"><label class="gpick"><input type="checkbox" data-gpick' + (selected.has(ref.key) ? ' checked' : '') + '>Compare</label>' +
      '<button type="button" class="linkbtn" data-gref title="Attach a copy to your next message">Use as reference</button>' +
      (ref.type === 'preferred' ? '<button type="button" class="linkbtn" data-gunprefer>Remove</button>' : '<button type="button" class="linkbtn" data-gprefer title="Keep a copy of this version, even if the file is overwritten later">★ Prefer</button>') +
      '</div></div>';
  }
  function render() {
    refs = [];
    const keys = new Set();
    let html = '';
    if (data.preferred.length) {
      html += '<section class="ggroup"><h3>Preferred</h3><div class="ggrid">' + data.preferred.map(p => { const key = 'p' + p.id; keys.add(key); return tile({...p, type: 'preferred', key}); }).join('') + '</div></section>';
    }
    for (const g of data.groups) {
      html += '<section class="ggroup"><h3 title="' + esc(g.title) + '"><span class="pill sm ' + esc(g.state) + '">' + esc(g.state) + '</span>' + esc(g.title.slice(0, 70)) + '</h3><div class="ggrid">' +
        g.items.map(item => { const key = 'f' + item.path; keys.add(key); return tile({...item, type: 'file', task: g.task, key}); }).join('') + '</div></section>';
    }
    for (const key of [...selected]) if (!keys.has(key)) selected.delete(key);
    box.innerHTML = html || '<p class="empty">No outputs yet. Images, documents and other files that tasks create or mention appear here.</p>';
    updateCompare();
  }
  function updateCompare() {
    compareButton.hidden = !selected.size;
    compareButton.disabled = selected.size !== 2;
    compareButton.textContent = selected.size === 2 ? 'Compare 2' : 'Pick 2 to compare';
    hint.hidden = selected.size > 0;
  }
  async function load(force = false) {
    const id = session();
    if (!id) { data = null; loadedFor = ''; box.innerHTML = '<p class="empty">Outputs from this session’s tasks collect here.</p>'; compareButton.hidden = true; return; }
    if (loading) return;
    loading = true;
    try {
      const next = await api('gallery?id=' + encodeURIComponent(id));
      if (id !== session()) return;
      if (!force && JSON.stringify(next) === JSON.stringify(data)) return;
      data = next; loadedFor = id; render();
    } catch (e) { box.innerHTML = '<p class="empty">' + esc(e.message) + '</p>'; }
    finally { loading = false; }
  }
  async function asFile(ref) {
    const r = await fetch(urlOf(ref));
    if (!r.ok) throw Error('That file is no longer available.');
    const blob = await r.blob();
    return new File([blob], ref.name.replace(/^[0-9a-f]{8}-/, '').replace(/^[0-9a-f]{12}-/, ''), {type: blob.type});
  }
  async function compare() {
    const [a, b] = refs.filter((r, i, all) => selected.has(r.key) && all.findIndex(x => x.key === r.key) === i);
    if (!a || !b) return;
    const label = r => (r.type === 'preferred' ? 'Preferred · ' : '') + r.path;
    const panel = viewer.openPanel('Compare', label(a) + '  ↔  ' + label(b));
    panel.body.className = 'viewbody changesview';
    if (a.kind === 'image' && b.kind === 'image') {
      panel.body.className = 'viewbody';
      compareImages({body: panel.body, items: [a, b].map(r => ({url: urlOf(r), label: label(r), name: r.name})), gameScale: viewer.gameScale()});
      return;
    }
    if (textual(a.name) && textual(b.name)) {
      panel.body.innerHTML = '<p class="muted">Loading…</p>';
      try {
        const [x, y] = await Promise.all([a, b].map(async r => { const res = await fetch(urlOf(r)); if (!res.ok) throw Error('A file is no longer available.'); return res.text(); }));
        if (!panel.current()) return;
        const ops = diffLines(x, y);
        panel.body.innerHTML = '<p class="muted small">Lines only in the first file are red; lines only in the second are green.</p>' + (ops ? diffHTML(ops) : '<p class="muted">These files are too large to compare here.</p>');
      } catch (e) { panel.body.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
      return;
    }
    panel.body.innerHTML = '<div class="viewempty">Relay can compare two images or two text files side by side. Open these separately instead.</div>';
  }
  box.addEventListener('change', e => {
    const pick = e.target.closest('[data-gpick]'); if (!pick) return;
    const ref = refs[Number(pick.closest('[data-k]').dataset.k)];
    if (pick.checked) { if (selected.size >= 2) { pick.checked = false; onError?.('Pick two files to compare. Untick one first.'); return; } selected.add(ref.key); }
    else selected.delete(ref.key);
    pick.closest('.gtile').classList.toggle('picked', pick.checked);
    updateCompare();
  });
  box.addEventListener('click', async e => {
    const el = e.target.closest('[data-k]'); if (!el) return;
    const ref = refs[Number(el.dataset.k)], button = e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-gopen')) {
      if (ref.type === 'file') viewer.openFile(ref.path);
      else if (ref.kind === 'image') viewer.openImage(preferredURL(ref.id), ref.name);
      else window.open(preferredURL(ref.id), '_blank', 'noopener');
      return;
    }
    button.disabled = true;
    try {
      if (button.hasAttribute('data-gref')) { onReference(await asFile(ref)); onToast?.('Attached a copy of ' + ref.name.replace(/^[0-9a-f]{8,12}-/, '') + ' to your message.'); }
      if (button.hasAttribute('data-gprefer')) { await api('preferred', {action: 'add', id: session(), path: ref.path, task: ref.task ?? null}); onToast?.('Saved this version of ' + ref.path + ' as preferred.'); await load(true); }
      if (button.hasAttribute('data-gunprefer')) { if (!confirm('Remove this preferred copy? The project file itself is not affected.')) return; await api('preferred', {action: 'remove', preferred: ref.id}); await load(true); }
    } catch (err) { onError?.(err.message); }
    finally { button.disabled = false; }
  });
  compareButton.onclick = compare;
  return {load, get session() { return loadedFor; }};
}
