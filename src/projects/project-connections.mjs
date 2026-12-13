// Project connections and access: what a project is connected to, what agents may do in it, and, kept apart,
// whether each connection is merely configured or was actually seen working.
//
// Every entry has:
//   configured: true when something is set up for it (a CLI on PATH, a pairing, an alert topic, a saved entry);
//   status: 'available' (seen working: when is in `verified`), 'missing' (checked and absent), 'limited'
//           (a usage limit is recorded), 'off' (deliberately not connected), or 'not-checked' (Relay has not
//           checked it, or cannot: it never contacts outside services to find out);
//   access: plain words for what this connection can read or change.
// Relay never contacts a URL or service to fill this in. The only active check is for a saved folder (it exists
// and is a folder) and the PhoneBox agent on this PC (loopback only, on request).
import fs from 'node:fs/promises';
import path from 'node:path';

const issue = (status, message) => Object.assign(new Error(message), {status});
export const kinds = ['folder', 'url', 'service'];
export const accessLevels = ['none', 'read', 'write'];
export const connectionLimit = 40;

// Saved connections of a project (folders, sites or services the user lists for the agents and themselves).
export function connectionStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, kind TEXT NOT NULL,
      target TEXT NOT NULL, access TEXT NOT NULL, note TEXT, created INTEGER NOT NULL, checked INTEGER, check_state TEXT, check_detail TEXT
    );
    CREATE INDEX IF NOT EXISTS connections_by_project ON project_connections(project_id,id);`);
  const shape = r => r && {id: r.id, name: r.name, kind: r.kind, target: r.target, access: r.access, note: r.note || '', created: r.created,
    checked: r.checked ?? null, checkState: r.check_state ?? null, checkDetail: r.check_detail ?? null};
  const clean = input => {
    const v = input && typeof input === 'object' ? input : {};
    const name = typeof v.name === 'string' ? v.name.trim() : '';
    const target = typeof v.target === 'string' ? v.target.trim() : '';
    const note = typeof v.note === 'string' ? v.note.trim() : '';
    if (!name || name.length > 80) throw issue(400, 'Give the connection a name of up to 80 characters.');
    if (!kinds.includes(v.kind)) throw issue(400, 'Choose a folder, a web address or a service.');
    if (!target || target.length > 1000 || /[\x00-\x1f]/.test(target)) throw issue(400, 'Enter where it is (up to 1,000 characters).');
    if (v.kind === 'folder' && !path.isAbsolute(target)) throw issue(400, 'Enter the full path to the folder.');
    if (v.kind === 'url') { let u; try { u = new URL(target); } catch {} if (!u || !['http:', 'https:'].includes(u.protocol)) throw issue(400, 'Enter a web address starting with http:// or https://.'); if (u.username || u.password) throw issue(400, 'Leave sign-in details out of the address.'); }
    if (!accessLevels.includes(v.access)) throw issue(400, 'Choose the access: none, read or write.');
    if (note.length > 400) throw issue(400, 'Keep the note to 400 characters.');
    return {name, kind: v.kind, target, access: v.access, note};
  };
  return {
    connections: projectId => db.prepare('SELECT * FROM project_connections WHERE project_id=? ORDER BY id').all(projectId).map(shape),
    connection: (projectId, id) => shape(db.prepare('SELECT * FROM project_connections WHERE project_id=? AND id=?').get(projectId, id)),
    addConnection(projectId, input) {
      const v = clean(input);
      if (db.prepare('SELECT count(*) n FROM project_connections WHERE project_id=?').get(projectId).n >= connectionLimit) throw issue(409, 'This project has ' + connectionLimit + ' connections. Remove some first.');
      return Number(db.prepare('INSERT INTO project_connections(project_id,name,kind,target,access,note,created) VALUES(?,?,?,?,?,?,?)').run(projectId, v.name, v.kind, v.target, v.access, v.note || null, Date.now()).lastInsertRowid);
    },
    updateConnection(projectId, id, input) {
      const v = clean(input);
      // A changed target was never checked: the earlier check result no longer says anything about it.
      if (!db.prepare('UPDATE project_connections SET name=?,kind=?,target=?,access=?,note=?,checked=CASE WHEN target=? AND kind=? THEN checked END,check_state=CASE WHEN target=? AND kind=? THEN check_state END,check_detail=CASE WHEN target=? AND kind=? THEN check_detail END WHERE project_id=? AND id=?')
        .run(v.name, v.kind, v.target, v.access, v.note || null, v.target, v.kind, v.target, v.kind, v.target, v.kind, projectId, id).changes) throw issue(404, 'Connection not found.');
    },
    removeConnection: (projectId, id) => db.prepare('DELETE FROM project_connections WHERE project_id=? AND id=?').run(projectId, id).changes > 0,
    saveConnectionCheck: (projectId, id, state, detail) => db.prepare('UPDATE project_connections SET checked=?,check_state=?,check_detail=? WHERE project_id=? AND id=?').run(Date.now(), state, detail, projectId, id),
    // When an agent last finished a turn (any project): the CLI was seen working then.
    lastWorked: agent => db.prepare("SELECT max(finished) at FROM messages WHERE author=? AND state='done'").get(agent)?.at ?? null,
    lastAccess: projectId => db.prepare('SELECT t.access FROM tasks t JOIN sessions s ON s.id=t.session WHERE s.project_id=? AND t.side=0 ORDER BY t.id DESC LIMIT 1').get(projectId)?.access ?? null,
  };
}

// Checks a saved folder connection: it exists and is a folder. Web addresses and services are never contacted.
export async function checkConnection(row) {
  if (row.kind !== 'folder') return {state: 'not-checked', detail: 'Relay does not contact web addresses or services to check them.'};
  try {
    const stat = await fs.stat(row.target);
    if (!stat.isDirectory()) return {state: 'missing', detail: 'This path is a file, not a folder.'};
    await fs.access(row.target, fs.constants?.R_OK ?? 4);
    return {state: 'available', detail: 'The folder exists and can be read.'};
  } catch (e) {
    return {state: 'missing', detail: e.code === 'ENOENT' ? 'No folder at this path.' : 'The folder could not be read (' + (e.code || 'error') + ').'};
  }
}

const accessModes = {
  read: 'Read-only: agents read the project folder; they change no files.',
  project: 'Project edits: agents change files in the project folder; Claude Code asks you in Relay before commands it would ask about.',
  full: 'Full access: agents change files and run commands without asking.',
};

// The full picture for Details → Connections. env: {store, project, executable(agent), phone, alertTopic, repo,
// folderOk, permissionSupport, now}.
export function projectConnections({store, project, executable, phone, alertTopic, repo, folderOk, permissionSupport, phoneboxCheck = null, desktop = false, now = Date.now()}) {
  const limits = store.providerLimits();
  const cli = (agent, label) => {
    const lim = limits[agent];
    const limited = lim && (lim.resetAt ? lim.resetAt > now : now - (lim.detectedAt || 0) < 5 * 3600000);
    const at = store.lastWorked(agent);
    const onPath = !!executable(agent);
    return {id: agent, name: label, kind: 'agent', configured: onPath,
      status: !onPath ? 'missing' : limited ? 'limited' : at ? 'available' : 'not-checked', verified: onPath ? at : null,
      access: 'Works in this project with the access mode you choose for each task.',
      detail: !onPath ? 'Not found on PATH.' : limited ? 'A usage limit is recorded' + (lim.resetAt ? ' until ' + new Date(lim.resetAt).toISOString() : '') + '.' : at ? 'Last finished a turn successfully at this time (any project).' : 'On PATH, but no successful turn is recorded yet.'};
  };
  const builtIn = [
    {id: 'folder', name: 'Project folder', kind: 'folder', configured: true, status: folderOk ? 'available' : 'missing', verified: folderOk ? now : null, target: project.folder,
      access: 'Agents read it; with Project edits or Full access they change files in it.', detail: folderOk ? 'Exists now.' : 'The folder is missing or not a folder.'},
    {id: 'git', name: 'Git repository', kind: 'repository', configured: !!repo, status: repo ? 'available' : 'not-checked', verified: repo ? now : null, target: repo?.top || null,
      access: 'Build together makes its separate copies and branches here; nothing is pushed or committed on your branch.',
      detail: repo ? 'Found' + (repo.prefix ? ' (the project is the subfolder ' + repo.prefix + ')' : '') + '.' : 'No repository yet: Build together creates a local one when it first runs.'},
    cli('claude', 'Claude Code'), cli('codex', 'Codex'),
    {id: 'phone', name: 'Phone access', kind: 'device', configured: !!store.phonePairing()?.address, status: phone?.listening ? 'available' : store.phonePairing()?.address ? 'missing' : 'off', verified: phone?.listening ? now : null,
      access: 'A paired phone browser sees and controls Relay like this PC.', detail: phone?.listening ? 'Listening on the local network now.' : store.phonePairing()?.address ? 'Configured, but not listening now.' : 'Not set up.'},
    {id: 'alerts', name: 'Phone alerts', kind: 'service', configured: !!alertTopic, status: alertTopic ? 'not-checked' : 'off', verified: null,
      access: 'Sends short notices (task done, failed, limit) to your alert topic.', detail: alertTopic ? 'A topic is set. Relay does not check delivery; Send test alert does.' : 'Not set up.'},
    {id: 'phonebox', name: 'PhoneBox status feed', kind: 'service', configured: true, status: phoneboxCheck?.state || 'not-checked', verified: phoneboxCheck?.state === 'available' ? phoneboxCheck.at : null,
      access: 'The Studio widget posts a small status (no names, no text) to PhoneBox on this PC only.', detail: phoneboxCheck?.detail || 'Not checked. Check looks for the PhoneBox agent on this PC.'},
    {id: 'dots', name: 'Dots', kind: 'service', configured: false, status: 'off', verified: null,
      access: 'None. Settings → Preview for Dots only shows a sample you can copy yourself.', detail: 'No live connection. Sending needs your approval of an exact scope first.'},
  ];
  return {
    builtIn: desktop ? builtIn.filter(c=>!['phone','phonebox','dots'].includes(c.id)) : builtIn,
    saved: store.connections(project.id).map(c => ({...c, configured: true, status: c.kind === 'folder' ? (c.checkState || 'not-checked') : 'not-checked', verified: c.checkState === 'available' ? c.checked : null})),
    access: {modes: accessModes, last: store.lastAccess(project.id), permissions: permissionSupport || null},
  };
}

// The PhoneBox agent on this PC (loopback only). Returns {state, detail, at}.
export async function checkPhonebox(url, fetchImpl = globalThis.fetch) {
  const at = Date.now();
  try {
    const r = await fetchImpl(url + '/api/info', {signal: AbortSignal.timeout(2000)});
    const info = r.ok ? await r.json() : null;
    if (typeof info?.version !== 'string') return {state: 'missing', detail: 'Something answered, but not PhoneBox.', at};
    // For Settings: PhoneBox's own report of its phone link and sensor source. Fixed values only.
    const via = ['USB', 'Wi-Fi'].includes(info.via) ? info.via : null;
    const lhm = ['available', 'unavailable'].includes(info.sensors?.lhm) ? info.sensors.lhm : null;
    return {state: 'available', detail: 'PhoneBox ' + info.version.slice(0, 40) + ' answered on this PC.', at,
      version: info.version.slice(0, 40), connected: info.connected === true, via, lhm};
  } catch { return {state: 'missing', detail: 'PhoneBox did not answer on this PC.', at}; }
}

// Whether LibreHardwareMonitor's Remote Web Server answers on this PC (loopback only, on request). It serves
// /data.json as a tree whose root has Children; anything else on that port is another program (Relay's own
// listeners answer 403/404 there). Returns {port, state: 'lhm' | 'other' | 'none'}.
export async function checkSensorSource(port = 8085, fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl('http://127.0.0.1:' + port + '/data.json', {signal: AbortSignal.timeout(2000)});
    const data = r.ok ? await r.json().catch(() => null) : null;
    return {port, state: data && Array.isArray(data.Children) ? 'lhm' : 'other'};
  } catch { return {port, state: 'none'}; }
}
