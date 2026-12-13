// Application updates for the installed desktop app: version rules, feed states, the install sequence
// (wait for agents, hold, save drafts, back up, record, hand over) and what the next start makes of it.
// A stand-in host answers the update requests; nothing here contacts the network or runs an installer.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {createAppUpdate, settleUpdate, compareVersions, parseVersion, installerName, PENDING_FILE, LAST_FILE, INSTALL_ERROR_FILE} from '../src/platform/app-update.mjs';
import {guardVersion, setVersion, latestManifest, assetName, bundleName} from '../desktop/version.mjs';
import {updateStatus} from '../public/app-update.js';

const root = path.resolve(import.meta.dirname, '..');
function dataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-update-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const db = new DatabaseSync(path.join(dir, 'relay.sqlite'));
  db.exec("CREATE TABLE notes(text); INSERT INTO notes VALUES('kept')");
  db.close();
  return dir;
}
// A host that finds 0.3.0 unless told otherwise, and records what it was asked.
function fakeHost(overrides = {}) {
  const calls = [];
  const answers = {
    check: async () => ({available: true, current: '0.2.0', version: '0.3.0', notes: 'Faster.', date: 1800000000, downloaded: false}),
    download: async progress => { progress({downloaded: 50, total: 100}); return {version: '0.3.0', bytes: 100}; },
    install: async () => ({accepted: true}),
    ...overrides,
  };
  const host = async (action, onProgress = () => {}) => { calls.push(action); return answers[action](onProgress); };
  return {host, calls, answers};
}
function setup(t, options = {}) {
  const dir = options.dir || dataDir(t), fake = fakeHost(options.host);
  const work = {running: 0, queued: 0}, holds = [];
  let manualHold = options.held === true, updateHold = false, clock = 1_800_000_000_000;
  const update = createAppUpdate({host: fake.host, version: '0.2.0', dataDir: dir, busy: () => ({...work}),
    hold: {set: value => { updateHold = value; holds.push(value); }}, now: () => clock, tickMs: 5,
    flushWaitMs: options.flushWaitMs ?? 60000, ...(options.backupTo ? {backupTo: options.backupTo} : {})});
  t.after(() => update.stop());
  return {dir, update, work, holds, ...fake, isHeld: () => manualHold || updateHold,
    manualHold: value => { manualHold = value; }, advance: ms => { clock += ms; }};
}
const until = async (check, label) => {
  for (let i = 0; i < 400; i++) { if (check()) return; await delay(5); }
  assert.fail('Timed out waiting for ' + label);
};
const backups = dir => fs.readdirSync(dir).filter(name => name.startsWith('relay.sqlite.before-update-'));

