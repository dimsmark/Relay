// The desktop app's own PhoneBox feed: off by default, the Settings switch, the single-sender rule between two Relays,
// and the diagnostics behind Settings → PhoneBox status widget. Only a disposable local receiver is contacted.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {phoneboxFeed} from '../integrations/phonebox/push.mjs';
import {widgetState, mergeSnapshots, pickProject, combinedView, advertiseDesktop, withdrawDesktop, advertisedDesktop, DESKTOP_PREFIX} from '../src/platform/studio-state.mjs';
import {projectWidgetState} from '../public/studio-project.js';
import {checkPhonebox, checkSensorSource} from '../src/projects/project-connections.mjs';
import {phoneboxRows} from '../public/phonebox-settings.js';

const root = path.resolve(import.meta.dirname, '..');
const row = extra => ({task: 7, root: 7, project: 'p', name: 'Project', session: 's', agent: 'claude', phase: 'x', mode: 'team', step: 6, started: 1000, stepStarted: 2000, helpers: 0, pending: 0, ...extra});
const snapshot = blockers => ({now: 1, blockers, providerLimits: {}, settings: {codexModel: 'm', claudeModel: 'sonnet'}, agents: {codex: true, claude: true}, sessions: [], asking: 0, waiting: []});

function fakePhonebox() {
  const sent = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/info')) return {ok: true, json: async () => ({version: '0.11.0'})};
    sent.push(JSON.parse(options.body));
    return {ok: true, json: async () => ({})};
  };
  return {sent, fetchImpl};
}

test('the shared state builder gives the viewer and the desktop feed the same shape', () => {
  const state = widgetState(snapshot([row()]), 'boot');
  assert.deepEqual(Object.keys(state).sort(), ['active', 'agents', 'asking', 'attention', 'instance', 'limits', 'models', 'now', 'running', 'stages', 'waiting']);
  assert.equal(state.running.length, 1);
  assert.equal(state.active.agent, 'claude');
  assert.equal(widgetState(snapshot([]), 'boot').active, null);
});

test('one sender: the desktop feed contacts nothing while the viewer covers it, and sends again once the viewer is gone', async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push(url);
    if (url.endsWith('/api/info')) return {ok: true, json: async () => ({version: '0.11.0'})};
    return {ok: true, json: async () => ({})};
  };
  let covered = true, clock = 100000;
  const desktop = phoneboxFeed({url: 'http://127.0.0.1:1', read: async () => widgetState(snapshot([row()]), 'd'), fetchImpl, now: () => clock, yieldTo: async () => covered});
  assert.equal(await desktop.tick(), 'yielded');
  assert.equal(await desktop.tick(), 'yielded');
  assert.deepEqual(requests, [], 'no PhoneBox request at all while yielding');
  assert.equal(desktop.last.sentAt, null);
  covered = false;
  assert.equal(await desktop.tick(), 'sent');
  assert.equal(await desktop.tick(), 'unchanged');
  // The viewer returns: silent again; when it goes, the current value is sent at once, not after the heartbeat.
  covered = true; clock += 3000;
  assert.equal(await desktop.tick(), 'yielded');
  covered = false; clock += 3000; requests.length = 0;
  assert.equal(await desktop.tick(), 'sent');
  assert.equal(requests.length, 1);
  // A viewer check that fails counts as no viewer.
  const alone = phoneboxFeed({url: 'http://127.0.0.1:1', read: async () => widgetState(snapshot([]), 'd'), fetchImpl, now: () => clock, yieldTo: async () => { throw Error('refused'); }});
  assert.equal(await alone.tick(), 'sent');
});

test('a delayed Idle from the desktop feed that lands after the viewer’s working status is replaced on the viewer’s next tick', async () => {
  // PhoneBox keeps the last value that arrives.
  let shown = null, clock = 100000, releaseIdle;
  const now = () => clock;
  const info = {ok: true, json: async () => ({version: '0.11.0'})};
  const deliver = options => { shown = JSON.parse(options.body).value; return {ok: true, json: async () => ({})}; };
  // The desktop app is idle and has not noticed the viewer yet; its request is held up on the way.
  const desktop = phoneboxFeed({url: 'http://127.0.0.1:1', read: async () => widgetState(snapshot([]), 'd'), now,
    fetchImpl: async (url, options) => { if (url.endsWith('/api/info')) return info; await new Promise(r => { releaseIdle = r; }); return deliver(options); }});
  const viewer = phoneboxFeed({url: 'http://127.0.0.1:1', read: async () => widgetState(snapshot([row()]), 'v'), now,
    fetchImpl: async (url, options) => url.endsWith('/api/info') ? info : deliver(options), sentElsewhere: async () => desktop.last?.sentAt ?? null});
  const idleSend = desktop.tick();
  while (!releaseIdle) await delay(1);
  clock += 500;
  assert.equal(await viewer.tick(), 'sent');
  assert.equal(shown, 'Claude Code working');
  clock += 500; releaseIdle();
  assert.equal(await idleSend, 'sent');
  assert.equal(shown, 'Idle', 'the late Idle overwrote the working status, as Codex reproduced');
  // Three seconds later the viewer sees a delivery newer than its own and sends again, well before its heartbeat.
  clock += 3000;
  assert.equal(await viewer.tick(), 'sent');
  assert.equal(shown, 'Claude Code working');
  clock += 3000;
  assert.equal(await viewer.tick(), 'unchanged');
  assert.equal(shown, 'Claude Code working');
});

