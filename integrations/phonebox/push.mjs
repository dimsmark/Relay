// Sends Relay's status to the PhoneBox agent on this PC (POST /api/push/<key>, its documented webhook API). From this
// PC PhoneBox needs no key, and nothing leaves the PC except what PhoneBox itself sends to the paired phone.
// Only loopback addresses are accepted, so this can never post Relay's status to another machine.
import {PUSH_KEY, phoneboxStatus, offlineStatus, changeKey} from './feed.mjs';

export const DEFAULT_URL = 'http://127.0.0.1:8765';

export function loopbackUrl(text) {
  let u;
  try { u = new URL(String(text)); } catch { return null; }
  if (u.protocol !== 'http:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
  return u.origin;
}

// read(): the studio widget's state (throws while Relay is unreachable). Call tick() every few seconds.
export function phoneboxFeed({url = DEFAULT_URL, key = PUSH_KEY, read, fetchImpl = globalThis.fetch, now = Date.now,
  heartbeatMs = 30000, probeMs = 15000} = {}) {
  const base = loopbackUrl(url);
  if (!base) throw new Error('PhoneBox address must be http on this PC (127.0.0.1 or localhost)');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(key)) throw new Error('PhoneBox push key may only use letters, digits, . _ and - (up to 64)');
  let available = false, probed = -Infinity, lastKey = null, lastSent = -Infinity, busy = false;
  const timeout = ms => AbortSignal.timeout(ms);
  async function probe() {
    probed = now();
    try {
      const r = await fetchImpl(base + '/api/info', {signal: timeout(2000)});
      const info = r.ok ? await r.json() : null;
      available = !!info && typeof info.version === 'string';
    } catch { available = false; }
    return available;
  }
  async function tick() {
    if (busy) return 'busy';
    busy = true;
    try {
      if (!available && (now() - probed < probeMs || !await probe())) return 'no-phonebox';
      let payload;
      try { payload = phoneboxStatus(await read(), now()); } catch { payload = offlineStatus(now()); }
      const k = changeKey(payload);
      if (k === lastKey && now() - lastSent < heartbeatMs) return 'unchanged';
      try {
        const r = await fetchImpl(base + '/api/push/' + key, {method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload), signal: timeout(3000)});
        if (!r.ok) throw new Error('HTTP ' + r.status);
      } catch {
        // PhoneBox closed or refused it: look for it again later, and send the current value once it is back.
        available = false; probed = now(); lastKey = null;
        return 'failed';
      }
      lastKey = k; lastSent = now();
      return payload.relay.online ? 'sent' : 'sent-offline';
    } finally { busy = false; }
  }
  return {tick, get available() { return available; }};
}
