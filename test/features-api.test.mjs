// The new backend endpoints, through the real server on disposable data and folders: merge-conflict resolution
// from Details, project connections, version-pinned references, Gallery briefs/roles/review inbox/preferred
// artwork, side chats with quote provenance, and the prepared Dots scope. New starts are held before anything
// is queued, so no agent is ever launched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/core/storage.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { gitAvailable, ensureRepo, baseline, addWorktree, commitWork, mergeAll } from '../src/projects/workspaces.mjs';
import { reviewInbox, fingerprint } from '../src/content/gallery.mjs';

const has = await gitAvailable();
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a00000000049454e44ae426082', 'hex');

test('side chats keep quote provenance and their own history (store)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-sidechat-'));
  const store = openStore(dir, fileURLToPath(new URL('..', import.meta.url))), project = store.defaultProject;
  try {
    const q = store.enqueue({requestKey: 'sc-1', projectId: project.id, sessionId: null, text: 'Main question', mode: 'claude', access: 'read', settings: {}});
    const m = store.startAgent(q.session, 'claude', 'claude', false, null, 'read', 'Answer', q.task, 0);
    store.finish(m, 'done', 'Alpha beta gamma. Delta epsilon.', null);
    const mainBefore = store.messages(q.session).length;
    const id = store.createSideChat({projectId: project.id, parent: q.session, quote: {message: m, text: 'beta gamma', start: 999}});
    let chat = store.sideChat(project.id, id);
    // Wrong offsets are corrected to the text's real position.
    assert.deepEqual(chat.quote, {message: m, text: 'beta gamma', start: 6, end: 16, state: 'same'});
    assert.equal(store.sessions(project.id).find(s => s.id === id).side_parent, q.session);
    assert.equal(store.sessions(project.id).find(s => s.id === q.session).side_parent, null);
    // The first question carries the quote; resending the same submission builds the same text.
    const first = store.sideChatPrompt(project.id, id, 'What does it mean?', 'k1');
    assert.match(first, /^This is a side chat about a passage quoted .*\n\n> beta gamma\n\nWhat does it mean\?$/s);
    const asked = store.enqueue({requestKey: 'k1', projectId: project.id, sessionId: id, text: first, mode: 'claude', access: 'read', settings: {}, side: true});
    assert.equal(asked.session, id);
    assert.equal(store.sideChatPrompt(project.id, id, 'What does it mean?', 'k1'), first);
    assert.equal(store.sideChatPrompt(project.id, id, 'And then?', 'k2'), 'And then?');
    const second = store.enqueue({requestKey: 'k2', projectId: project.id, sessionId: id, text: 'And then?', mode: 'claude', access: 'read', settings: {}, side: true});
    // Retrying the first quoted question after a second one was queued: the same text, so the same task, not a conflict.
    const retry = store.sideChatPrompt(project.id, id, 'What does it mean?', 'k1');
    assert.equal(retry, first);
    assert.deepEqual(store.enqueue({requestKey: 'k1', projectId: project.id, sessionId: id, text: retry, mode: 'claude', access: 'read', settings: {}, side: true}), asked);
    assert.equal(store.sideChatPrompt(project.id, id, 'And then?', 'k2'), 'And then?');
    assert.deepEqual(store.enqueue({requestKey: 'k2', projectId: project.id, sessionId: id, text: 'And then?', mode: 'claude', access: 'read', settings: {}, side: true}), second);
    // Another question under a used key is still refused by enqueue.
    assert.throws(() => store.enqueue({requestKey: 'k1', projectId: project.id, sessionId: id, text: store.sideChatPrompt(project.id, id, 'Something else', 'k1'), mode: 'claude', access: 'read', settings: {}, side: true}), e => e.status === 409);
    assert.equal(store.messages(q.session).length, mainBefore, 'nothing was added to the main conversation');
    assert.equal(store.tasks(q.session).length, 1, 'no task was added to the main conversation');
    // The quoted message changes: the quote says so.
    store.progress(m, 'Alpha beta gamma. Delta epsilon, edited.', null);
    assert.equal(store.sideChat(project.id, id).quote.state, 'moved');
    store.progress(m, 'Rewritten entirely.', null);
    assert.equal(store.sideChat(project.id, id).quote.state, 'changed');
    // Refused: a quote not in the message, a side chat of a side chat, a message from another session.
    assert.throws(() => store.createSideChat({projectId: project.id, parent: q.session, quote: {message: m, text: 'not there'}}), e => e.status === 409);
    assert.throws(() => store.createSideChat({projectId: project.id, parent: id}), e => e.status === 409);
    assert.throws(() => store.createSideChat({projectId: project.id, parent: q.session, quote: {message: 999999, text: 'x'}}), e => e.status === 404);
    store.saveSideChatDraft(project.id, id, 'half a thought');
    assert.equal(store.sideChat(project.id, id).draft, 'half a thought');
    store.archiveSideChat(project.id, id);
    assert.equal(store.sideChats(project.id, q.session).length, 0);
    assert.equal(store.sideChats(project.id, q.session, {archived: true}).length, 1);
    assert.throws(() => store.sideChatPrompt(project.id, id, 'x'), e => e.status === 409);
  } finally { store.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('questions in one side chat run one after another; different side chats run side by side (real queue)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-sidechat-queue-'));
  const store = openStore(dir, fileURLToPath(new URL('..', import.meta.url))), project = store.defaultProject;
  const started = [], gates = new Map();
  const queue = createQueue(store, job => { started.push(job.id); return new Promise(done => gates.set(job.id, done)); }, null, {limit: () => 1, sideLimit: () => 4});
  const settle = () => new Promise(r => setTimeout(r, 20));
  try {
    const main = store.enqueue({requestKey: 'q-main', projectId: project.id, sessionId: null, text: 'Main', mode: 'claude', access: 'read', settings: {}});
    store.claimNext(); store.finishTask(main.task, 'done');
    const a = store.createSideChat({projectId: project.id, parent: main.session}), b = store.createSideChat({projectId: project.id, parent: main.session});
    const ask = (key, chat, text) => store.enqueue({requestKey: key, projectId: project.id, sessionId: chat, text, mode: 'claude', access: 'read', settings: {}, side: true}).task;
    const a1 = ask('a1', a, 'First in A'), a2 = ask('a2', a, 'Follow-up in A'), b1 = ask('b1', b, 'First in B');
    // An Ask-now question in the main conversation isn't a side chat: two of them may still run together.
    const n1 = ask('n1', main.session, 'Ask now 1'), n2 = ask('n2', main.session, 'Ask now 2');
    const all = queue.drain();
    await settle();
    assert.deepEqual(started, [a1, b1, n1, n2], 'the follow-up in A waits; B and the Ask-now questions start');
    assert.equal(store.tasks(a).find(t => t.id === a2).state, 'queued');
    gates.get(b1)();
    await settle();
    assert.ok(!started.includes(a2), 'another chat finishing does not release the follow-up in A');
    gates.get(a1)();
    await settle();
    assert.deepEqual(started, [a1, b1, n1, n2, a2], 'the follow-up starts once the previous answer is in');
    for (const id of [a2, n1, n2]) gates.get(id)();
    await all;
    assert.deepEqual(store.tasks(a).map(t => t.state), ['done', 'done']);
  } finally { queue.close(); store.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('new feature endpoints on the real server', {skip: !has && 'git missing', timeout: 90000}, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-features-'));
  const home = path.join(dir, 'home'), work = path.join(dir, 'proj'), other = path.join(dir, 'other');
  await fs.mkdir(home); await fs.mkdir(work); await fs.mkdir(other); await fs.mkdir(path.join(work, 'art'));
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.RELAY_WORKTREES = path.join(dir, 'worktrees');
  await fs.writeFile(process.env.GIT_CONFIG_GLOBAL, '');
  const root = fileURLToPath(new URL('..', import.meta.url));

  // A Build together conflict in the project folder.
  await fs.writeFile(path.join(work, 'shared.txt'), 'one\ntwo\nthree\n');
  await fs.writeFile(path.join(work, 'ref.txt'), 'reference v1\n');
  await fs.writeFile(path.join(work, 'art', 'hero.png'), png);
  const store = openStore(path.join(dir, 'data'), root);
  // Registered under its resolved path (the temp folder can be a short 8.3 name), as /api/run requires.
  const project = store.createProject('Features', await fs.realpath(work)), second = store.createProject('Other', other);
  const pairTask = store.enqueue({requestKey: 'pair-1', projectId: project.id, sessionId: null, text: 'Build it', mode: 'pair', access: 'project', settings: {}});
  store.claimNext(); store.finishTask(pairTask.task, 'blocked');
  const repo = await ensureRepo(work);
  const base = await baseline(repo, pairTask.task);
  const c = await addWorktree(repo, pairTask.task, 'claude', base.commit), x = await addWorktree(repo, pairTask.task, 'codex', base.commit);
  await fs.writeFile(path.join(c.folder, 'shared.txt'), 'one\ntwo by claude\nthree\n');
  await fs.writeFile(path.join(x.folder, 'shared.txt'), 'one\ntwo by codex\nthree\n');
  const cw = await commitWork(c, base.commit, 'claude'), xw = await commitWork(x, base.commit, 'codex');
  const merged = await mergeAll(repo, pairTask.task, base.commit, [c.branch, x.branch]);
  assert.equal(merged.ok, false);
  store.savePairWork(pairTask.task, 'base', {commit: base.commit, top: repo.top, prefix: ''});
  store.savePairWork(pairTask.task, 'claude', {branch: c.branch, commit: cw.commit, files: cw.files});
  store.savePairWork(pairTask.task, 'codex', {branch: x.branch, commit: xw.commit, files: xw.files});
  store.savePairWork(pairTask.task, 'merge', {dir: merged.merge.dir, state: 'conflict', conflicts: merged.conflicts, failed: merged.failed, head: merged.head});
  // A finished answer that mentions an image (a gallery output) and gives a side chat something to quote.
  const answer = store.startAgent(pairTask.session, 'claude', 'pair', true, null, 'project', 'Build', pairTask.task, 2);
  store.finish(answer, 'done', 'Drew the hero: `art/hero.png`. The palette is warm.', null);
  store.close();

  const port = 4426, url = 'http://127.0.0.1:' + port;
  const env = {...process.env, RELAY_PORT: String(port), RELAY_DATA_DIR: path.join(dir, 'data')}; delete env.STUDIO_WIDGET_PORT;
  const child = spawn(process.execPath, ['server.mjs'], {cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let log = ''; child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
  t.after(async () => {
    if (child.exitCode === null) { const ended = new Promise(resolve => child.once('exit', resolve)); child.kill(); await ended; }
    const resolved = path.resolve(dir);
    assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('relay-features-'));
    rmSync(resolved, {recursive: true, force: true});
  });
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw Error(log);
    try { const r = await fetch(url + '/api/studio-instance'); if (r.ok) break; } catch {}
    if (attempt === 80) throw Error('Server startup timed out: ' + log);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const get = async (p, code = 200) => { const r = await fetch(url + p); const body = await r.json(); assert.equal(r.status, code, p + ': ' + JSON.stringify(body)); return body; };
  const {token} = await get('/api/state?project=' + project.id);
  const post = async (p, data, code = 200) => {
    const r = await fetch(url + p, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify(data)});
    const body = await r.json(); assert.equal(r.status, code, p + ' ' + (data.action || '') + ': ' + JSON.stringify(body)); return body;
  };
  // Nothing may start: hold new starts before anything is queued.
  assert.equal((await post('/api/hold', {hold: true})).hold, true);
  const P = project.id, S = pairTask.session;

  // ---- Merge conflict: inspect, preview, stale and incomplete answers, save, continue. ----
  const session = await get('/api/session?project=' + P + '&id=' + S);
  const pw = session.pairWork[0];
  assert.equal(pw.merge.state, 'conflict');
  assert.equal(pw.merge.resolvable, true);
  assert.equal(pw.merge.failed, 'codex');
  assert.equal(pw.merge.resolution, null);
  const detail = await get('/api/pair/conflicts?project=' + P + '&root=' + pairTask.task);
  assert.deepEqual(detail.files.map(f => f.path), ['shared.txt']);
  assert.match(detail.files[0].sides.codex.text, /two by codex/);
  await get('/api/pair/conflicts?project=' + second.id + '&root=' + pairTask.task, 404);
  await post('/api/pair/resolve', {project: P, root: pairTask.task, action: 'preview', revision: 'stale', files: {'shared.txt': {choice: 'codex'}}}, 409);
  await post('/api/pair/resolve', {project: P, root: pairTask.task, action: 'save', revision: detail.revision, files: {}}, 400);
  const preview = await post('/api/pair/resolve', {project: P, root: pairTask.task, action: 'preview', revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: 'one\ntwo by both\nthree\n'}}});
  assert.equal(preview.files[0].preview, 'one\ntwo by both\nthree\n');
  const saved = await post('/api/pair/resolve', {project: P, root: pairTask.task, action: 'save', continue: true, revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: 'one\ntwo by both\nthree\n'}}});
  assert.deepEqual(saved.resolution.files, [{path: 'shared.txt', file: 'shared.txt', choice: 'custom', mode: '100644'}]);
  assert.equal(saved.resolution.current, true);
  assert.ok(saved.recovery.task > pairTask.task, 'continuing queues the Merge again');
  assert.equal(await fs.readFile(path.join(work, 'shared.txt'), 'utf8'), 'one\ntwo\nthree\n', 'nothing written to the folder');
  const after = await get('/api/session?project=' + P + '&id=' + S);
  assert.equal(after.pairWork[0].merge.resolution.current, true);
  assert.equal(after.tasks.at(-1).state, 'queued', 'held: no agent started');

  // ---- Connections and access. ----
  const conn = await get('/api/connections?project=' + P);
  assert.deepEqual(conn.builtIn.map(b => b.id), ['folder', 'git', 'claude', 'codex', 'phone', 'alerts', 'phonebox', 'dots']);
  const byId = Object.fromEntries(conn.builtIn.map(b => [b.id, b]));
  assert.equal(byId.folder.status, 'available');
  assert.equal(byId.git.status, 'available');
  assert.deepEqual([byId.dots.configured, byId.dots.status], [false, 'off']);
  assert.ok(['available', 'missing', 'limited', 'not-checked'].includes(byId.claude.status));
  assert.equal(byId.alerts.status, 'off');
  assert.deepEqual(Object.keys(conn.access.modes), ['read', 'project', 'full']);
  assert.equal(conn.access.last, 'project');
  const folderConn = await post('/api/connections', {project: P, action: 'add', name: 'Assets', kind: 'folder', target: other, access: 'read'}, 201);
  const siteConn = await post('/api/connections', {project: P, action: 'add', name: 'Docs site', kind: 'url', target: 'https://example.com/docs', access: 'read'}, 201);
  await post('/api/connections', {project: P, action: 'add', name: 'Bad', kind: 'url', target: 'ftp://x', access: 'read'}, 400);
  await post('/api/connections', {project: P, action: 'add', name: 'Bad', kind: 'url', target: 'https://u:p@example.com', access: 'read'}, 400);
  await post('/api/connections', {project: P, action: 'add', name: 'Bad', kind: 'folder', target: 'relative', access: 'read'}, 400);
  let saved2 = (await get('/api/connections?project=' + P)).saved;
  assert.deepEqual(saved2.map(s => [s.name, s.configured, s.status]), [['Assets', true, 'not-checked'], ['Docs site', true, 'not-checked']]);
  assert.equal((await post('/api/connections', {project: P, action: 'check', id: folderConn.id})).state, 'available');
  assert.equal((await post('/api/connections', {project: P, action: 'check', id: siteConn.id})).state, 'not-checked', 'web addresses are never contacted');
  saved2 = (await get('/api/connections?project=' + P)).saved;
  assert.equal(saved2[0].status, 'available'); assert.ok(saved2[0].verified);
  // Changing the target drops the old check result.
  await post('/api/connections', {project: P, action: 'update', id: folderConn.id, name: 'Assets', kind: 'folder', target: path.join(other, 'gone'), access: 'write'});
  assert.equal((await get('/api/connections?project=' + P)).saved[0].status, 'not-checked');
  assert.equal((await post('/api/connections', {project: P, action: 'check', id: folderConn.id})).state, 'missing');
  assert.equal((await get('/api/connections?project=' + second.id)).saved.length, 0, 'connections stay in their project');
  await post('/api/connections', {project: second.id, action: 'remove', id: siteConn.id}, 404);
  await post('/api/connections', {project: P, action: 'remove', id: siteConn.id});

  // ---- Version-pinned references. ----
  const pinned = await post('/api/references', {project: P, action: 'pin', path: 'ref.txt', title: 'Spec'}, 201);
  await post('/api/references', {project: P, action: 'pin', path: 'ref.txt'}, 409);
  await post('/api/references', {project: P, action: 'pin', path: '../outside.txt'}, 404);
  let refs = (await get('/api/references?project=' + P)).references;
  assert.deepEqual(refs.map(r => [r.path, r.latest, r.source, r.title]), [['ref.txt', 1, 'same', 'Spec']]);
  await fs.writeFile(path.join(work, 'ref.txt'), 'reference v2\n');
  assert.equal((await get('/api/references?project=' + P)).references[0].source, 'changed');
  const v2 = await post('/api/references', {project: P, action: 'pin', path: 'ref.txt'}, 201);
  assert.equal(v2.ref, pinned.ref);
  assert.deepEqual([pinned.version, v2.version], [1, 2]);
  refs = (await get('/api/references?project=' + P)).references;
  assert.deepEqual(refs[0].versions.map(v => [v.version, v.title]), [[1, 'Spec'], [2, 'Spec']]);
  await fs.rm(path.join(work, 'ref.txt'));
  assert.equal((await get('/api/references?project=' + P)).references[0].source, 'missing');
  const v1 = await fetch(url + '/api/reference-file?project=' + P + '&id=' + pinned.id);
  assert.equal(await v1.text(), 'reference v1\n', 'version 1 keeps its pinned content');
  assert.equal((await fetch(url + '/api/reference-file?project=' + second.id + '&id=' + pinned.id)).status, 404);
  await post('/api/references', {project: P, action: 'describe', ref: pinned.ref, title: 'Spec (final)', note: 'Use v2'});
  assert.equal((await get('/api/references?project=' + P)).references[0].title, 'Spec (final)');

  // ---- Gallery: inbox, decisions on exact content, briefs, roles, preferred artwork. ----
  let gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.deepEqual(gallery.inbox.map(i => i.path), ['art/hero.png']);
  const hero = gallery.groups[0].items.find(i => i.path === 'art/hero.png');
  assert.match(hero.hash, /^[0-9a-f]{64}$/); assert.equal(hero.review, null);
  const brief = await post('/api/gallery/briefs', {project: P, action: 'add', title: 'Hero portrait', text: 'Warm palette, three-quarter view'}, 201);
  // Without a version, the reference's latest version at that moment is recorded; naming one records that version.
  const added = await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, ref: pinned.ref, role: 'style', note: 'Palette'});
  assert.deepEqual([added.ref, added.reference, added.version], [pinned.ref, v2.id, 2]);
  const exact = await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, reference: pinned.id, role: 'style', note: 'Palette'});
  assert.deepEqual([exact.ref, exact.reference, exact.version], [pinned.ref, pinned.id, 1]);
  // Changing only the role keeps the chosen version.
  assert.equal((await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, ref: pinned.ref, role: 'color', note: 'Palette'})).version, 1);
  await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, ref: pinned.ref, role: 'style', note: 'Palette'});
  await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, reference: 999999, role: 'style'}, 404);
  await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, reference: pinned.id, ref: 'another', role: 'style'}, 400);
  await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, ref: pinned.ref, role: 'sparkle'}, 400);
  await post('/api/gallery/briefs', {project: P, action: 'reference', id: brief.id, ref: 'nope', role: 'style'}, 404);
  await post('/api/gallery/review', {project: P, path: 'art/hero.png', hash: hero.hash, decision: 'approved', note: 'Good', brief: brief.id, task: pairTask.task}, 201);
  await post('/api/gallery/review', {project: P, path: 'art/hero.png', hash: 'x', decision: 'approved'}, 400);
  await post('/api/gallery/review', {project: P, path: 'art/hero.png', hash: hero.hash, decision: 'maybe'}, 400);
  gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.deepEqual(gallery.inbox, []);
  assert.equal(gallery.groups[0].items.find(i => i.path === 'art/hero.png').review.decision, 'approved');
  const pref = await post('/api/preferred', {project: P, action: 'add', id: S, path: 'art/hero.png', task: pairTask.task}, 201);
  await post('/api/gallery/briefs', {project: P, action: 'update', id: brief.id, preferred: pref.id, state: 'done'});
  await post('/api/gallery/briefs', {project: P, action: 'update', id: brief.id, preferred: 99999}, 404);
  await post('/api/gallery/briefs', {project: second.id, action: 'update', id: brief.id, state: 'archived'}, 404);
  gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.deepEqual(gallery.briefs.map(b => [b.title, b.state, b.preferred, b.references]), [['Hero portrait', 'done', pref.id, [{ref: pinned.ref, reference: pinned.id, version: 1, hash: refs[0].versions[0].hash, role: 'style', note: 'Palette'}]]]);
  // The copy a brief names as its preferred artwork can't be deleted: the brief would point at missing artwork.
  const kept = await post('/api/preferred', {project: P, action: 'remove', preferred: pref.id}, 409);
  assert.match(kept.error, /preferred artwork of the brief “Hero portrait”/);
  assert.equal((await fetch(url + '/api/preferred-file?project=' + P + '&id=' + pref.id)).status, 200, 'the copy and its file are still there');
  gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.ok(gallery.preferred.some(p => p.id === pref.id));
  assert.equal(gallery.briefs[0].preferred, pref.id);
  // Once the brief picks another copy (or none), it can go; the brief still names an existing copy or none.
  await fs.writeFile(path.join(work, 'art', 'alt.png'), Buffer.concat([png, Buffer.from('alt')]));
  const alt = await post('/api/preferred', {project: P, action: 'add', id: S, path: 'art/alt.png'}, 201);
  await post('/api/gallery/briefs', {project: P, action: 'update', id: brief.id, preferred: alt.id});
  await post('/api/preferred', {project: P, action: 'remove', preferred: pref.id});
  await post('/api/preferred', {project: P, action: 'remove', preferred: pref.id}, 404);
  await post('/api/gallery/briefs', {project: P, action: 'update', id: brief.id, preferred: null});
  await post('/api/preferred', {project: P, action: 'remove', preferred: alt.id});
  gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.deepEqual([gallery.briefs[0].preferred, gallery.preferred.filter(p => [pref.id, alt.id].includes(p.id))], [null, []]);
  await fs.rm(path.join(work, 'art', 'alt.png'));
  // New content comes back to the inbox: a decision belongs to the exact content it was made on.
  await fs.writeFile(path.join(work, 'art', 'hero.png'), Buffer.concat([png, Buffer.from('changed')]));
  gallery = await get('/api/gallery?project=' + P + '&id=' + S);
  assert.deepEqual(gallery.inbox.map(i => i.path), ['art/hero.png']);
  // The version a brief uses can't be removed; another one can.
  await post('/api/references', {project: P, action: 'remove', ref: pinned.ref, id: pinned.id}, 409);
  await post('/api/references', {project: P, action: 'remove', ref: pinned.ref, id: v2.id});
  assert.equal((await get('/api/references?project=' + P)).references[0].versions.length, 1);
  assert.equal((await get('/api/gallery?project=' + P + '&id=' + S)).briefs[0].references[0].version, 1, 'removing another version keeps the version the brief uses');
  // Version numbers are never reused: after version 2 was removed, new content becomes version 3, not 2 again.
  await fs.writeFile(path.join(work, 'ref.txt'), 'reference v3\n');
  const v3 = await post('/api/references', {project: P, action: 'pin', path: 'ref.txt'}, 201);
  assert.deepEqual([v3.ref, v3.version], [pinned.ref, 3]);
  assert.deepEqual((await get('/api/references?project=' + P)).references[0].versions.map(v => v.version), [1, 3]);
  assert.equal(await (await fetch(url + '/api/reference-file?project=' + P + '&id=' + v3.id)).text(), 'reference v3\n');
  assert.equal((await get('/api/gallery?project=' + P + '&id=' + S)).briefs[0].references[0].version, 1, 'a newer version does not change the brief');
  await post('/api/references', {project: P, action: 'remove', ref: pinned.ref});
  assert.deepEqual((await get('/api/references?project=' + P)).references, []);
  assert.deepEqual((await get('/api/gallery?project=' + P + '&id=' + S)).briefs[0].references, [], 'removing the reference removes its role');

  // ---- Side chats through the API: quote, draft, ask (held), main conversation untouched. ----
  const before = (await get('/api/session?project=' + P + '&id=' + S)).messages.length;
  const created = await post('/api/side-chats', {project: P, action: 'create', session: S, quote: {message: answer, text: 'The palette is warm.'}}, 201);
  assert.equal(created.chat.quote.state, 'same');
  await post('/api/side-chats', {project: P, action: 'draft', chat: created.chat.id, draft: 'Why warm?'});
  assert.equal((await get('/api/side-chats?project=' + P + '&session=' + S)).chats[0].draft, 'Why warm?');
  const asked = await post('/api/side-chats', {project: P, action: 'ask', chat: created.chat.id, agent: 'claude', text: 'Why warm?', requestKey: 'side-ask-1'}, 202);
  assert.equal(asked.session, created.chat.id); assert.equal(asked.side, true);
  const again = await post('/api/side-chats', {project: P, action: 'ask', chat: created.chat.id, agent: 'claude', text: 'Why warm?', requestKey: 'side-ask-1'}, 202);
  assert.equal(again.task, asked.task, 'resending the same submission does not ask twice');
  const chats = (await get('/api/side-chats?project=' + P + '&session=' + S)).chats;
  assert.deepEqual([chats[0].draft, chats[0].running], ['', true]);
  assert.equal((await get('/api/session?project=' + P + '&id=' + S)).messages.length, before, 'nothing added to the main conversation');
  const sideTasks = (await get('/api/session?project=' + P + '&id=' + created.chat.id)).tasks;
  assert.equal(sideTasks.length, 1); assert.equal(sideTasks[0].side, 1); assert.equal(sideTasks[0].access, 'read');
  assert.match(sideTasks[0].text, /> The palette is warm\.\n\nWhy warm\?$/);
  await post('/api/side-chats', {project: P, action: 'create', session: S, quote: {message: answer, text: 'not in it'}}, 409);
  await post('/api/side-chats', {project: second.id, action: 'draft', chat: created.chat.id, draft: 'x'}, 404);
  await post('/api/side-chats', {project: P, action: 'ask', chat: created.chat.id, agent: 'claude', text: 'Edit files', requestKey: 'side-ask-2', access: 'full'}, 202)
    .then(r => assert.equal(r.side, true));
  assert.ok((await get('/api/state?project=' + P)).sessions.find(s => s.id === created.chat.id).side_parent === S);
  // /api/run into a side chat is held to the same rules: no editing access, no Build together, no main-queue task.
  const sideRun = {project: P, id: created.chat.id, text: 'Edit the files', mode: 'claude'};
  const refused = async (body) => assert.match((await post('/api/run', {...sideRun, ...body}, 409)).error, /side chat is read-only|one agent, read-only/);
  await refused({access: 'full', side: false, requestKey: 'side-run-1'});
  await refused({access: 'project', side: true, requestKey: 'side-run-2'});
  await refused({access: 'read', side: false, requestKey: 'side-run-3'});
  await refused({mode: 'pair', access: 'full', side: false, requestKey: 'side-run-4'});
  const runSide = await post('/api/run', {...sideRun, access: 'read', side: true, requestKey: 'side-run-5'}, 202);
  assert.equal(runSide.session, created.chat.id); assert.equal(runSide.side, true);
  const chatTasks = (await get('/api/session?project=' + P + '&id=' + created.chat.id)).tasks;
  assert.deepEqual(chatTasks.map(t => [t.side, t.access]), chatTasks.map(() => [1, 'read']), 'every task in a side chat is a read-only side question');

  // ---- Dots: the prepared scope is off and every blocker is open. ----
  const dots = await get('/api/dots-scope');
  assert.equal(dots.enabled, false); assert.equal(dots.approved, null);
  assert.deepEqual(dots.blockers.map(b => [b.id, b.open]), [['account', true], ['sample', true], ['transport', true], ['approval', true]]);

  // Still nothing ran.
  assert.ok((await get('/api/session?project=' + P + '&id=' + created.chat.id)).tasks.every(t => t.state === 'queued'));
});

