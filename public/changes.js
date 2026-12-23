// A task's changes: the before/after view of every project file it touched, and undo/redo.
import { esc } from './markdown.js';
import { diffLines, diffHTML, diffStats } from './diff.js';
import { sizeLabel } from './files.js';

const statusLabels = {added: 'Added', deleted: 'Deleted', modified: 'Changed'};

export function createChanges({viewer, api, project, onChange, onError}) {
  const contentURL = (task, file, side) => {
    const u = new URL('/api/change-content', location.origin);
    u.searchParams.set('project', project()); u.searchParams.set('task', task); u.searchParams.set('path', file); u.searchParams.set('side', side);
    return u.pathname + u.search;
  };
  async function text(task, change, side) {
    if (side === 'before' ? !change.existed : !change.exists) return '';
    const r = await fetch(contentURL(task, change.path, side));
    if (!r.ok) throw Error('That version isn’t available.');
    if (!(r.headers.get('content-type') || '').startsWith('text/')) return null;
    return r.text();
  }
  async function fill(box, task, change) {
    if (box.dataset.loaded) return;
    box.dataset.loaded = '1';
    if (!change.restorable) { box.innerHTML = '<p class="muted">Relay has no saved content for this file because of a snapshot limit or unsupported file type. Its contents can’t be compared or restored.</p>'; return; }
    if (change.kind === 'image') {
      const side = (label, s, has) => '<figure><figcaption>' + label + '</figcaption>' + (has ? '<img src="' + esc(contentURL(task, change.path, s)) + '" alt="' + esc(label + ' ' + change.path) + '">' : '<div class="muted">None</div>') + '</figure>';
      box.innerHTML = '<div class="imgdiff">' + side('Before', 'before', change.existed) + side('After', 'after', change.exists) + '</div>';
      return;
    }
    box.innerHTML = '<p class="muted">Loading…</p>';
    try {
      const [before, after] = await Promise.all([text(task, change, 'before'), text(task, change, 'after')]);
      if (before == null || after == null) { box.innerHTML = '<p class="muted">Binary file · ' + sizeLabel(change.size || 0) + '. Relay can’t show a line diff for it, but undo restores it.</p>'; return; }
      const ops = diffLines(before, after);
      if (!ops) { box.innerHTML = '<p class="muted">This file is too large to compare here.</p>'; return; }
      box.innerHTML = diffHTML(ops);
      const stats = diffStats(ops);
      const head = box.closest('details')?.querySelector('.cstats');
      if (head) head.innerHTML = '<span class="plus">+' + stats.added + '</span> <span class="minus">−' + stats.removed + '</span>';
    } catch (e) { box.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }

  // Where each file stands now (worked out on the server from the file's current contents).
  const currentLabels = {after: 'Task’s version', before: 'Restored', edited: 'Edited since', other: 'Not a file now', uncovered: 'No saved copy'};
  async function open(task, title) {
    const panel = viewer.openPanel(title ? 'Changes · ' + title : 'Changes', 'Loading…');
    let info;
    try { info = await api('changes?task=' + task); }
    catch (e) { if (panel.current()) { panel.meta.textContent = ''; panel.body.innerHTML = '<div class="viewempty">' + esc(e.message) + '</div>'; } return; }
    if (!panel.current()) return;
    const files = info.changes;
    const states = files.map(c => c.current);
    const restored = states.filter(x => x === 'before').length, applied = states.filter(x => x === 'after' || x === 'edited').length;
    const partial = restored > 0 && applied > 0;
    panel.meta.textContent = files.length + ' file' + (files.length === 1 ? '' : 's') + (partial ? ' · partially restored' : info.undone ? ' · undone ' + new Date(info.undone).toLocaleString() : '');
    panel.body.className = 'viewbody changesview';
    if (info.taking) { panel.body.innerHTML = '<div class="viewempty">The task is still running. Its changes appear here when it finishes.</div>'; return; }
    if (!files.length) { panel.body.innerHTML = '<div class="viewempty">This task didn’t change any project files.</div>'; return; }
    const actions = (applied ? '<button type="button" class="button danger" data-undo>' + (partial ? 'Undo the rest' : 'Undo these changes') + '</button>' : '') +
      (restored ? '<button type="button" class="button" data-redo>' + (partial ? 'Redo restored files' : 'Redo these changes') + '</button>' : '');
    const intro = partial ? 'Partially restored: ' + restored + ' of ' + files.length + ' files are back to how they were before the task; the rest still have the task’s changes.'
      : restored && !applied ? 'These changes were undone. Redo puts the task’s version back.' : 'What this task changed in the project. Undo puts every file back the way it was before the task, or use the buttons on one file.';
    panel.body.innerHTML = '<div class="changebar"><span>' + esc(intro) + '</span>' +
      (info.sharedChanges ? '<span class="muted small">Concurrent tasks shared these files. Undo and redo are unavailable.</span>' : info.busy ? '<span class="muted small">A task is running in this project; undo is available when it finishes.</span>' : actions) + '</div>' +
      (info.skipped?.length ? '<p class="muted small">Not restorable (snapshot limit or unsupported file type): ' + info.skipped.map(esc).join(', ') + '</p>' : '') +
      files.map((c, i) => {
        const cur = c.current, one = !info.sharedChanges && !info.busy && c.restorable && cur && cur !== 'other';
        const fileButtons = one ? (cur !== 'before' ? '<button type="button" class="linkbtn" data-undo-file="' + i + '" title="Put just this file back the way it was before the task">Undo file</button>' : '') +
          (cur !== 'after' ? '<button type="button" class="linkbtn" data-redo-file="' + i + '" title="Put back the task’s version of just this file">Redo file</button>' : '') : '';
        const openable = cur === 'before' ? c.existed : c.exists;
        return '<details class="cfile" data-i="' + i + '"' + (i < 4 ? ' open' : '') + '><summary><span class="cstatus ' + c.status + '">' + statusLabels[c.status] + '</span>' +
          '<code>' + esc(c.path) + '</code><span class="cstats"></span>' + (cur ? '<span class="ccurrent ' + cur + '">' + esc(currentLabels[cur] || cur) + '</span>' : '') +
          fileButtons + (openable ? '<button type="button" class="linkbtn" data-file="' + esc(c.path) + '">Open</button>' : '') + '</summary><div class="cdiff"></div></details>';
      }).join('');
    const fillAt = d => fill(d.querySelector('.cdiff'), task, files[Number(d.dataset.i)]);
    for (const d of panel.body.querySelectorAll('details.cfile')) {
      if (d.open) fillAt(d);
      d.addEventListener('toggle', () => { if (d.open) fillAt(d); });
    }
    panel.body.querySelector('.changebar').addEventListener('click', async e => {
      const b = e.target.closest('[data-undo],[data-redo]'); if (!b) return;
      const redo = b.hasAttribute('data-redo');
      if (await restore(task, redo, redo ? restored : applied) && panel.current()) open(task, title);
    });
    panel.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-undo-file],[data-redo-file]'); if (!b) return;
      e.preventDefault();
      const redo = b.hasAttribute('data-redo-file'), c = files[Number(b.dataset.undoFile ?? b.dataset.redoFile)];
      b.disabled = true;
      if (await restore(task, redo, 1, c.path) && panel.current()) open(task, title); else b.disabled = false;
    });
  }

  // Undo (or redo) a task's changes, or one file of them, asking before overwriting files edited since.
  async function restore(task, redo = false, count = 0, file = null) {
    const what = file ? file : count ? count + ' file' + (count === 1 ? '' : 's') : 'the files';
    const question = file
      ? (redo ? 'Put back the task’s version of ' + file + '?' : 'Undo the task’s changes to ' + file + ' only? Other files from this task keep their changes, so they may no longer fit together.')
      : redo ? 'Put back the changes this task made to ' + what + '?' : 'Undo the changes this task made to ' + what + '? Files go back to how they were before the task.';
    if (!confirm(question)) return false;
    const request = {task, redo, ...(file ? {path: file} : {})};
    try {
      done(await api('undo', request), redo);
      return true;
    } catch (e) {
      const conflicts = e.data?.conflicts;
      if (!conflicts?.length) { onError(e.message); return false; }
      const list = conflicts.slice(0, 8).map(c => '• ' + c.path + ' (' + c.reason + ')').join('\n') + (conflicts.length > 8 ? '\n…and ' + (conflicts.length - 8) + ' more' : '');
      if (!confirm(e.message + '\n\n' + list + '\n\n' + (redo ? 'Redo' : 'Undo') + ' anyway? Those later edits will be overwritten.')) return false;
      try { done(await api('undo', {...request, force: true}), redo); return true; }
      catch (err) { onError(err.message); return false; }
    }
  }
  function done(result, redo) {
    const extra = result.skipped?.length ? ' ' + result.skipped.length + ' file' + (result.skipped.length > 1 ? 's' : '') + ' had no saved contents and could not be restored.' : '';
    const conflicts=result.conflicts?.length?' Conflicting files were reported: '+result.conflicts.map(c=>c.path).join(', ')+'.':'';
    const state = result.state === 'partial' ? ' The task is now partially restored.' : '';
    onChange?.((redo ? 'Changes put back' : 'Changes undone') + ': ' + result.restored + ' file' + (result.restored === 1 ? '' : 's') + '.' + extra + state + conflicts + (result.warning ? ' ' + result.warning : ''));
  }
  return {open, restore};
}