test('the desktop advertise file holds a port and a boot id only, and is withdrawn only by the app that wrote it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-advertise-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'desktop.json');
  assert.equal(advertisedDesktop(file), null);
  assert.equal(advertiseDesktop(file, {port: 51234, boot: 'abc'}), true);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), {port: 51234, boot: 'abc'});
  assert.deepEqual(advertisedDesktop(file), {url: 'http://127.0.0.1:51234', boot: 'abc'});
  withdrawDesktop(file, 'other');
  assert.ok(advertisedDesktop(file), 'another app’s entry is left alone');
  withdrawDesktop(file, 'abc');
  assert.equal(advertisedDesktop(file), null);
  for (const bad of ['{broken', '{"port":80,"boot":"x"}', '{"port":"51234","boot":"x"}', '{"port":51234}', '{"url":"http://example.com","boot":"x"}'])
    { await fs.writeFile(file, bad); assert.equal(advertisedDesktop(file), null, bad); }
});

test('two Relays in one room: merged status, desktop projects labelled, a busy desktop project opens first', () => {
  const full = (id, name, projects, blockers, extra = {}) => ({...snapshot(blockers), now: 5, project: {id, name}, projects, sessions: [], ...extra});
  const a = full('p1', 'Alex', [{id: 'p1', name: 'Alex'}, {id: 'p2', name: 'Other'}], []);
  const d = full('p1', 'Alex', [{id: 'p1', name: 'Alex'}, {id: 'g', name: 'Game'}], [row({project: 'g', name: 'Game', session: 's9', started: 3000})],
    {sessions: [{id: 's9', task_state: 'error'}, {id: 's8', task_state: 'stopped'}], asking: 1});
  // Status: the desktop task counts, its busy session is not "needs you", ids cannot collide.
  const merged = widgetState(mergeSnapshots(a, d), 'v');
  assert.equal(merged.running.length, 1);
  assert.equal(merged.running[0].project, 'Game · Desktop');
  assert.equal(merged.attention, 1);
  assert.equal(merged.asking, 1);
  assert.equal(mergeSnapshots(a, null), a);
  assert.equal(widgetState(mergeSnapshots(null, d), 'v').running.length, 1);
  // Default project: the desktop app's running one while the browser Relay is idle; otherwise the browser Relay's default.
  assert.deepEqual(pickProject(a, d), {desktop: true, id: 'g'});
  assert.deepEqual(pickProject(a, {...d, blockers: []}), {desktop: false, id: 'p1'});
  assert.deepEqual(pickProject(null, {...d, blockers: []}), {desktop: true, id: 'p1'});
  assert.equal(pickProject(null, null), null);
  const newer = full('p1', 'Alex', a.projects, [row({project: 'p2', name: 'Other', started: 9000})]);
  assert.deepEqual(pickProject(newer, d), {desktop: false, id: 'p1'}, 'a busy browser Relay keeps its own default project');
  // The room for the desktop project, with both Relays in the picker.
  const game = {...d, project: {id: 'g', name: 'Game'}};
  const view = combinedView(projectWidgetState(game, 'v'), {desktop: true, a, d: game});
  assert.deepEqual(view.project, {id: DESKTOP_PREFIX + 'g', name: 'Game · Desktop'});
  assert.equal(view.active.agent, 'claude');
  assert.deepEqual(view.projects, [{id: 'p1', name: 'Alex', running: false}, {id: 'p2', name: 'Other', running: false},
    {id: 'desktop:p1', name: 'Alex · Desktop', running: false}, {id: 'desktop:g', name: 'Game · Desktop', running: true}]);
  // The browser Relay's own project keeps its id and name; with no desktop app the list is as before.
  const own = combinedView(projectWidgetState(a, 'v'), {desktop: false, a, d: null});
  assert.deepEqual(own.project, {id: 'p1', name: 'Alex'});
  assert.deepEqual(own.projects, projectWidgetState(a, 'v').projects);
});

