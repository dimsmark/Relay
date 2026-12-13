// Build and publish an OTA release. Ordinary `build` remains local-only.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawnSync, execFileSync} from 'node:child_process';
import {createHash, createPublicKey, verify} from 'node:crypto';
import {REPOSITORY, guardVersion, assetName, latestManifest} from './version.mjs';

const root = path.resolve(import.meta.dirname, '..');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const feedUrl = `https://github.com/${REPOSITORY}/releases/latest/download/latest.json`;
export const usage = 'node desktop/publish.mjs <version> --notes <file> [--dry-run]\n       node desktop/publish.mjs <version> --resume [--dry-run]';

export function parseArgs(args) {
  const [version, ...rest] = args;
  guardVersion(version);
  const options = {version, resume: false, dryRun: false};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--resume') options.resume = true;
    else if (rest[i] === '--dry-run') options.dryRun = true;
    else if (rest[i] === '--notes' && rest[i + 1] && !rest[i + 1].startsWith('--')) options.notes = rest[++i];
    else throw Error('Unknown or incomplete option: ' + rest[i]);
  }
  if (options.resume ? options.notes : !options.notes) throw Error('Use --notes <file> for a new build, or --resume for an already prepared release.');
  return options;
}

// Tauri wraps Minisign text in base64. Verify its Ed25519/BLAKE2b-512 format,
// including the trusted comment, using Node's crypto implementation.
// Format: https://jedisct1.github.io/minisign/#signature-format
export function verifyInstaller(bytes, signature, publicKey) {
  const keyLines = Buffer.from(publicKey, 'base64').toString('utf8').trim().split(/\r?\n/);
  const sigLines = Buffer.from(signature, 'base64').toString('utf8').trim().split(/\r?\n/);
  const key = Buffer.from(keyLines[1] || '', 'base64');
  const sig = Buffer.from(sigLines[1] || '', 'base64');
  if (key.length !== 42 || key.subarray(0, 2).toString() !== 'Ed' || sig.length !== 74 || sig.subarray(0, 2).toString() !== 'ED'
      || !key.subarray(2, 10).equals(sig.subarray(2, 10)) || !sigLines[2]?.startsWith('trusted comment: ')) {
    throw Error('Unsupported update signature or signing key mismatch.');
  }
  const publicObject = createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]), format: 'der', type: 'spki'});
  const valid = verify(null, createHash('blake2b512').update(bytes).digest(), publicObject, sig.subarray(10));
  const commentValid = verify(null, Buffer.concat([sig.subarray(10), Buffer.from(sigLines[2].slice(17))]), publicObject, Buffer.from(sigLines[3] || '', 'base64'));
  if (!valid || !commentValid) throw Error('Installer update signature verification failed.');
}

export function verifyAssets(remote, local) {
  if (remote.length !== local.length) throw Error('Release asset list does not match the prepared release.');
  for (const item of local) {
    const found = remote.find(asset => asset.name === item.name);
    if (!found || found.size !== item.bytes || found.digest !== 'sha256:' + item.sha256 || found.state !== 'uploaded') {
      throw Error('Uploaded asset failed size/hash verification: ' + item.name);
    }
  }
}

function gh(...args) {
  return execFileSync('gh', args, {cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024});
}
export function buildEnvironment(env = process.env) {
  // An agent may invoke this inside installed Relay. Its desktop profile, data directory,
  // supervisor pipe and ports must never leak into disposable test backends.
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    (!key.toUpperCase().startsWith('RELAY_') || key.toUpperCase().startsWith('RELAY_SIGN_')) && key.toUpperCase() !== 'STUDIO_WIDGET_PORT'));
}
function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], {cwd: root, stdio: 'inherit', windowsHide: true, env: buildEnvironment()});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(script + ' failed; no release was published.');
}
function releases(call) {
  return JSON.parse(call('api', `repos/${REPOSITORY}/releases?per_page=100`, '--paginate', '--slurp')).flat();
}
function requireUnusedTag(call, tag) {
  const refs = JSON.parse(call('api', `repos/${REPOSITORY}/git/matching-refs/tags/${tag}`));
  if (refs.some(ref => ref.ref === 'refs/tags/' + tag)) throw Error('Tag ' + tag + ' already exists without this prepared release. Choose a new version.');
}

