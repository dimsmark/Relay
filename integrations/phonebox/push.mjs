// Sends Relay's status to the PhoneBox agent on this PC (POST /api/push/<key>, its documented webhook API). From this
// PC PhoneBox needs no key, and nothing leaves the PC except what PhoneBox itself sends to the paired phone.
// Only loopback addresses are accepted, so this can never post Relay's status to another machine.
import {PUSH_KEY, phoneboxStatus, offlineStatus, changeKey} from './feed.mjs';

export const DEFAULT_URL = 'http://127.0.0.1:8765';
// Two Relays can run on one PC (the browser version and the desktop app) and PhoneBox keeps a single value, so there
// is one sender: while the browser Relay's Studio viewer runs it sends one status for both, and the desktop app's
// own feed stays silent (yieldTo). Two senders could overwrite each other however they took turns.

export function loopbackUrl(text) {
  let u;
  try { u = new URL(String(text)); } catch { return null; }
  if (u.protocol !== 'http:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
  return u.origin;
}

// read(): the studio widget's state (throws while Relay is unreachable). Call tick() every few seconds.
// yieldTo(): optional; resolves true while another sender covers this Relay. This feed then contacts PhoneBox not at
// all, and sends its current value again once that sender is gone.
// sentElsewhere(): optional; resolves the time another feed last delivered a status (or null). If that is later than
// this feed's last send began, the other value may have replaced this one in PhoneBox, so this one is sent again.
export function phoneboxFeed({url = DEFAULT_URL, key = PUSH_KEY, read, fetchImpl = globalThis.fetch, now = Date.now,
  heartbeatMs = 30000, probeMs = 15000, yieldTo = null, sentElsewhere = null} = {}) {
  const base = loopbackUrl(url);
  if (!base) throw new Error('PhoneBox address must be http on this PC (127.0.0.1 or localhost)');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(key)) throw new Error('PhoneBox push key may only use letters, digits, . _ and - (up to 64)');
  let available = false, probed = -Infinity, lastKey = null, lastSent = -Infinity, lastStart = -Infinity, busy = false;
  // For Settings: what the last tick did and what was last delivered. value/sub are the fixed summary texts of
  // feed.mjs, never project or request text.
  let last = null;
  const note = (result, payload) => {
    last = {result, at: now(), sentAt: Number.isFinite(lastSent) ? lastSent : null,
      value: payload ? payload.value : last?.value ?? null, sub: payload ? payload.sub : last?.sub ?? null};
    return result;
  };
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
      if (yieldTo && await yieldTo().catch(() => false)) { lastKey = null; return note('yielded'); }
      if (!available && (now() - probed < probeMs || !await probe())) return note('no-phonebox');
      let payload;
      try { payload = phoneboxStatus(await read(), now()); } catch { payload = offlineStatus(now()); }
      const k = changeKey(payload);
      if (sentElsewhere && lastKey !== null) {
        const other = Number(await sentElsewhere().catch(() => null));
        if (other > lastStart) lastKey = null;
      }
      if (k === lastKey && now() - lastSent < heartbeatMs) return note('unchanged', payload);
      lastStart = now();
      try {
        const r = await fetchImpl(base + '/api/push/' + key, {method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload), signal: timeout(3000)});
        if (!r.ok) throw new Error('HTTP ' + r.status);
      } catch {
        // PhoneBox closed or refused it: look for it again later, and send the current value once it is back.
        available = false; probed = now(); lastKey = null;
        return note('failed');
      }
      lastKey = k; lastSent = now();
      return note(payload.relay.online ? 'sent' : 'sent-offline', payload);
    } finally { busy = false; }
  }
  return {tick, get available() { return available; }, get last() { return last; }};
}
