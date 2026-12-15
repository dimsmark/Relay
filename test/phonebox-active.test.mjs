// A real desktop backend and queue, a real browser-profile backend and the real Studio viewer, with a local stand-in
// CLI and PhoneBox receiver.
// No paid provider, installed database, or real PhoneBox is used.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

const app = process.env.RELAY_CHECK_APP || path.resolve(import.meta.dirname, '..');
const node = process.env.RELAY_CHECK_NODE || process.execPath;
// The viewer never ships in the desktop package; it always runs from this checkout.
const viewerScript = path.resolve(import.meta.dirname, '..', 'studio-widget.mjs');

test('a running desktop task shows in the Studio room and reaches PhoneBox through one sender', {timeout: 120000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-phonebox-active-'));
  const children = [], clients = [], pushes = [], cleanups = [];
  const receiver = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.method === 'POST') pushes.push(JSON.parse(body));
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url === '/api/info' ? '{"version":"test","connected":true,"via":"Wi-Fi"}' : '{}');
  });
  t.after(async () => {
    for (const cleanup of cleanups) await cleanup();
    for (const client of clients) await client.post('session/delete', {session: client.session}).catch(() => {});
    for (const child of children.reverse()) if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    receiver.closeAllConnections(); await new Promise(r => receiver.close(r));
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  });
  await new Promise(r => receiver.listen(0, '127.0.0.1', r));
  const bin = path.join(dir, 'bin'); await fs.mkdir(bin);
  const fake = "for await(const c of process.stdin){};console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Local test worker ready'}]}}));setInterval(()=>{},1000);";
  await fs.writeFile(path.join(bin, 'claude.mjs'), fake);
  if (process.platform === 'win32') await fs.writeFile(path.join(bin, 'claude.cmd'), '@"' + node + '" "%~dp0\\claude.mjs" %*');
  else await fs.writeFile(path.join(bin, 'claude'), '#!' + node + '\n' + fake, {mode: 0o755});
  const until = async (check, label) => {
    for (let i = 0; i < 200; i++) { const value = await check(); if (value) return value; await delay(50); }
    throw Error('Timed out: ' + label);
  };
  const advertise = path.join(dir, 'desktop-studio.json');
  const viewerPort = await new Promise(r => { const probe = http.createServer(); probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }); });
  const viewer = 'http://127.0.0.1:' + viewerPort;
  async function start(name, desktop = true) {
    const project = path.join(dir, name); await fs.mkdir(project);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RELAY_|STUDIO_|PATH$)/i.test(key)));
    Object.assign(env, {PATH: bin + path.delimiter + process.env.PATH, RELAY_PORT: '0', RELAY_DATA_DIR: path.join(dir, name + '-data'),
      RELAY_PHONEBOX_URL: 'http://127.0.0.1:' + receiver.address().port});
    if (desktop) Object.assign(env, {RELAY_DESKTOP_HOST: '1', RELAY_INITIAL_PROJECT: project, RELAY_STUDIO_ADVERTISE: advertise, RELAY_STUDIO_VIEWER_URL: viewer});
    const child = spawn(node, [path.join(app, 'server.mjs')], {cwd: app, env, windowsHide: true, stdio: 'pipe'});
    children.push(child); let log = '';
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    const base = await until(() => { if (child.exitCode !== null) throw Error(log); return log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1]; }, name + ' server');
    const state = await (await fetch(base + '/api/state')).json();
    const get = async route => (await fetch(base + '/api/' + route + (route.includes('?') ? '&' : '?') + 'project=' + state.project.id)).json();
    const post = async (route, body) => {
      const r = await fetch(base + '/api/' + route, {method: 'POST', headers: {Origin: base, 'Content-Type': 'application/json', 'X-Relay-Token': state.token}, body: JSON.stringify({project: state.project.id, ...body})});
      const value = await r.json(); assert.ok(r.ok, JSON.stringify(value)); return value;
    };
    return {get, post, base, project: state.project.id, boot: state.boot};
  }
  const room = async query => { const r = await fetch(viewer + '/' + query); return {status: r.status, ...await r.json()}; };
  const active = await start('active'), browser = await start('browser', false);
  const task = await active.post('run', {mode: 'claude', access: 'read', text: 'Local PhoneBox integration check', requestKey: crypto.randomUUID()});
  active.session = task.session; clients.push(active);
  await until(async () => (await active.get('state')).blockers.some(b => b.agent === 'claude'), 'running queue entry');
  let session;
  try { await until(async () => JSON.stringify(session = await active.get('session?id=' + task.session)).includes('Local test worker ready'), 'stand-in CLI output'); }
  catch (error) { throw Error(error.message + '\n' + JSON.stringify(session)); }

  // No viewer yet: with the switch on, the desktop app sends its own status and advertises itself.
  await assert.rejects(fs.access(advertise), 'nothing is advertised while the switch is off');
  await active.post('phonebox', {enabled: true});
  await until(() => pushes.some(p => p.value === 'Claude Code working'), 'busy delivery from the desktop app');
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(advertise, 'utf8'))).sort(), ['boot', 'port']);
  const ownSentAt = (await active.get('phonebox')).feed.sentAt;
  assert.ok(ownSentAt > 0);

  // The browser Relay's viewer starts (here by hand, on a spare port, reading the idle browser-profile backend).
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RELAY_|STUDIO_)/i.test(key)));
  Object.assign(env, {RELAY_PORT: new URL(browser.base).port, STUDIO_WIDGET_PORT: String(viewerPort), RELAY_WIDGET_BOOT: browser.boot,
    RELAY_PHONEBOX_URL: 'http://127.0.0.1:' + receiver.address().port, RELAY_STUDIO_ADVERTISE: advertise, RELAY_STUDIO_LAN: '0', RELAY_DATA_DIR: path.join(dir, 'viewer-data')});
  const widget = spawn(node, [viewerScript], {cwd: path.dirname(viewerScript), env, windowsHide: true, stdio: 'pipe'});
  children.push(widget);
  await until(async () => (await fetch(viewer + '/health').then(r => r.json()).catch(() => null))?.desktop === active.boot, 'viewer reads the desktop app');
  const health = await (await fetch(viewer + '/health')).json();
  assert.equal(health.sender, true);

  // The room: with no project chosen it opens the desktop project that has the running task.
  const first = await room('state?scope=project');
  assert.equal(first.status, 200);
  assert.deepEqual(first.project, {id: 'desktop:' + active.project, name: 'active · Desktop'});
  assert.equal(first.active.agent, 'claude');
  assert.equal(first.running.length, 1);
  assert.deepEqual(first.projects.map(p => [p.id, p.running]), [[browser.project, false], ['desktop:' + active.project, true]]);
  // Project switching across both Relays, by the ids the picker lists.
  const other = await room('state?project=' + encodeURIComponent(browser.project));
  assert.equal(other.project.id, browser.project);
  assert.equal(other.running.length, 0);
  assert.equal(other.active, null);
  assert.equal(other.projects.length, 2);
  const back = await room('state?project=' + encodeURIComponent('desktop:' + active.project));
  assert.equal(back.running[0].agent, 'claude');
  assert.equal((await room('state?project=desktop%3Anope')).status, 404);
  assert.equal((await room('state?project=nope')).status, 404);
  // The aggregate state (PhoneBox's native widget) counts the desktop task too. Nothing private crosses over.
  const all = await room('state');
  assert.equal(all.running.length, 1);
  assert.equal(all.running[0].project, 'active · Desktop');
  assert.ok(!JSON.stringify([first, all]).includes('Local PhoneBox integration check') && !JSON.stringify([first, all]).includes(dir), 'no request text or folder path');
  const visual = process.env.RELAY_STUDIO_BROWSER_CHECK === '1'
    ? await (await import('../desktop/studio-browser-probe.mjs')).studioBrowserProbe({dir,viewer,desktopProject:'desktop:'+active.project,browserProject:browser.project,cleanup:fn=>cleanups.push(fn)}) : null;

  // One sender: the desktop feed goes silent and the viewer carries the status across a full heartbeat.
  await until(async () => (await active.get('phonebox')).feed?.result === 'yielded', 'desktop feed yielded to the viewer');
  const before = pushes.length;
  await delay(33000);
  assert.ok(pushes.length > before, 'viewer heartbeat delivered');
  assert.ok(pushes.every(p => p.value === 'Claude Code working' && p.relay.running === 1), 'Idle never replaced the running status');
  // viewerCovers clears its snapshot while awaiting /health. Observe a completed probe,
  // rather than racing that brief empty snapshot at the heartbeat boundary.
  const yielded = await until(async()=>{const feed=(await active.get('phonebox')).feed;return feed?.result==='yielded'&&feed.viewer?feed:null;},'viewer coverage snapshot');
  assert.equal(yielded.result, 'yielded');
  assert.equal(yielded.sentAt, ownSentAt, 'the desktop app itself sent nothing more');
  assert.equal(yielded.viewer.value, 'Claude Code working');

  // The task ends: the room empties and Idle is delivered.
  await active.post('session/delete', {session: task.session}); clients.length = 0;
  await until(() => pushes.at(-1)?.value === 'Idle', 'task completion delivered');
  await until(async () => (await room('state?project=' + encodeURIComponent('desktop:' + active.project))).running?.length === 0, 'room back to idle');
  assert.equal((await room('state?scope=project')).project.id, browser.project, 'with nothing running the browser Relay’s project opens');
  await visual?.idle();

  // Switch off: the advertise file goes, the viewer drops the desktop projects, and the desktop app stays silent.
  await active.post('phonebox', {enabled: false});
  await assert.rejects(fs.access(advertise));
  await until(async () => (await room('state?scope=project')).projects?.length === 1, 'desktop projects gone from the picker');
  // The viewer may serve its last copy for up to 1.5 seconds.
  await until(async () => (await room('state?project=' + encodeURIComponent('desktop:' + active.project))).status === 503, 'desktop project no longer served');
  assert.equal((await active.get('phonebox')).feed, null);
});