test('the PhoneBox check reports version, phone link and sensor source; the sensor check tells LibreHardwareMonitor from other programs', async () => {
  const info = {version: '0.11.0', connected: true, via: 'Wi-Fi', sensors: {lhm: 'unavailable'}, configPath: 'C:\\Private\\config.json'};
  const check = await checkPhonebox('http://127.0.0.1:1', async () => ({ok: true, json: async () => info}));
  assert.deepEqual({...check, at: 0}, {state: 'available', detail: 'PhoneBox 0.11.0 answered on this PC.', at: 0, version: '0.11.0', connected: true, via: 'Wi-Fi', lhm: 'unavailable'});
  assert.equal((await checkPhonebox('http://127.0.0.1:1', async () => { throw Error('refused'); })).state, 'missing');
  assert.deepEqual(await checkSensorSource(8085, async () => ({ok: true, json: async () => ({id: 0, Text: 'Sensor', Children: []})})), {port: 8085, state: 'lhm'});
  // Relay's own listeners answer 403/404 on their ports: not a sensor source.
  assert.deepEqual(await checkSensorSource(4318, async () => ({ok: false, json: async () => ({})})), {port: 4318, state: 'other'});
  assert.deepEqual(await checkSensorSource(8085, async () => ({ok: true, json: async () => { throw Error('html'); }})), {port: 8085, state: 'other'});
  assert.deepEqual(await checkSensorSource(8085, async () => { throw Error('refused'); }), {port: 8085, state: 'none'});
});

test('Settings rows for each state: not checked, PhoneBox absent, answering, and sending', () => {
  const text = data => phoneboxRows(data).map(r => r[0] + ': ' + r[1]).join('\n');
  const at = Date.now();
  assert.match(text({desktop: true, enabled: false, check: null, feed: null}), /Not checked yet[\s\S]*Off\. Turn on/);
  assert.match(text({desktop: true, enabled: true, check: {state: 'missing', detail: 'PhoneBox did not answer on this PC.', at}, feed: {result: 'no-phonebox', at, sentAt: null}}), /did not answer[\s\S]*keeps looking/);
  const answering = {state: 'available', version: '0.11.0', connected: true, via: 'Wi-Fi', lhm: 'unavailable', at, sensor: {port: 8085, state: 'none'}};
  const off = text({desktop: true, enabled: false, check: answering, feed: null});
  assert.match(off, /Answering · version 0\.11\.0[\s\S]*Connected over Wi-Fi[\s\S]*Off\. Turn on/);
  const on = text({desktop: true, enabled: true, check: answering, feed: {result: 'sent', at, sentAt: at, value: 'Claude Code working', sub: '1 running'}});
  assert.match(on, /Status from Relay: Sent · last delivered just now\nLast status: Claude Code working · 1 running/);
  assert.match(on, /Hardware sensors: PhoneBox reports its sensor source unavailable\. LibreHardwareMonitor is not answering on port 8085\./);
  assert.match(text({desktop: true, enabled: true, check: answering, feed: {result: 'yielded', at, sentAt: null, viewer: {result: 'sent', sentAt: at, value: 'Both working', sub: '2 running'}}}),
    /Status from Relay: Sent by the Studio viewer, together with the browser version’s status · last delivered just now\nLast status: Both working · 2 running/);
  assert.match(text({desktop: false, enabled: null, check: answering, feed: {viewer: false, result: 'no-viewer'}}), /Studio viewer is not running/);
});

