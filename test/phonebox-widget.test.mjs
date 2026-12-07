// PhoneBox's native Relay widget: the status pushed to PhoneBox's webhook, the sender, and the importable page.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {people, drawPerson} from '../public/studio-sprites.js';
import {people as studioPeople, drawPerson as studioDrawPerson} from '../public/studio.js';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {widgetRows, featured, stagesFor} from '../public/studio-running.js';
import {phoneboxStatus, offlineStatus, changeKey, PUSH_KEY, TTL_SECONDS} from '../integrations/phonebox/feed.mjs';
import {phoneboxFeed, loopbackUrl} from '../integrations/phonebox/push.mjs';
import {buildPage, pageText, pageFile} from '../integrations/phonebox/build-page.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRETS = ['Secret Project', 'Secret request text', 'D:\\Private', 'cat secrets.txt', 'Write the private thing', 's-uuid', 'p-id', 'gpt-secret-model', 'Running npm test'];

// Relay's running list (server.mjs runningList) with everything it can hold, then the widget's own state() shape.
function widgetState(rows, extra = {}) {
  const running = widgetRows(rows, ['codex', 'claude']);
  const a = featured(running);
  return {instance: 'x', now: 1, agents: {claude: true, codex: true}, limits: {}, models: {claude: '', codex: 'gpt-secret-model'},
    running, active: a ? {...a, phase: a.stage} : null, attention: 0, asking: 0,
    stages: a ? stagesFor(a).map(({agent, stage, status}) => ({agent, stage, status})) : [], waiting: [], ...extra};
}
const relayRow = (extra) => ({task: 7, root: 5, project: 'p-id', name: 'Secret Project', session: 's-uuid', title: 'Secret request text',
  folder: 'D:\\Private\\Game', agent: 'claude', phase: 'Running npm test in D:\\Private', stopping: false, pausing: false, mode: 'team', step: 6,
  started: 1000, stepStarted: 2000, helpers: 2, pending: 1, activity: [{text: 'cat secrets.txt'}], assignment: 'Write the private thing', ...extra});

test('the pushed status holds only fixed fields: no project names, requests, paths, commands or model names', () => {
  const out = phoneboxStatus(widgetState([relayRow()]), 3000);
  const text = JSON.stringify(out);
  for (const s of SECRETS) assert.ok(!text.includes(s), 'leaked: ' + s);
  assert.deepEqual(Object.keys(out).sort(), ['items', 'level', 'relay', 'sub', 'title', 'ttl', 'value']);
  assert.deepEqual(Object.keys(out.relay).sort(), ['agents', 'asking', 'attention', 'online', 'running', 'sent', 'stages', 'v', 'waiting', 'workflow']);
  assert.deepEqual(Object.keys(out.relay.agents).sort(), ['claude', 'codex']);
  assert.deepEqual(Object.keys(out.relay.agents.claude).sort(), ['helpers', 'limited', 'online', 'resetAt', 'since', 'stage', 'stopping', 'tasks', 'working']);
  assert.equal(out.ttl, TTL_SECONDS);
  // Claude builds with two helpers; Codex is free.
  assert.deepEqual(out.relay.agents.claude, {online: true, working: true, stage: 'Build', since: 2000, tasks: 1, helpers: 2, stopping: false, limited: false, resetAt: null});
  assert.equal(out.relay.agents.codex.working, false);
  assert.equal(out.relay.workflow, 'Autonomous team');
  assert.equal(out.relay.stages.find(s => s.status === 'running').stage, 'Build');
  assert.equal(out.value, 'Claude Code working');
  assert.equal(out.sub, '1 running');
  assert.deepEqual(out.items.map(i => i.label), ['Claude Code', 'Codex']);
});

