import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync, sign, createHash} from 'node:crypto';
import {parseArgs, verifyInstaller, verifyAssets, publishPrepared, validatePrepared, buildEnvironment} from '../desktop/publish.mjs';
import {latestManifest, assetName} from '../desktop/version.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('release subprocesses do not inherit the running Relay profile, data or supervisor', () => {
  const env = {PATH: 'tools', RELAY_APP_ROOT: 'app', RELAY_DATA_DIR: 'live data', relay_port: '4317', RELAY_SUPERVISED: '1',
    RELAY_DESKTOP_HOST: 'pipe', STUDIO_WIDGET_PORT: '1234', TAURI_SIGNING_PRIVATE_KEY_PATH: 'external key', RELAY_SIGN_THUMBPRINT: 'identity'};
  assert.deepEqual(buildEnvironment(env), {PATH: 'tools', TAURI_SIGNING_PRIVATE_KEY_PATH: 'external key', RELAY_SIGN_THUMBPRINT: 'identity'});
  assert.equal(env.RELAY_DATA_DIR, 'live data');
});
function signed(bytes) {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('12345678');
  const raw = publicKey.export({type: 'spki', format: 'der'}).subarray(-32);
  const signature = sign(null, createHash('blake2b512').update(bytes).digest(), privateKey);
  const comment = 'timestamp:1234\tfile:installer.exe';
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
  return {
    publicKey: Buffer.from('untrusted comment: key\n' + Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64') + '\n').toString('base64'),
    signature: Buffer.from('untrusted comment: sig\n' + Buffer.concat([Buffer.from('ED'), keyId, signature]).toString('base64') + '\ntrusted comment: ' + comment + '\n' + global.toString('base64') + '\n').toString('base64'),
  };
}
function fixture(t) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-publish-test-'));
  t.after(() => fs.rmSync(out, {recursive: true, force: true}));
  const version = '0.2.3', bytes = Buffer.from('test installer'), keys = signed(bytes);
  const feed = latestManifest({version, signature: keys.signature, notes: 'Test only.', date: 0});
  const files = {[assetName(version)]: bytes, [assetName(version) + '.sig']: keys.signature, 'latest.json': JSON.stringify(feed),
    [`Relay-Source_${version}.zip`]: 'test archive', 'source-manifest.json': '{}'};
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(out, name), data);
  const notes = 'Notes\n<!-- relay-publish:fixture -->';
  fs.writeFileSync(path.join(out, 'release-notes.md'), notes);
  const receipt = {version, baseCommit: 'a'.repeat(40), id: 'fixture', publicKey: keys.publicKey, notesSha256: sha(notes),
    assets: Object.entries(files).map(([name, data]) => ({name, bytes: Buffer.byteLength(data), sha256: sha(data)}))};
  const state = {releases: [], uploads: [], calls: [], failUpload: false, corrupt: false, newerOnPublish: false, published: false};
  const call = (...args) => {
    state.calls.push(args);
    if (args[0] === 'api' && args[1].includes('/git/matching-refs/')) return JSON.stringify(state.tagExists ? [{ref: 'refs/tags/v0.2.3'}] : []);
    if (args[0] === 'api' && args[1].includes('/assets?')) return JSON.stringify([state.uploads]);
    if (args[0] === 'api' && args[1].endsWith('/releases/latest')) return JSON.stringify({tag_name: 'v' + version});
    if (args[0] === 'api' && args[1].includes('/releases?')) {
      const extra = state.newerOnPublish && state.uploads.length === receipt.assets.length ? [{tag_name: 'v0.2.4', draft: false}] : [];
      return JSON.stringify([[...state.releases, ...extra]]);
    }
    if (args[1] === 'create') { state.releases.push({id: 1, tag_name: 'v' + version, target_commitish: receipt.baseCommit, body: notes, draft: true}); return ''; }
    if (args[1] === 'upload') {
      if (state.failUpload && state.uploads.length === 1) throw Error('connection interrupted');
      const name = path.basename(args[3]), asset = receipt.assets.find(a => a.name === name);
      state.uploads.push({name, size: asset.bytes, digest: 'sha256:' + (state.corrupt ? 'bad' : asset.sha256), state: 'uploaded'});
      return '';
    }
    if (args[1] === 'edit') { state.releases[0].draft = false; state.published = true; return ''; }
    throw Error('Unexpected call ' + args.join(' '));
  };
  return {out, receipt, feed, state, deps: {call, fetchFeed: async () => feed, pause: async () => {}, log() {}}};
}

test('publish arguments require a new version and notes, or explicit resume', () => {
  assert.deepEqual(parseArgs(['0.2.3', '--notes', 'notes with spaces.md', '--dry-run']), {version: '0.2.3', notes: 'notes with spaces.md', resume: false, dryRun: true});
  assert.equal(parseArgs(['0.2.3', '--resume']).resume, true);
  for (const args of [[], ['v0.2.3', '--resume'], ['0.2.3'], ['0.2.3', '--notes'], ['0.2.3', '--resume', '--notes', 'x'], ['0.2.3', '--skip-build']]) assert.throws(() => parseArgs(args));
});