test('desktop Relay: no PhoneBox traffic until the switch is on; the switch persists and turns off again', {timeout: 60000}, async t => {
  const requests = [];
  const receiver = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({method: req.method, url: req.url, body});
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url === '/api/info' ? JSON.stringify({version: '9.9.9', connected: false, via: null, sensors: {lhm: 'unavailable'}}) : '{}');
  });
  await new Promise(r => receiver.listen(0, '127.0.0.1', r));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-phonebox-desktop-'));
  let child, base, token, log = '';
  const stop = async () => { if (child && child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; } };
  t.after(async () => { await stop(); await new Promise(r => receiver.close(r)); await fs.rm(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); });
  const start = async (extra = {}) => {
    log = ''; base = null;
    child = spawn(process.execPath, ['server.mjs'], {cwd: root, windowsHide: true, stdio: 'pipe', env: {...process.env, RELAY_PORT: '0', RELAY_DESKTOP_HOST: '1',
      RELAY_DATA_DIR: path.join(dir, 'data'), RELAY_INITIAL_PROJECT: dir, RELAY_PHONEBOX_URL: 'http://127.0.0.1:' + receiver.address().port, RELAY_PHONEBOX_PUSH: '', ...extra}});
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 200 && !base; i++) { base = log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1]; if (!base) { if (child.exitCode !== null) throw Error(log); await delay(50); } }
    token = (await (await fetch(base + '/api/state')).json()).token;
  };
  const post = data => fetch(base + '/api/phonebox', {method: 'POST', headers: {Origin: base, 'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify(data)});
  const pushes = () => requests.filter(r => r.method === 'POST' && r.url === '/api/push/relay-studio');
  const until = async (check, label) => { for (let i = 0; i < 200; i++) { if (check()) return; await delay(50); } throw Error('Timed out: ' + label + '\n' + log); };

  await start();
  // Off by default: reading the Settings status contacts nothing, and one full feed interval passes in silence.
  const view = await (await fetch(base + '/api/phonebox')).json();
  assert.deepEqual(view, {desktop: true, sender: 'app', enabled: false, blocked: false, check: null, feed: null});
  await delay(3600);
  assert.deepEqual(requests, []);
  assert.equal((await post({enabled: 'yes'})).status, 400);
  assert.equal((await fetch(base + '/api/phonebox', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Relay-Token': 'bad'}, body: '{"enabled":true}'})).status, 403);
  assert.deepEqual(requests, []);

  // Check now is the user's own request: it asks PhoneBox, and still starts no feed.
  const checked = await (await post({action: 'check'})).json();
  assert.equal(checked.check.state, 'available');
  assert.equal(checked.check.version, '9.9.9');
  assert.equal(checked.check.connected, false);
  assert.ok(['lhm', 'other', 'none'].includes(checked.check.sensor.state));
  assert.deepEqual(requests.map(r => r.method + ' ' + r.url), ['GET /api/info']);

  // On: the status arrives within a few seconds, with fixed fields only.
  const on = await post({enabled: true});
  assert.equal(on.status, 200);
  assert.equal((await on.json()).enabled, true);
  await until(() => pushes().length >= 1, 'first push');
  const payload = JSON.parse(pushes()[0].body);
  assert.equal(payload.value, 'Idle');
  assert.equal(payload.relay.online, true);
  assert.equal(payload.relay.running, 0);
  assert.ok(!pushes()[0].body.includes(path.basename(dir)), 'no project name or folder');
  const sending = await (await fetch(base + '/api/phonebox')).json();
  assert.equal(sending.feed.result === 'sent' || sending.feed.result === 'unchanged', true);
  assert.equal(sending.feed.value, 'Idle');
  assert.equal((await (await fetch(base + '/api/state')).json()).settings.phoneboxFeed, true);

  // The switch survives a restart, and saving the ordinary settings form keeps it.
  await stop(); requests.length = 0;
  await start();
  await until(() => pushes().length >= 1, 'push after restart');
  const saved = await fetch(base + '/api/settings', {method: 'POST', headers: {Origin: base, 'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify({rates: {}})});
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await (await fetch(base + '/api/phonebox')).json()).enabled, true);

  // Off: nothing more is sent.
  assert.equal((await (await post({enabled: false})).json()).enabled, false);
  await delay(300); requests.length = 0;
  await delay(3600);
  assert.deepEqual(requests, []);

  // RELAY_PHONEBOX_PUSH=0 wins over a saved "on".
  await post({enabled: true}); await until(() => pushes().length >= 1, 'push before block');
  await stop(); requests.length = 0;
  await start({RELAY_PHONEBOX_PUSH: '0'});
  const blocked = await (await fetch(base + '/api/phonebox')).json();
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.blocked, true);
  await delay(3600);
  assert.deepEqual(requests, []);
});

test('browser Relay has no switch: its Studio viewer sends the status', {timeout: 30000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-phonebox-browser-'));
  let log = '', base = null;
  // A spare port, so no viewer is started and the real PhoneBox is never contacted.
  const child = spawn(process.execPath, ['server.mjs'], {cwd: root, windowsHide: true, stdio: 'pipe', env: {...process.env, RELAY_PORT: '0', RELAY_DESKTOP_HOST: '', STUDIO_WIDGET_PORT: '',
    RELAY_DATA_DIR: path.join(dir, 'data'), RELAY_PHONEBOX_URL: 'http://127.0.0.1:9'}});
  t.after(async () => { if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; } await fs.rm(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); });
  child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
  for (let i = 0; i < 200 && !base; i++) { base = log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1]; if (!base) { if (child.exitCode !== null) throw Error(log); await delay(50); } }
  const token = (await (await fetch(base + '/api/state')).json()).token;
  assert.deepEqual(await (await fetch(base + '/api/phonebox')).json(), {desktop: false, sender: 'viewer', enabled: null, blocked: false, check: null, feed: null});
  const response = await fetch(base + '/api/phonebox', {method: 'POST', headers: {Origin: base, 'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify({enabled: true})});
  assert.equal(response.status, 400);
  const page = await fetch(base + '/api/phonebox-page');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-disposition'), /relay-studio-page\.json/);
});
