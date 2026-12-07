// The studio viewer's opt-in Wi-Fi listener: off by default, every request needs the key, view-only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEW = 4440, RELAY = 4441, LAN = 4442;

// A stand-in Relay: /api/state only. /api/studio-instance answers 404, so the viewer never restarts itself.
function fakeRelay() {
  const server = http.createServer((req, res) => {
    const url=new URL(req.url,'http://localhost');
    if (url.pathname !== '/api/state') { res.writeHead(404); res.end(); return; }
    const id=url.searchParams.get('project')??'alpha';
    if(!['alpha','beta','idle'].includes(id)){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({now: Date.now(), project:{id,name:id}, projects:['alpha','beta','idle'].map(id=>({id,name:id,folder:'SECRET'})),
      agents: {claude: true, codex: true}, settings: {},
      blockers:[{task:1,project:'alpha',name:'alpha',agent:'codex',mode:'codex',helpers:2,started:1},
        {task:2,project:'beta',name:'beta',agent:'claude',mode:'claude',helpers:3,started:2}],
      asking:17,sessions: id==='beta'?[{id:'private-session',project_id:id,task_state:'asking'}]:[],waiting:id==='beta'?[{}]:[]}));
  });
  return new Promise(resolve => server.listen(RELAY, '127.0.0.1', () => resolve(server)));
}

function request(port, pathname, {method = 'GET', host = '127.0.0.1:' + port} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: pathname, method, headers: {Host: host}}, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body}));
    });
    req.on('error', reject);
    req.end();
  });
}