test('versions compare numerically and a release must be above everything published', () => {
  assert.ok(compareVersions('0.2.0', '0.1.2') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.ok(compareVersions('1.0.0-rc.1', '1.0.0') < 0);
  assert.equal(parseVersion('1.2'), null);
  assert.equal(guardVersion('0.2.0', ['v0.1.2', '0.1.0', 'not-a-version']), '0.2.0');
  // The source said 0.1.0 while v0.1.2 was already public: that release would never be offered.
  assert.throws(() => guardVersion('0.1.0', ['v0.1.2']), /not above the published 0\.1\.2/);
  assert.throws(() => guardVersion('0.1.2', ['v0.1.2']), /not above/);
  for (const bad of ['v0.2.0', '0.2', '0.2.0-beta', 'latest']) assert.throws(() => guardVersion(bad, []), /version like/);
});

test('one version source: the release script rewrites the Tauri config, Cargo.toml and Cargo.lock together', () => {
  const read = file => fs.readFileSync(path.join(root, 'desktop/app', file), 'utf8');
  const now = {conf: read('tauri.conf.json'), cargoToml: read('Cargo.toml'), cargoLock: read('Cargo.lock')};
  const current = JSON.parse(now.conf).version;
  assert.match(now.cargoToml, new RegExp('name = "relay-desktop"\\r?\\nversion = "' + current.replaceAll('.', '\\.') + '"'), 'Cargo.toml matches the config');
  assert.match(now.cargoLock, new RegExp('name = "relay-desktop"\\r?\\nversion = "' + current.replaceAll('.', '\\.') + '"'), 'Cargo.lock matches the config');
  const next = setVersion(now, '9.8.7');
  assert.equal(JSON.parse(next.conf).version, '9.8.7');
  assert.match(next.cargoToml, /name = "relay-desktop"\r?\nversion = "9\.8\.7"/);
  assert.match(next.cargoLock, /name = "relay-desktop"\r?\nversion = "9\.8\.7"/);
  // Only the app's own entry changes: the host crate and every dependency keep their versions.
  const changed = (a, b) => a.split('\n').filter((line, i) => line !== b.split('\n')[i]).length;
  assert.equal(changed(now.cargoLock, next.cargoLock), 1);
  assert.equal(changed(now.cargoToml, next.cargoToml), 1);
  assert.throws(() => setVersion({...now, cargoToml: '[package]\nname = "other"'}, '1.0.0'), /Cargo\.toml/);
});

test('the app is configured for signed updates from the public release feed and grants pages nothing', () => {
  const conf = JSON.parse(fs.readFileSync(path.join(root, 'desktop/app/tauri.conf.json'), 'utf8'));
  assert.equal(conf.bundle.createUpdaterArtifacts, true);
  assert.deepEqual(conf.plugins.updater.endpoints, ['https://github.com/dimsmark/Relay/releases/latest/download/latest.json']);
  assert.match(Buffer.from(conf.plugins.updater.pubkey, 'base64').toString(), /minisign public key/);
  assert.deepEqual(conf.app.security.capabilities, []);
  const feed = latestManifest({version: '0.2.1', notes: 'Fixes.', date: 0, signature: ' sig \n'});
  assert.deepEqual(feed, {version: '0.2.1', notes: 'Fixes.', pub_date: '1970-01-01T00:00:00.000Z',
    platforms: {'windows-x86_64': {signature: 'sig', url: 'https://github.com/dimsmark/Relay/releases/download/v0.2.1/Relay-Desktop_0.2.1_x64-setup.exe'}}});
  assert.equal(assetName('0.2.1'), installerName('0.2.1'));
  assert.equal(bundleName('0.2.1'), 'Relay Desktop_0.2.1_x64-setup.exe');
  assert.throws(() => latestManifest({version: '0.2.1', signature: ''}), /signature/);
});

test('feed states: up to date, unreachable, available, downloaded, and a rejected download', async t => {
  const none = setup(t, {host: {check: async () => ({available: false, current: '0.2.0'})}});
  assert.equal((await none.update.check()).phase, 'idle');
  assert.equal(none.update.view().found, null);
  assert.match(updateStatus(none.update.view()).text, /up to date/);

  const offline = setup(t, {host: {check: async () => { throw Error('error sending request for url'); }}});
  const failed = await offline.update.check();
  assert.equal(failed.phase, 'idle');
  assert.deepEqual([failed.error.during, failed.error.message], ['check', 'error sending request for url']);
  assert.equal(failed.checkedAt, null, 'a failed check is not recorded as a check');

  const found = setup(t);
  const view = await found.update.check();
  assert.equal(view.phase, 'available');
  assert.deepEqual(view.found, {version: '0.3.0', notes: 'Faster.', date: 1800000000000});
  assert.deepEqual(updateStatus(view).actions, ['download', 'check']);
  assert.throws(() => found.update.install('now'), /Download the update first/);
  assert.equal((await found.update.download()).phase, 'ready');
  assert.deepEqual(found.calls, ['check', 'download']);
  assert.deepEqual(updateStatus(found.update.view()).actions, ['now', 'check']);

  // An interrupted download or a signature that does not match Relay's key: still only "available".
  for (const message of ['connection closed before message completed', 'The signature verification failed']) {
    const bad = setup(t, {host: {download: async () => { throw Error(message); }}});
    await bad.update.check();
    const after = await bad.update.download();
    assert.equal(after.phase, 'available');
    assert.equal(after.error.message, message);
    assert.throws(() => bad.update.install('now'), /Download the update first/);
    assert.ok(!bad.calls.includes('install'));
  }
});

test('automatic rounds download what they find and stay quiet when turned off', async t => {
  const on = setup(t);
  await on.update.round();
  assert.equal(on.update.view().phase, 'ready');
  const dir = dataDir(t), fake = fakeHost();
  const off = createAppUpdate({host: fake.host, version: '0.2.0', dataDir: dir, busy: () => ({running: 0, queued: 0}), hold: {get: () => false, set() {}}, auto: () => false});
  await off.round();
  assert.deepEqual(fake.calls, [], 'no request to the feed');
});

test('"Update when agents finish" waits for running and queued work without pausing it, then installs in order', async t => {
  const s = setup(t);
  await s.update.round();
  s.work.running = 1; s.work.queued = 1;
  assert.deepEqual(updateStatus(s.update.view()).actions, ['idle', 'now', 'check']);
  assert.equal(s.update.install('idle').phase, 'waiting');
  await delay(40);
  assert.equal(s.update.view().phase, 'waiting');
  assert.deepEqual(s.holds, [], 'queued tasks must still be able to start');
  assert.match(updateStatus(s.update.view()).text, /waiting for 1 running task and 1 queued task/);
  s.work.running = 0;
  await delay(30);
  assert.equal(s.update.view().phase, 'waiting', 'a queued task still counts');
  s.work.queued = 0;
  await until(() => s.update.view().phase === 'flush', 'the draft step');
  assert.deepEqual(s.holds, [true], 'new starts are paused once nothing is left');
  assert.deepEqual(backups(s.dir), [], 'no backup before drafts are saved');
  assert.equal(s.update.summary().phase, 'flush');
  await s.update.flushed(true);
  assert.deepEqual(s.calls, ['check', 'download', 'install']);
  assert.equal(s.update.view().phase, 'installing');
  assert.equal(s.isHeld(), true, 'stays paused until the host closes Relay');
  const [backup] = backups(s.dir);
  const copy = new DatabaseSync(path.join(s.dir, backup), {readOnly: true});
  assert.equal(copy.prepare('SELECT text FROM notes').get().text, 'kept');
  copy.close();
  const pending = JSON.parse(fs.readFileSync(path.join(s.dir, PENDING_FILE), 'utf8'));
  assert.deepEqual({...pending, at: 0}, {from: '0.2.0', to: '0.3.0', at: 0, backup, installer: null, draftsSaved: true});
});

test('"Restart and update" pauses new starts at once and does not wait for running agents', async t => {
  const s = setup(t);
  await s.update.round();
  s.work.running = 2;
  assert.match(updateStatus(s.update.view()).confirmNow, /2 running tasks will be stopped/);
  s.update.install('now');
  assert.deepEqual(s.holds, [true]);
  assert.equal(s.update.view().phase, 'flush');
  assert.throws(() => s.update.install('now'), /already being installed/);
  await s.update.flushed(true);
  assert.equal(s.calls.at(-1), 'install');
});

test('drafts that cannot be saved stop the update and give back the previous pause setting', async t => {
  for (const held of [false, true]) {
    const s = setup(t, {held});
    await s.update.round();
    s.update.install('now');
    const view = await s.update.flushed(false, 'Draft backup is waiting.');
    assert.equal(view.phase, 'ready');
    assert.match(view.error.message, /not updated because drafts could not be saved: Draft backup is waiting\./);
    assert.equal(s.isHeld(), held, 'your own pause is kept; the update\'s pause is lifted');
    assert.deepEqual(backups(s.dir), []);
    assert.ok(!fs.existsSync(path.join(s.dir, PENDING_FILE)));
    assert.ok(!s.calls.includes('install'));
  }
});

test('with no page to answer, the update cancels without installing or backing up', async t => {
  const s = setup(t, {flushWaitMs: 90000});
  await s.update.round();
  s.update.install('now');
  await delay(30);
  assert.equal(s.update.view().phase, 'flush');
  s.advance(90001);
  await until(() => s.update.view().phase === 'ready', 'draft timeout cancellation');
  assert.match(s.update.view().error.message, /draft saving was not confirmed/);
  assert.equal(s.isHeld(), false);
  assert.ok(!s.calls.includes('install'));
  assert.deepEqual(backups(s.dir), []);
  assert.ok(!fs.existsSync(path.join(s.dir, PENDING_FILE)));
});

test('a failed backup or a host that cannot install leaves Relay running, unpaused and without a pending record', async t => {
  const refused = setup(t, {host: {install: async () => { throw Error('The update has not been downloaded in this run of Relay.'); }}});
  await refused.update.round();
  refused.update.install('now');
  const view = await refused.update.flushed(true);
  assert.equal(view.phase, 'ready');
  assert.match(view.error.message, /Relay was not updated: The update has not been downloaded/);
  assert.equal(refused.isHeld(), false);
  assert.ok(!fs.existsSync(path.join(refused.dir, PENDING_FILE)));
  assert.equal(backups(refused.dir).length, 1, 'the backup that was made is kept');

  const broken = setup(t);
  fs.rmSync(path.join(broken.dir, 'relay.sqlite'));
  fs.writeFileSync(path.join(broken.dir, 'relay.sqlite'), 'not a database');
  await broken.update.round();
  broken.update.install('now');
  const after = await broken.update.flushed(true);
  assert.equal(after.phase, 'ready');
  assert.match(after.error.message, /Relay was not updated/);
  assert.ok(!broken.calls.includes('install'), 'never installs without a good backup');
  assert.equal(broken.isHeld(), false);
});

test('cancelling a pending installation resumes normal work', async t => {
  const s = setup(t);
  await s.update.round();
  s.work.running = 1;
  s.update.install('idle');
  assert.equal(s.update.cancel().phase, 'ready');
  s.work.running = 0;
  await delay(30);
  assert.equal(s.update.view().phase, 'ready');
  assert.deepEqual(s.holds, []);
  s.update.install('now');
  assert.equal(s.update.cancel().phase, 'ready');
  assert.deepEqual(s.holds, [true, false]);
  assert.equal(s.update.view().error, null);
});

test('ordinary Resume cannot release the update pause; cancellation keeps the latest user pause', async t => {
  for (const held of [false, true]) {
    const s = setup(t, {held});
    await s.update.round();
    s.update.install('idle');
    s.manualHold(false);
    assert.equal(s.isHeld(), true, 'Resume only releases the manual pause');
    s.manualHold(!held);
    s.update.cancel();
    assert.equal(s.isHeld(), !held, 'cancellation preserves changes to the manual pause');
    assert.ok(!s.calls.includes('install'));
  }
});

test('new work during draft saving cancels idle installation before any backup', async t => {
  const s = setup(t);
  await s.update.round();
  s.update.install('idle');
  s.work.queued = 1;
  const result = await s.update.flushed(true);
  assert.equal(result.phase, 'ready');
  assert.match(result.error.message, /New work arrived/);
  assert.equal(s.isHeld(), false);
  assert.deepEqual(backups(s.dir), []);
  assert.ok(!s.calls.includes('install'));
  assert.ok(!fs.existsSync(path.join(s.dir, PENDING_FILE)));
});

test('new work and Resume during asynchronous backup never reach idle installation', async t => {
  let finishBackup, backupStarted = false;
  const s = setup(t, {backupTo: async () => {
    backupStarted = true;
    await new Promise(resolve => { finishBackup = resolve; });
  }});
  await s.update.round();
  s.update.install('idle');
  const finishing = s.update.flushed(true);
  await until(() => backupStarted, 'backup starts');
  s.manualHold(false);
  assert.equal(s.isHeld(), true, 'Resume cannot release the pause during backup');
  s.work.queued = 1;
  finishBackup();
  const result = await finishing;
  assert.equal(result.phase, 'ready');
  assert.match(result.error.message, /New work arrived/);
  assert.equal(s.isHeld(), false);
  assert.ok(!s.calls.includes('install'));
  assert.ok(!fs.existsSync(path.join(s.dir, PENDING_FILE)));
});

test('the kept installer of the running version is recorded with its hash as the way back', async t => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.dir, 'updates'));
  fs.writeFileSync(path.join(s.dir, 'updates', installerName('0.2.0')), 'installer bytes');
  await s.update.round();
  s.update.install('now');
  await s.update.flushed(true);
  const {createHash} = await import('node:crypto');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir, PENDING_FILE), 'utf8')).installer,
    {file: 'Relay-Desktop_0.2.0_x64-setup.exe', sha256: createHash('sha256').update('installer bytes').digest('hex')});
});