test('an output reviewed long ago stays reviewed after more than 500 newer decisions (Gallery review inbox)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-reviews-'));
  const folder = path.join(dir, 'proj');
  await fs.mkdir(path.join(folder, 'art'), {recursive: true});
  await fs.writeFile(path.join(folder, 'art', 'old.png'), png);
  await fs.writeFile(path.join(folder, 'art', 'new.png'), Buffer.concat([png, Buffer.from('new')]));
  const store = openStore(path.join(dir, 'data'), fileURLToPath(new URL('..', import.meta.url)));
  try {
    const project = store.createProject('Reviews', folder);
    const item = async name => { const s = await fs.stat(path.join(folder, 'art', name)); return {path: 'art/' + name, name, kind: 'image', size: s.size, modified: s.mtimeMs}; };
    const groups = [{task: 7, items: [await item('old.png'), await item('new.png')]}];
    const oldHash = await fingerprint(folder, groups[0].items[0]);
    store.reviewOutput(project.id, {path: 'art/old.png', hash: oldHash, decision: 'approved', text: 'Keep'});
    for (let i = 0; i < 520; i++) store.reviewOutput(project.id, {path: 'art/other-' + i + '.png', hash: i.toString(16).padStart(64, '0'), decision: 'rejected'});
    const recent = store.outputReviews(project.id);
    assert.equal(recent.length, 500);
    assert.ok(!recent.some(r => r.path === 'art/old.png'), 'the old decision is past the recent list');
    const inbox = await reviewInbox({folder, groups, lookup: pairs => store.reviewsFor(project.id, pairs)});
    assert.deepEqual(inbox.map(i => i.path), ['art/new.png'], 'only the never-reviewed output is in the inbox');
    assert.equal(groups[0].items[0].review.decision, 'approved');
    assert.equal(groups[0].items[0].review.note, 'Keep');
    // Another project's decisions are not used, and changed content returns to the inbox.
    const second = store.createProject('Elsewhere', path.join(dir, 'other'));
    assert.equal(store.reviewsFor(second.id, [{path: 'art/old.png', hash: oldHash}]).size, 0);
    assert.equal(store.reviewsFor(project.id, [{path: 'art/old.png', hash: 'f'.repeat(64)}]).size, 0);
    // The latest decision for the exact content wins.
    store.reviewOutput(project.id, {path: 'art/old.png', hash: oldHash, decision: 'changes', text: 'Darker'});
    assert.equal(store.reviewsFor(project.id, [{path: 'art/old.png', hash: oldHash}]).get('art/old.png\0' + oldHash).decision, 'changes');
  } finally { store.close(); rmSync(dir, {recursive: true, force: true}); }
});