// Injectable GitHub boundary: tests exercise the same draft/upload/verify/publish sequence.
export async function publishPrepared(receipt, out, {call = gh, fetchFeed = async () => {
  const response = await fetch(feedUrl, {signal: AbortSignal.timeout(30000), headers: {'Cache-Control': 'no-cache'}});
  if (!response.ok) throw Error('Public OTA feed returned HTTP ' + response.status);
  return response.json();
}, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), log = console.log} = {}) {
  const {version, baseCommit, assets} = receipt, tag = 'v' + version;
  const all = releases(call);
  guardVersion(version, all.filter(r => !r.draft && r.tag_name !== tag).map(r => r.tag_name));
  let release = all.find(r => r.tag_name === tag);
  const marker = `<!-- relay-publish:${receipt.id} -->`;
  if (release && (!release.body?.includes(marker) || release.target_commitish !== baseCommit || release.prerelease)) {
    throw Error('Existing release was not created from this prepared release; leaving it unchanged.');
  }
  if (!release) {
    requireUnusedTag(call, tag);
    call('release', 'create', tag, '--repo', REPOSITORY, '--draft', '--title', 'Relay Desktop ' + version,
      '--target', baseCommit, '--notes-file', path.join(out, 'release-notes.md'));
    release = releases(call).find(r => r.tag_name === tag);
    if (!release?.draft || !release.body?.includes(marker)) throw Error('Could not confirm the new draft release.');
  }
  if (release.draft) {
    const current = JSON.parse(call('api', `repos/${REPOSITORY}/releases/${release.id}/assets?per_page=100`, '--paginate', '--slurp')).flat();
    if (current.some(a => !assets.some(b => a.name === b.name))) throw Error('Draft contains unexpected assets; leaving it unchanged.');
    for (const asset of assets) {
      const existing = current.find(a => a.name === asset.name);
      if (existing) verifyAssets([existing], [asset]);
      else call('release', 'upload', tag, path.join(out, asset.name), '--repo', REPOSITORY);
    }
    const uploaded = JSON.parse(call('api', `repos/${REPOSITORY}/releases/${release.id}/assets?per_page=100`, '--paginate', '--slurp')).flat();
    verifyAssets(uploaded, assets);
    // A build/upload can take minutes: don't replace a newer release published meanwhile.
    guardVersion(version, releases(call).filter(r => !r.draft).map(r => r.tag_name));
    call('release', 'edit', tag, '--repo', REPOSITORY, '--draft=false', '--latest');
  } else {
    verifyAssets(JSON.parse(call('api', `repos/${REPOSITORY}/releases/${release.id}/assets?per_page=100`, '--paginate', '--slurp')).flat(), assets);
  }
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const latest = JSON.parse(call('api', `repos/${REPOSITORY}/releases/latest`));
      if (latest.tag_name !== tag) throw Error('GitHub latest release does not point to ' + tag);
      const feed = await fetchFeed();
      const expected = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
      if (JSON.stringify(feed) !== JSON.stringify(expected)) throw Error('Public OTA feed does not match the prepared release.');
      log(`Published and verified https://github.com/${REPOSITORY}/releases/tag/${tag}`);
      return;
    } catch (error) { lastError = error; if (attempt < 5) await pause(5000); }
  }
  throw Error('Release is public, but feed verification failed: ' + lastError.message + '. Retry with --resume; do not rebuild this version.');
}

export function validatePrepared(receipt, out) {
  const names = [assetName(receipt.version), assetName(receipt.version) + '.sig', 'latest.json', `Relay-Source_${receipt.version}.zip`, 'source-manifest.json'];
  if (!receipt.id || !/^[a-f0-9]{40}$/.test(receipt.baseCommit) || receipt.assets?.length !== names.length
      || !names.every(name => receipt.assets.filter(a => a.name === name).length === 1)) throw Error('Invalid publish receipt.');
  for (const item of receipt.assets) {
    const bytes = fs.readFileSync(path.join(out, item.name));
    if (bytes.length !== item.bytes || digest(bytes) !== item.sha256) throw Error('Prepared file changed: ' + item.name);
  }
  if (digest(fs.readFileSync(path.join(out, 'release-notes.md'))) !== receipt.notesSha256) throw Error('Prepared release notes changed.');
  const feed = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
  const signature = fs.readFileSync(path.join(out, assetName(receipt.version) + '.sig'), 'utf8').trim();
  const expected = latestManifest({version: receipt.version, signature, notes: feed.notes, date: feed.pub_date});
  if (JSON.stringify(feed) !== JSON.stringify(expected)) throw Error('Prepared OTA feed is invalid.');
  verifyInstaller(fs.readFileSync(path.join(out, assetName(receipt.version))), signature, receipt.publicKey);
}