test('the next start records the outcome, clears the pending record and keeps only its own installer', t => {
  const dir = dataDir(t), updates = path.join(dir, 'updates');
  fs.mkdirSync(updates);
  for (const name of [installerName('0.2.0'), installerName('0.3.0'), installerName('0.3.0') + '.tmp', 'notes.txt']) fs.writeFileSync(path.join(updates, name), 'x');
  const pending = {from: '0.2.0', to: '0.3.0', at: 1000, backup: 'relay.sqlite.before-update-1', installer: null};
  fs.writeFileSync(path.join(dir, PENDING_FILE), JSON.stringify(pending));
  const last = settleUpdate(dir, '0.3.0', 2000);
  assert.deepEqual(last, {from: '0.2.0', to: '0.3.0', startedAt: 1000, finishedAt: 2000, result: 'updated', backup: 'relay.sqlite.before-update-1', restored: false});
  assert.ok(!fs.existsSync(path.join(dir, PENDING_FILE)));
  assert.deepEqual(fs.readdirSync(updates).sort(), [installerName('0.3.0'), 'notes.txt'].sort());
  assert.match(updateStatus({phase: 'idle', last, busy: {running: 0, queued: 0}}).lastText, /Updated from 0\.2\.0 to 0\.3\.0/);

  // The installer never started (or the old version was put back): still the old version on the next start.
  fs.writeFileSync(path.join(dir, PENDING_FILE), JSON.stringify({...pending, restored: true}));
  fs.writeFileSync(path.join(dir, INSTALL_ERROR_FILE), 'The installer could not be started.');
  const failed = settleUpdate(dir, '0.2.0', 3000);
  assert.equal(failed.result, 'not-applied');
  assert.equal(failed.error, 'The installer could not be started.');
  assert.ok(!fs.existsSync(path.join(dir, INSTALL_ERROR_FILE)));
  assert.match(updateStatus({phase: 'idle', last: failed, busy: {running: 0, queued: 0}}).lastText, /was not installed: The installer could not be started\. The database from before it was restored\./);
  // Nothing pending: the last outcome stays as it was.
  assert.deepEqual(settleUpdate(dir, '0.2.0', 4000), JSON.parse(fs.readFileSync(path.join(dir, LAST_FILE), 'utf8')));
});

