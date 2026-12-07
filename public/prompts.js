// Saved prompts: one-click requests, for one project or for every project.
import { esc } from './markdown.js';
import { routes } from './routes.js';

export function createPrompts({button, menu, api, list, currentText, currentMode, onUse, onError, refresh}) {
  let editing = null;
  const close = () => { menu.hidden = true; button.setAttribute('aria-expanded', 'false'); editing = null; };
  const modeOptions = selected => '<option value="">Keep the selected workflow</option>' + Object.entries(routes).filter(([,r])=>!r.attachedOnly).map(([key, r]) =>
    '<option value="' + key + '"' + (key === selected ? ' selected' : '') + '>' + esc(r.label) + '</option>').join('');
  function form(p) {
    return '<div class="pform" data-form="' + (p?.id ?? 'new') + '"><label class="field">Name<input name="title" maxlength="80" required value="' + esc(p?.title || '') + '" placeholder="e.g. Review the last change"></label>' +
      '<label class="field">Prompt<textarea name="text" maxlength="8000" rows="4" required>' + esc(p?.text ?? currentText()) + '</textarea></label>' +
      '<label class="field">Workflow<select name="mode">' + modeOptions(p ? p.mode : currentMode()) + '</select></label>' +
      '<label class="check"><input type="checkbox" name="everywhere"' + (p ? (p.project == null ? ' checked' : '') : '') + '>Show in every project</label>' +
      '<div class="pbtns"><button type="button" class="button primary" data-save>Save</button><button type="button" class="button" data-cancel>Cancel</button></div><p class="err small" data-error></p></div>';
  }
  function render() {
    const items = list();
    if (editing !== null) { menu.innerHTML = form(editing === 'new' ? null : items.find(p => p.id === editing)); menu.querySelector('input')?.focus(); return; }
    menu.innerHTML = '<div class="phead"><b>Saved prompts</b><button type="button" class="linkbtn" data-new>Save current message…</button></div>' +
      (items.length ? '<ul class="plist">' + items.map(p => '<li><button type="button" class="puse" data-use="' + p.id + '" title="' + esc(p.text.slice(0, 300)) + '"><b>' + esc(p.title) + '</b><small>' +
        esc((p.mode ? routes[p.mode]?.label + ' · ' : '') + (p.project == null ? 'All projects' : 'This project')) + '</small></button>' +
        '<span class="pacts"><button type="button" class="linkbtn" data-edit="' + p.id + '">Edit</button><button type="button" class="linkbtn" data-remove="' + p.id + '" aria-label="Remove ' + esc(p.title) + '">Remove</button></span></li>').join('') + '</ul>'
        : '<p class="empty">No saved prompts yet.</p>') +
      '<p class="muted small">Using a prompt puts it in the message box so you can check it before sending.</p>';
  }
  button.addEventListener('click', () => {
    if (!menu.hidden) { close(); return; }
    editing = null; render(); menu.hidden = false; button.setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('mousedown', e => { if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close(); });
  menu.addEventListener('keydown', e => { if (e.key === 'Escape') { close(); button.focus(); } });
  menu.addEventListener('click', async e => {
    const use = e.target.closest('[data-use]');
    if (use) { const p = list().find(x => x.id === Number(use.dataset.use)); if (p) { close(); onUse(p); } return; }
    if (e.target.closest('[data-new]')) { editing = 'new'; render(); return; }
    const edit = e.target.closest('[data-edit]');
    if (edit) { editing = Number(edit.dataset.edit); render(); return; }
    if (e.target.closest('[data-cancel]')) { editing = null; render(); return; }
    const saveButton = e.target.closest('[data-save]');
    if (saveButton) { save(saveButton.closest('.pform')); return; }
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      const p = list().find(x => x.id === Number(remove.dataset.remove));
      if (!p || !confirm('Remove the saved prompt “' + p.title + '”?')) return;
      try { await api('prompts', {action: 'remove', id: p.id}); await refresh(); render(); } catch (err) { onError(err.message); }
    }
  });
  // The menu sits inside the message form, so it has no form of its own: Enter must not send the message.
  menu.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('.pform input')) { e.preventDefault(); save(e.target.closest('.pform')); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.matches('.pform textarea')) { e.preventDefault(); e.stopPropagation(); save(e.target.closest('.pform')); }
  });
  async function save(f) {
    const id = f.dataset.form;
    const field = name => f.querySelector('[name="' + name + '"]');
    if (!field('title').value.trim() || !field('text').value.trim()) { f.querySelector('[data-error]').textContent = 'Give the prompt a name and some text.'; return; }
    const body = {title: field('title').value, text: field('text').value, mode: field('mode').value || null, everywhere: field('everywhere').checked};
    try {
      if (id === 'new') await api('prompts', {action: 'add', ...body});
      else await api('prompts', {action: 'update', id: Number(id), ...body});
      editing = null; await refresh(); render();
    } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
  }
  return {close};
}