test('a stage name that is not one of Relay’s own becomes "Working"', () => {
  const state = widgetState([relayRow()]);
  state.running[0].stage = 'cat secrets.txt';
  state.stages = [{agent: 'claude', stage: 'D:\\Private', status: 'running'}, {agent: 'evil', stage: 'Build', status: 'running'}, {agent: 'codex', stage: 'Verify', status: 'odd'}];
  const out = phoneboxStatus(state, 3000);
  assert.equal(out.relay.agents.claude.stage, 'Working');
  assert.deepEqual(out.relay.stages, [{agent: 'claude', stage: 'Working', status: 'running'}]);
  assert.ok(!JSON.stringify(out).includes('secrets'));
});

test('Build together: both agents work during a two-lane stage; helpers stay with the task’s agent', () => {
  const out = phoneboxStatus(widgetState([relayRow({mode: 'pair', step: 2, helpers: 1})]), 3000);
  assert.equal(out.relay.agents.claude.working, true);
  assert.equal(out.relay.agents.codex.working, true);
  assert.equal(out.relay.agents.codex.stage, 'Build');
  assert.equal(out.relay.agents.claude.helpers, 1);
  assert.equal(out.relay.agents.codex.helpers, 0);
  assert.equal(out.value, 'Both working');
  // Decide is Codex's alone.
  const decide = phoneboxStatus(widgetState([relayRow({mode: 'pair', step: 1, agent: 'codex'})]), 3000);
  assert.equal(decide.relay.agents.claude.working, false);
  assert.equal(decide.relay.agents.codex.stage, 'Decide');
});

test('two tasks for one agent count ×2 and show the latest; offline and limited agents are not shown working', () => {
  const rows = [relayRow({task: 1, started: 100, mode: 'claude', step: 0}), relayRow({task: 2, started: 500, mode: 'team', step: 6})];
  const two = phoneboxStatus(widgetState(rows), 3000);
  assert.equal(two.relay.agents.claude.tasks, 2);
  assert.equal(two.relay.agents.claude.stage, 'Build');
  const off = phoneboxStatus(widgetState(rows, {agents: {claude: false, codex: true}}), 3000);
  assert.equal(off.relay.agents.claude.working, false);
  assert.equal(off.items[0].value, 'Offline');
  const limited = phoneboxStatus(widgetState([], {limits: {codex: {resetAt: 9000, model: null, reason: 'x'}}}), 3000);
  assert.equal(limited.relay.agents.codex.limited, true);
  assert.equal(limited.relay.agents.codex.resetAt, 9000);
  const over = phoneboxStatus(widgetState([], {limits: {codex: {resetAt: 2000, model: null}}}), 3000);
  assert.equal(over.relay.agents.codex.limited, false, 'a limit that has reset is over');
});

test('counts: waiting, needs-you, and the offline status', () => {
  const out = phoneboxStatus(widgetState([], {waiting: [{}, {}], attention: 1, asking: 1}), 3000);
  assert.equal(out.relay.waiting, 2);
  assert.equal(out.sub, '2 waiting · 2 need you');
  assert.equal(out.level, 'warn');
  assert.equal(out.value, 'Idle');
  const off = offlineStatus(5);
  assert.deepEqual(off.relay, {v: 1, online: false, sent: 5});
  assert.equal(off.value, 'Relay offline');
  assert.equal(phoneboxStatus(null, 5).relay.online, false);
  // Only the send time changes between heartbeats.
  assert.equal(changeKey(phoneboxStatus(widgetState([]), 1)), changeKey(phoneboxStatus(widgetState([]), 2)));
});

test('only http addresses on this PC are accepted', () => {
  assert.equal(loopbackUrl('http://127.0.0.1:8765'), 'http://127.0.0.1:8765');
  assert.equal(loopbackUrl('http://localhost:8765/'), 'http://localhost:8765');
  for (const bad of ['https://127.0.0.1:8766', 'http://192.168.1.5:8765', 'http://example.com', 'http://127.0.0.1:8765/api', 'http://u:p@127.0.0.1:8765', 'nonsense'])
    assert.equal(loopbackUrl(bad), null, bad);
  assert.throws(() => phoneboxFeed({url: 'http://10.0.0.2:8765', read: () => null}));
  assert.throws(() => phoneboxFeed({key: 'bad key', read: () => null}));
});