// The real bootstrap and server, with this test standing in for the native host on the private pipe.
function startDesktop(t, {version}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-update-app-')), project = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-update-project-'));
  const appRoot = process.env.RELAY_CHECK_APP || root;
  const env = {...process.env, RELAY_APP_ROOT: appRoot, RELAY_DATA_DIR: data, RELAY_INITIAL_PROJECT: project, RELAY_PORT: '0', RELAY_QUOTAS: '0', RELAY_PHONEBOX_PUSH: '0', RELAY_UPDATE_AUTO: '0'};
  for (const key of Object.keys(env)) if (/^RELAY_(DESKTOP_HOST|SUPERVISED|RESTARTING|APP_VERSION|PHONEBOX_URL|STUDIO)/.test(key) || key === 'STUDIO_WIDGET_PORT') delete env[key];
  if (version) env.RELAY_APP_VERSION = version;
  const child = spawn(process.env.RELAY_CHECK_NODE || process.execPath, [path.join(appRoot, 'desktop/bootstrap.mjs')], {cwd: appRoot, env, windowsHide: true, stdio: 'pipe'});
  const requests = [], errors = [];
  let ready, readyResolve;
  const readyPromise = new Promise(resolve => { readyResolve = resolve; });
  child.stderr.on('data', chunk => errors.push(String(chunk)));
  createInterface({input: child.stdout}).on('line', line => {
    if (line.startsWith('RELAY_DESKTOP_READY ')) { ready = JSON.parse(line.slice(20)); readyResolve(ready); }
    else if (line.startsWith('RELAY_DESKTOP_UPDATE ')) {
      const request = JSON.parse(line.slice(21));
      requests.push(request.action);
      const reply = value => child.stdin.write('RELAY_DESKTOP_UPDATE_RESULT ' + JSON.stringify({id: request.id, ...value}) + '\n');
      if (request.action === 'check') reply({result: {available: true, current: version, version: '0.3.0', notes: 'Notes.', date: 1800000000, downloaded: false}});
      else if (request.action === 'download') {
        child.stdin.write('RELAY_DESKTOP_UPDATE_PROGRESS ' + JSON.stringify({id: request.id, downloaded: 10, total: 20}) + '\n');
        setTimeout(() => reply({result: {version: '0.3.0', bytes: 20}}), 150);
      } else if (request.action === 'install') reply({result: {accepted: true}});
      else reply({error: 'Unknown update request.'});
    }
  });
  child.stdin.write('start\n');
  t.after(async () => {
    child.stdin.end();
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(4000).then(() => child.kill())]);
    for (const dir of [data, project]) fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  });
  const call = async (name, body) => {
    const {url} = await readyPromise, token = (await (await fetch(url + '/api/desktop/state')).json()).token;
    const response = await fetch(url + '/api/' + name, body ? {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify(body)} : undefined);
    return {status: response.status, body: await response.json()};
  };
  return {data, requests, errors, call, ready: () => Promise.race([readyPromise, delay(20000).then(() => { throw Error('Backend not ready: ' + errors.join('')); })])};
}