test('signature verification rejects tampering, different keys and modified trusted comments', () => {
  const bytes = Buffer.from('installer'), keys = signed(bytes);
  verifyInstaller(bytes, keys.signature, keys.publicKey);
  assert.throws(() => verifyInstaller(Buffer.from('tampered'), keys.signature, keys.publicKey), /verification failed/);
  assert.throws(() => verifyInstaller(bytes, keys.signature, signed(bytes).publicKey), /verification failed/);
  const changed = Buffer.from(Buffer.from(keys.signature, 'base64').toString().replace('timestamp:1234', 'timestamp:5678')).toString('base64');
  assert.throws(() => verifyInstaller(bytes, changed, keys.publicKey), /verification failed/);
  assert.throws(() => verifyInstaller(bytes, 'bad', keys.publicKey), /Unsupported/);
});

test('prepared files are verified and changed files prevent resume', t => {
  const {receipt, out} = fixture(t);
  validatePrepared(receipt, out);
  fs.appendFileSync(path.join(out, assetName(receipt.version)), 'changed');
  assert.throws(() => validatePrepared(receipt, out), /Prepared file changed/);
});

test('prepared asset allowlist rejects arbitrary paths', t => {
  const {receipt, out} = fixture(t);
  receipt.assets[0].name = '../../secret';
  assert.throws(() => validatePrepared(receipt, out), /Invalid publish receipt/);
});

test('draft is published only after every uploaded asset hash is verified', async t => {
  const f = fixture(t);
  await publishPrepared(f.receipt, f.out, f.deps);
  assert.equal(f.state.published, true);
  assert.equal(f.state.uploads.length, 5);
  const edit = f.state.calls.findIndex(a => a[1] === 'edit');
  assert.ok(f.state.calls.slice(0, edit).some(a => a[0] === 'api' && a[1].includes('/assets?')));
  assert.ok(f.state.calls[edit].includes('--latest'));
});

test('interrupted upload stays draft and resume uploads only missing files', async t => {
  const f = fixture(t); f.state.failUpload = true;
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /interrupted/);
  assert.equal(f.state.published, false);
  f.state.failUpload = false;
  await publishPrepared(f.receipt, f.out, f.deps);
  assert.equal(f.state.uploads.length, 5);
  assert.equal(f.state.calls.filter(a => a[1] === 'create').length, 1);
});

test('corrupt uploads are never published or overwritten', async t => {
  const f = fixture(t); f.state.corrupt = true;
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /hash verification/);
  assert.equal(f.state.published, false);
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /hash verification/);
  assert.equal(f.state.calls.some(a => a.includes('--clobber')), false);
});

test('unrelated drafts and published releases are left alone', async t => {
  const f = fixture(t);
  for (const draft of [true, false]) {
    f.state.releases = [{tag_name: 'v0.2.3', draft, body: 'someone else', target_commitish: f.receipt.baseCommit}];
    await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /not created from this/);
  }
  assert.equal(f.state.calls.some(a => a[0] === 'release'), false);
});

test('a newer release appearing during upload prevents promotion', async t => {
  const f = fixture(t); f.state.newerOnPublish = true;
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /not above/);
  assert.equal(f.state.published, false);
});

test('an existing tag without a release is not silently reused', async t => {
  const f = fixture(t); f.state.tagExists = true;
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /already exists/);
  assert.equal(f.state.calls.some(a => a[0] === 'release'), false);
});

test('published release can be reverified without uploads or editing', async t => {
  const f = fixture(t);
  await publishPrepared(f.receipt, f.out, f.deps);
  f.state.calls = [];
  await publishPrepared(f.receipt, f.out, f.deps);
  assert.equal(f.state.calls.some(a => a[0] === 'release'), false);
});

test('stale public feed retries then reports release is already public', async t => {
  const f = fixture(t); let tries = 0;
  f.deps.fetchFeed = async () => { tries++; return {...f.feed, version: '0.2.2'}; };
  await assert.rejects(publishPrepared(f.receipt, f.out, f.deps), /Release is public.*Retry with --resume/);
  assert.equal(tries, 6);
  assert.equal(f.state.published, true);
});

test('asset verification refuses missing hashes, unexpected assets and unfinished uploads', () => {
  const local = [{name: 'a', bytes: 4, sha256: 'abc'}];
  for (const remote of [[], [{name: 'a', size: 4, state: 'uploaded'}], [{name: 'a', size: 4, digest: 'sha256:abc', state: 'new'}]]) {
    assert.throws(() => verifyAssets(remote, local));
  }
});