// A stand-in PhoneBox agent: /api/info and the webhook, recording what arrives.
async function fakePhoneBox({fail = () => false} = {}) {
  const posts = [];
  let up = true;
  const server = http.createServer(async (req, res) => {
    if (!up) { req.socket.destroy(); return; }
    let body = ''; for await (const c of req) body += c;
    if (req.method === 'GET' && req.url === '/api/info') { res.setHeader('Content-Type', 'application/json'); res.end('{"version":"0.10.10","connected":true}'); return; }
    if (req.method === 'POST' && req.url.startsWith('/api/push/')) {
      if (fail()) { res.writeHead(500); res.end(); return; }
      posts.push({url: req.url, type: req.headers['content-type'], body: JSON.parse(body)});
      res.end('{"ok":true}'); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(4460, '127.0.0.1', r));
  return {posts, url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
    set up(v) { up = v; }};
}

test('the sender posts on change and as a heartbeat, says when Relay is offline, and finds PhoneBox again', async () => {
  const pb = await fakePhoneBox();
  let clock = 10_000, state = widgetState([relayRow()]), broken = false;
  const feed = phoneboxFeed({url: pb.url, read: async () => { if (broken) throw Error('Relay unavailable'); return state; }, now: () => clock, heartbeatMs: 30_000, probeMs: 15_000});
  try {
    assert.equal(await feed.tick(), 'sent');
    assert.equal(pb.posts.length, 1);
    assert.equal(pb.posts[0].url, '/api/push/' + PUSH_KEY);
    assert.match(pb.posts[0].type, /application\/json/);
    assert.equal(pb.posts[0].body.relay.agents.claude.stage, 'Build');
    clock += 5000;
    assert.equal(await feed.tick(), 'unchanged');
    clock += 30_000;
    assert.equal(await feed.tick(), 'sent', 'heartbeat');
    state = widgetState([]);
    assert.equal(await feed.tick(), 'sent', 'a change goes out at once');
    assert.equal(pb.posts.at(-1).body.relay.running, 0);
    broken = true;
    assert.equal(await feed.tick(), 'sent-offline');
    assert.equal(pb.posts.at(-1).body.relay.online, false);
    // PhoneBox goes away: one failure, then it is looked for every 15 s only.
    pb.up = false; broken = false; state = widgetState([relayRow()]);
    assert.equal(await feed.tick(), 'failed');
    assert.equal(await feed.tick(), 'no-phonebox');
    pb.up = true; clock += 15_000;
    const before = pb.posts.length;
    assert.equal(await feed.tick(), 'sent', 'sent again once PhoneBox is back');
    assert.equal(pb.posts.length, before + 1);
  } finally { await pb.close(); }
});

test('no PhoneBox on this PC: nothing is posted', async () => {
  const pb = await fakePhoneBox();
  const url = pb.url; await pb.close();
  const feed = phoneboxFeed({url, read: async () => widgetState([])});
  assert.equal(await feed.tick(), 'no-phonebox');
  assert.equal(feed.available, false);
});

test('the page file is up to date and holds the Studio and a built-in Pushed value list', () => {
  assert.equal(fs.readFileSync(pageFile, 'utf8').replace(/\r\n/g, '\n'), pageText(), 'run: node integrations/phonebox/build-page.mjs');
  const page = buildPage();
  assert.equal(page.phonebox, 'pages');
  assert.equal(page.version, 1);
  const [html, push] = page.pages[0].widgets;
  assert.equal(html.type, 'html');
  assert.equal(push.type, 'push');
  assert.equal(push.options.key, PUSH_KEY);
  for (const w of page.pages[0].widgets) assert.ok(w.x >= 0 && w.y >= 0 && w.x + w.w <= 12 && w.y + w.h <= 6, 'fits the 12 × 6 grid');
});

test('Studio exports the shared renderer unchanged for every existing pose and animation frame', () => {
  assert.equal(studioPeople, people);
  assert.equal(studioDrawPerson, drawPerson);
  const calls = [], g = {fillRect(...args) { calls.push([this.fillStyle, ...args]); }};
  const canvas = {getContext: () => g};
  for (const id of ['claude', 'codex'])
    for (const pose of ['stand', 'sit', 'sleep', 'wave', 'read', 'water', 'coffee'])
      for (const t of [0, 155, 610, 4400])
        for (const walking of [false, true])
          for (const working of [false, true]) {
            drawPerson(canvas, id, t, walking, working, pose);
            calls.push([canvas.width, canvas.height, g.imageSmoothingEnabled]);
          }
  // Recorded from the original studio.js before extraction: 112 combinations per agent.
  assert.equal(createHash('sha256').update(JSON.stringify(calls)).digest('hex'),
    '0b72c03bb85e27a0d74163717e9b9fc57e6f754e2e757075b165a9478a996d85');
});

test('the native widget embeds the same complete sprite renderer without module loading', () => {
  const source = fs.readFileSync(path.join(root, 'public/studio-sprites.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^export /gm, '');
  const html = buildPage().pages[0].widgets[0].options.html;
  assert.ok(html.includes(source));
  assert.ok(!html.includes('/* STUDIO_SPRITES */'));
  assert.doesNotMatch(html, /<script[^>]+(?:src=|type="module")/);
});

test('the Studio page is display only: no requests, no shortcuts, no page switching, no HTML from data', () => {
  const html = buildPage().pages[0].widgets[0].options.html;
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
  for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'phonebox.run', 'phonebox.goto', '.innerHTML', 'eval(', 'import(', 'http://', 'https://'])
    assert.ok(!html.includes(banned), 'contains ' + banned);
  assert.match(html, /phonebox\.on\('push'/);
  assert.ok(html.includes("KEY='" + PUSH_KEY + "'"));
});

test('studio-widget.mjs pushes to the PhoneBox it is pointed at, built from Relay’s state', {timeout: 30_000}, async () => {
  const pb = await fakePhoneBox();
  const relay = http.createServer((req, res) => {
    if (req.url.startsWith('/api/state')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({now: Date.now(), agents: {claude: true, codex: true}, settings: {codexModel: 'gpt-secret-model'},
        blockers: [relayRow({mode: 'pair', step: 2})], sessions: [], waiting: [], asking: 0}));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => relay.listen(4462, '127.0.0.1', r));
  const child = spawn(process.execPath, ['studio-widget.mjs'], {cwd: root, windowsHide: true, stdio: 'ignore',
    env: {...process.env, STUDIO_WIDGET_PORT: '4461', RELAY_PORT: '4462', RELAY_PHONEBOX_URL: pb.url, RELAY_WIDGET_BOOT: '', RELAY_PHONEBOX_PUSH: '1'}});
  try {
    for (let i = 0; i < 100 && !pb.posts.length; i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(pb.posts.length, 'a status reached PhoneBox');
    const body = pb.posts[0].body;
    assert.equal(body.relay.online, true);
    assert.equal(body.value, 'Both working');
    const text = JSON.stringify(body);
    for (const s of SECRETS) assert.ok(!text.includes(s), 'leaked: ' + s);
    // The native feed must leave the existing embedded viewer available and isolated.
    const viewer = 'http://127.0.0.1:4461';
    assert.equal((await fetch(viewer + '/')).status, 200);
    assert.equal((await fetch(viewer + '/studio-widget.js')).status, 200);
    const viewed = await (await fetch(viewer + '/state')).json();
    assert.ok(viewed.running.length, 'the embedded viewer still receives running work');
    assert.equal((await fetch(viewer + '/api/state')).status, 404, 'no Relay API proxy');
    assert.equal((await fetch(viewer + '/integrations/phonebox/push.mjs')).status, 404, 'asset allowlist remains in force');
  } finally {
    if (child.exitCode === null) {
      const ended = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await ended;
    }
    await new Promise(r => { relay.closeAllConnections(); relay.close(r); });
    await pb.close();
  }
});