test('a desktop backend without an updating host offers no updates', async t => {
  const app = startDesktop(t, {version: null});
  await app.ready();
  assert.deepEqual((await app.call('app-update')).body, {supported: false});
  assert.equal((await app.call('app-update', {action: 'check'})).status, 404);
  assert.equal((await app.call('state')).body.appUpdate, null);
});

test('through the real backend: check, background download, install, draft step, backup and handover to the host', async t => {
  const app = startDesktop(t, {version: '0.2.0'});
  await app.ready();
  const first = (await app.call('app-update')).body;
  assert.deepEqual([first.supported, first.version, first.phase, first.auto], [true, '0.2.0', 'idle', false]);
  assert.deepEqual(app.requests, [], 'RELAY_UPDATE_AUTO=0: nothing is asked of the host until Check now');
  const checked = (await app.call('app-update', {action: 'check'})).body;
  assert.equal(checked.found.version, '0.3.0');
  assert.ok(['available', 'downloading'].includes(checked.phase));
  let view;
  for (let i = 0; i < 100 && (view = (await app.call('app-update')).body).phase !== 'ready'; i++) await delay(50);
  assert.equal(view.phase, 'ready');
  assert.deepEqual((await app.call('state')).body.appUpdate, {phase: 'ready', version: '0.3.0', when: null});
  assert.equal((await app.call('app-update', {action: 'install', when: 'later'})).status, 409);
  assert.equal((await app.call('app-update', {action: 'install', when: 'now'})).body.phase, 'flush');
  const state = (await app.call('state')).body;
  assert.equal(state.hold, true, 'new starts are paused');
  assert.equal(state.appUpdate.phase, 'flush', 'the page learns it must save drafts');
  assert.equal((await app.call('hold', {hold: false})).body.hold, true, 'Resume cannot release the OTA pause');
  assert.equal((await app.call('state')).body.startsNow, false);
  assert.ok(!app.requests.includes('install'));
  assert.equal((await app.call('app-update', {action: 'flushed', ok: true})).body.phase, 'installing');
  assert.deepEqual(app.requests, ['check', 'download', 'install']);
  const pending = JSON.parse(fs.readFileSync(path.join(app.data, PENDING_FILE), 'utf8'));
  assert.deepEqual([pending.from, pending.to, pending.draftsSaved], ['0.2.0', '0.3.0', true]);
  const copy = new DatabaseSync(path.join(app.data, pending.backup), {readOnly: true});
  assert.ok(copy.prepare("SELECT count(*) n FROM sqlite_master WHERE name='tasks'").get().n, 'the backup is the workspace database');
  copy.close();
});