export async function main(args) {
  const options = parseArgs(args), {version} = options;
  const out = path.join(root, 'desktop/app/target/release/bundle/ota', version);
  const receiptPath = path.join(out, 'publish-receipt.json');
  const repo = JSON.parse(gh('api', `repos/${REPOSITORY}`));
  if (!repo.permissions?.push) throw Error('The current gh account cannot publish to ' + REPOSITORY);
  const all = releases(gh);
  const existing = all.find(r => r.tag_name === 'v' + version);
  guardVersion(version, all.filter(r => !r.draft && !(options.resume && r === existing)).map(r => r.tag_name));
  if (existing && !options.resume) throw Error('This tag already has a release. Use --resume only for this command\'s prepared release.');
  let receipt;
  if (options.resume) {
    receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    if (receipt.version !== version) throw Error('Receipt version mismatch.');
    validatePrepared(receipt, out);
  } else {
    if (fs.existsSync(receiptPath)) throw Error('A prepared release already exists; use --resume or choose a new version.');
    requireUnusedTag(gh, 'v' + version);
    const notes = fs.readFileSync(path.resolve(options.notes), 'utf8').trim();
    if (!notes) throw Error('Release notes must not be empty.');
    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8', windowsHide: true}).trim();
    gh('api', `repos/${REPOSITORY}/commits/${baseCommit}`, '--jq', '.sha');
    if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !fs.existsSync(process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || path.join(os.homedir(), '.tauri/relay-updater.key'))) {
      throw Error('The OTA signing key is missing. Restore the original key before releasing.');
    }
    if (options.dryRun) {
      console.log(`Dry run: test, build/sign ${version}, verify package/signature, snapshot source, upload a draft to ${REPOSITORY}, verify hashes, publish latest, verify public OTA feed. No files or releases changed.`);
      return;
    }
    run('--test');
    run('desktop/release.mjs', [version, '--notes', path.resolve(options.notes)]);
    // Ensure archived application sources actually match the resources built into the installer.
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'desktop/resources/manifest.json'), 'utf8'));
    for (const item of manifest.files.filter(f => f.path.startsWith('app/'))) {
      if (digest(fs.readFileSync(path.join(root, item.path.slice(4)))) !== item.sha256) throw Error('Source changed during build: ' + item.path);
    }
    run('desktop/source-snapshot.mjs', [version]);
    const source = JSON.parse(fs.readFileSync(path.join(out, 'source-manifest.json'), 'utf8'));
    if (source.baseCommit !== baseCommit || source.version !== version) throw Error('Git HEAD or source version changed during the build.');
    const names = [assetName(version), assetName(version) + '.sig', 'latest.json', `Relay-Source_${version}.zip`, 'source-manifest.json'];
    const assets = names.map(name => { const bytes = fs.readFileSync(path.join(out, name)); return {name, bytes: bytes.length, sha256: digest(bytes)}; });
    const publicKey = JSON.parse(fs.readFileSync(path.join(root, 'desktop/app/tauri.conf.json'), 'utf8')).plugins.updater.pubkey;
    const id = digest(JSON.stringify({version, baseCommit, assets}));
    const releaseNotes = notes + '\n\nSource: the attached source archive and manifest record the build inputs, including uncommitted changes. '
      + 'The release tag identifies base commit ' + baseCommit + ', not necessarily the complete built source.\n\n<!-- relay-publish:' + id + ' -->\n';
    fs.writeFileSync(path.join(out, 'release-notes.md'), releaseNotes);
    receipt = {version, baseCommit, publicKey, assets, id, notesSha256: digest(Buffer.from(releaseNotes))};
    validatePrepared(receipt, out);
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
  }
  if (options.dryRun) { console.log('Prepared release verified. Dry run: no GitHub changes.'); return; }
  try { await publishPrepared(receipt, out); }
  catch (error) { throw Error(error.message + '\nResume with: node desktop/publish.mjs ' + version + ' --resume'); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--help')) console.log(usage);
  else main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