async function startViewer(dataDir, extra) {
  const env = {...process.env, STUDIO_WIDGET_PORT: String(VIEW), RELAY_PORT: String(RELAY), RELAY_DATA_DIR: dataDir,
    RELAY_PHONEBOX_PUSH: '0', RELAY_WIDGET_BOOT: '', RELAY_STUDIO_LAN_HOST: '127.0.0.1', RELAY_STUDIO_LAN_PORT: String(LAN), ...extra};
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const child = spawn(process.execPath, [path.join(root, 'studio-widget.mjs')], {cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    try { if ((await request(VIEW, '/health')).status === 200) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  // Give the Wi-Fi listener (started right after the loopback one) a moment.
  await new Promise(r => setTimeout(r, 300));
  return {child, output: () => output, stop: () => new Promise(r => { if (child.exitCode !== null) return r(); child.once('exit', r); child.kill(); })};
}

const refused = port => request(port, '/').then(() => false, e => e.code === 'ECONNREFUSED');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-lan-'));

test('Wi-Fi access is off by default, and the data-folder switch only applies to the default viewer port', async () => {
  const relay = await fakeRelay();
  const dir = tempDir();
  try {
    // No setting at all.
    let viewer = await startViewer(dir, {RELAY_STUDIO_LAN: undefined});
    try {
      assert.equal((await request(VIEW, '/health')).status, 200);
      assert.ok(await refused(LAN), 'nothing listens on the Wi-Fi port');
      assert.ok(!fs.existsSync(path.join(dir, 'studio-lan.json')), 'no key is made while off');
    } finally { await viewer.stop(); }
    // studio-lan.json says enabled, but this is a test copy on another port.
    fs.writeFileSync(path.join(dir, 'studio-lan.json'), JSON.stringify({enabled: true}));
    viewer = await startViewer(dir, {RELAY_STUDIO_LAN: undefined});
    try { assert.ok(await refused(LAN)); } finally { await viewer.stop(); }
    // RELAY_STUDIO_LAN=0 always wins.
    viewer = await startViewer(dir, {RELAY_STUDIO_LAN: '0'});
    try { assert.ok(await refused(LAN)); } finally { await viewer.stop(); }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'studio-lan.json'), 'utf8')), {enabled: true});
  } finally {
    relay.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('with Wi-Fi access on, every request needs the key; only the viewer files, state and health are served', async () => {
  const relay = await fakeRelay();
  const dir = tempDir();
  try {
    let viewer = await startViewer(dir, {RELAY_STUDIO_LAN: '1'});
    let key;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'studio-lan.json'), 'utf8'));
      key = saved.key;
      assert.match(key, /^[A-Za-z0-9_-]{32}$/);
      const host = '127.0.0.1:' + LAN;

      // The full viewer loads under /<key>/.
      const page = await request(LAN, '/' + key + '/');
      assert.equal(page.status, 200);
      assert.match(page.headers['content-type'], /text\/html/);
      assert.equal(page.headers['referrer-policy'], 'no-referrer');
      assert.match(page.body, /<meta name="studio-lan" content="1">/);
      assert.match(page.body, /src="studio-widget\.js"/, 'relative script address keeps the key');
      assert.ok(!/(src|href)="\//.test(page.body), 'no absolute asset address would drop the key');
      assert.equal((await request(LAN, '/' + key)).headers.location, '/' + key + '/');
      for (const file of ['studio-widget.js', 'studio.js', 'studio3d.js', 'three.module.js', 'studio.png', 'studio-widget-restart.js']) {
        assert.equal((await request(LAN, '/' + key + '/' + file)).status, 200, file);
      }
      const css = await request(LAN, '/' + key + '/style.css');
      assert.ok(css.body.includes("url('studio.png')") && !css.body.includes("url('/studio.png')"));
      const state = await request(LAN, '/' + key + '/state');
      assert.equal(state.status, 200);
      assert.deepEqual(JSON.parse(state.body).agents, {codex: true, claude: true});
      const health = JSON.parse((await request(LAN, '/' + key + '/health')).body);

      // No key, a wrong key, a same-length wrong key, or the key in the wrong place: a bare 403.
      const wrong = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
      for (const p of ['/', '/state', '/health', '/studio.js', '/x/', '/' + wrong + '/', '/' + wrong + '/state', '/state/' + key, '/?k=' + key]) {
        const r = await request(LAN, p);
        assert.equal(r.status, 403, p);
        assert.equal(r.body, '', p);
      }
      // Wrong Host (for example a DNS-rebinding name), even with the key.
      assert.equal((await request(LAN, '/' + key + '/state', {host: 'evil.example:' + LAN})).status, 403);
      assert.equal((await request(LAN, '/' + key + '/state', {host: 'localhost:' + LAN})).status, 403);
      // Not in the allowed list: Relay's own pages and source, server code, path tricks.
      for (const p of ['app.js', 'index.html', 'studio-widget.mjs', '../server.mjs', '%2e%2e/server.mjs', 'api/state', 'restart']) {
        const r = await request(LAN, '/' + key + '/' + p);
        // ../ is resolved before the key check, so it leaves the key path and gets a 403; the rest are 404.
        assert.ok([403, 404].includes(r.status), p + ' → ' + r.status);
        assert.ok(!r.body.includes('import') && !r.body.includes('createServer'), p);
      }
      // No restart or any other action over Wi-Fi, with or without the key.
      for (const p of ['/' + key + '/restart', '/restart']) {
        assert.equal((await request(LAN, p, {method: 'POST', host})).status, 403, p);
      }
      assert.equal((await request(LAN, '/' + key + '/state', {method: 'PUT'})).status, 403);
      assert.equal(JSON.parse((await request(VIEW, '/health')).body).instance, health.instance, 'the viewer did not restart');

      // The loopback viewer is unchanged: same Host check, view-only flag empty, relative addresses resolve from /.
      const local = await request(VIEW, '/');
      assert.match(local.body, /<meta name="studio-lan" content="">/);
      assert.equal((await request(VIEW, '/state')).status, 200);
      assert.equal((await request(VIEW, '/style.css')).body.includes("url('/studio.png')"), true);
      assert.equal((await request(VIEW, '/state', {host: '192.168.1.5:' + VIEW})).status, 403);
      assert.equal((await request(VIEW, '/' + key + '/state')).status, 404, 'the key path is Wi-Fi only');
    } finally { await viewer.stop(); }

    // The key is kept: the phone's address survives a restart.
    viewer = await startViewer(dir, {RELAY_STUDIO_LAN: '1'});
    try {
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'studio-lan.json'), 'utf8')).key, key);
      assert.equal((await request(LAN, '/' + key + '/health')).status, 200);
    } finally { await viewer.stop(); }
  } finally {
    relay.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('a public bind address is refused', async () => {
  const relay = await fakeRelay();
  const dir = tempDir();
  try {
    const viewer = await startViewer(dir, {RELAY_STUDIO_LAN: '1', RELAY_STUDIO_LAN_HOST: '8.8.8.8'});
    try {
      assert.equal((await request(VIEW, '/health')).status, 200, 'the loopback viewer still runs');
      assert.match(viewer.output(), /no private network address/);
    } finally { await viewer.stop(); }
  } finally {
    relay.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});


test('project routes and concurrent cache entries isolate activity; unknown IDs fail on both listeners', async () => {
  const relay=await fakeRelay(),dir=tempDir();
  const viewer=await startViewer(dir,{RELAY_STUDIO_LAN:'1'});
  try{
    const {key}=JSON.parse(fs.readFileSync(path.join(dir,'studio-lan.json'),'utf8'));
    for(const [port,prefix] of [[VIEW,'/'],[LAN,'/'+key+'/']]){
      const responses=await Promise.all(['alpha','beta','idle','alpha','beta'].map(id=>request(port,prefix+'state?project='+id)));
      const [a,b,idle,a2,b2]=responses.map(r=>{assert.equal(r.status,200);return JSON.parse(r.body);});
      assert.equal(a.project.id,'alpha');assert.deepEqual(a.running.map(r=>[r.id,r.helpers]),[[1,2]]);
      assert.equal(b.project.id,'beta');assert.deepEqual(b.running.map(r=>[r.id,r.helpers]),[[2,3]]);
      assert.deepEqual(a,a2);assert.deepEqual(b,b2);
      assert.equal(a.asking,0);assert.equal(a.attention,0);assert.equal(a.waiting.length,0);
      assert.equal(b.asking,1);assert.equal(b.attention,1);assert.equal(b.waiting.length,1);
      assert.equal(idle.active,null);assert.deepEqual(idle.running,[]);
      assert.ok(!JSON.stringify(a).includes('SECRET'));assert.ok(!JSON.stringify(b).includes('private-session'));
      for(const bad of ['missing','',"alpha%26project%3Dbeta"]){
        const r=await request(port,prefix+'state?project='+bad);
        assert.equal(r.status,404);assert.deepEqual(JSON.parse(r.body),{error:'Project not found'});
      }
      assert.equal(JSON.parse((await request(port,prefix+'state?scope=project')).body).project.id,'alpha','default URL resolves one project');
      assert.equal((await request(port,prefix+'studio-project.js')).status,200);
    }
    assert.equal((await request(LAN,'/'+key+'?project=beta')).headers.location,'/'+key+'/?project=beta');
  }finally{await viewer.stop();relay.close();fs.rmSync(dir,{recursive:true,force:true});}
});