test('real backend: Resume and new main/side work during draft saving cannot bypass the OTA pause', async t => {
  const app = startDesktop(t, {version: '0.2.0'});
  await app.ready();
  await app.call('app-update', {action: 'check'});
  let view;
  for (let i = 0; i < 100 && (view = (await app.call('app-update')).body).phase !== 'ready'; i++) await delay(50);
  assert.equal(view.phase, 'ready');
  assert.equal((await app.call('app-update', {action: 'install', when: 'idle'})).body.phase, 'flush');
  assert.equal((await app.call('hold', {hold: false})).body.hold, true);
  const project = (await app.call('state')).body.project.id;
  let session;
  for (const side of [false, true]) {
    const result = await app.call('run', {project, id: session, mode: 'claude', access: 'read', text: 'Must stay queued', side});
    assert.equal(result.status, 202, JSON.stringify(result.body));
    session = result.body.session;
  }
  assert.equal((await app.call('hold', {hold: false})).body.hold, true);
  const state = (await app.call('state')).body;
  assert.equal(state.startsNow, false);
  assert.deepEqual(state.blockers, [], 'neither main nor side task started');
  assert.deepEqual((await app.call('app-update')).body.busy, {running: 0, queued: 2});
  // Keep these fixture tasks paused when cancellation releases OTA's own pause; no real CLI is run.
  await app.call('hold', {hold: true});
  const result = (await app.call('app-update', {action: 'flushed', ok: true})).body;
  assert.equal(result.phase, 'ready');
  assert.match(result.error.message, /New work arrived/);
  assert.equal((await app.call('state')).body.hold, true, 'manual pause survives OTA cancellation');
  assert.deepEqual(result.busy, {running: 0, queued: 2});
  assert.ok(!app.requests.includes('install'));
  assert.deepEqual(backups(app.data), []);
});
