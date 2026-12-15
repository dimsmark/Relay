import {esc} from './markdown.js';
// Read-only embedded viewers receive only display fields, never raw account responses or errors.
export function studioQuotas(quotas) {
  return Object.fromEntries(['codex', 'claude'].map(id => {
    const q = quotas?.[id];
    return [id, {
      updatedAt: Number.isFinite(q?.updatedAt) ? q.updatedAt : null,
      error: q?.error ? 'Account limits unavailable' : null,
      limits: (Array.isArray(q?.limits) ? q.limits : []).slice(0, 16)
        .filter(w => typeof w?.label === 'string' && Number.isFinite(w.usedPercent) && w.usedPercent >= 0)
        .map(w => ({label: w.label.slice(0, 80), usedPercent: Math.min(100, w.usedPercent), resetAt: Number.isFinite(w.resetAt) ? w.resetAt : null}))
    }];
  }));
}

export function studioQuotaHTML(quota, now = Date.now(), disconnected = false) {
  const stale = disconnected || !!quota?.error || !quota?.updatedAt || now - quota.updatedAt > 600000;
  if (!quota?.limits?.length) return '<span class="studio-quota-note">' + (disconnected || quota?.error ? 'Limits unavailable' : 'Checking limits…') + '</span>';
  const age = Math.max(0, Math.floor((now - (quota.updatedAt || now)) / 60000));
  const rows = quota.limits.map(w => {
    const passed = w.resetAt && w.resetAt <= now;
    const mins = Math.max(1, Math.ceil((w.resetAt - now) / 60000));
    const reset = !w.resetAt ? 'Reset unknown' : passed ? 'Awaiting reset reading' : 'Reset in ' + (mins < 60 ? mins + 'm' : mins < 1440 ? Math.floor(mins / 60) + 'h ' + mins % 60 + 'm' : Math.floor(mins / 1440) + 'd ' + Math.floor(mins % 1440 / 60) + 'h');
    const label = w.label + ' · ' + Math.round(w.usedPercent) + '% used';
    const title = label + ' · ' + reset + (w.resetAt ? ' · ' + new Date(w.resetAt).toLocaleString() : '');
    return '<span class="studio-quota-row' + (stale || passed ? ' stale' : w.usedPercent >= 100 ? ' exhausted' : '') + '" title="' + esc(title) + '"><span class="studio-quota-label">' + esc(w.label) + '</span><meter min="0" max="100" value="' + w.usedPercent + '" aria-label="' + esc(label) + '"></meter><span class="studio-quota-percent">' + Math.round(w.usedPercent) + '% used</span><span class="studio-quota-reset">' + esc(reset) + '</span></span>';
  }).join('');
  return rows + '<span class="studio-quota-note' + (stale ? ' stale' : '') + '">' + (stale ? 'Stale · ' : '') + 'Account · ' + (age ? age + 'm ago' : 'just now') + '</span>';
}

// Compact account summary; full windows and reset times remain in Agent details.
export function quotaSummaryHTML(quota, now = Date.now()) {
  const windows=(quota?.limits||[]).filter(w=>Number.isFinite(w.usedPercent));
  if(!windows.length)return '<span class="quota-summary stale">Limits unavailable</span>';
  const peak=windows.reduce((a,b)=>a.usedPercent>=b.usedPercent?a:b);
  const stale=!!quota.error||!quota.updatedAt||now-quota.updatedAt>600000||!!(peak.resetAt&&peak.resetAt<=now);
  const used=Math.round(Math.max(0,Math.min(100,peak.usedPercent)));
  const label=(stale?'Stale · ':'')+peak.label+' · '+used+'% used';
  return '<span class="quota-summary'+(stale?' stale':used>=100?' exhausted':'')+'" title="'+esc(label)+'"><meter min="0" max="100" value="'+used+'" aria-label="'+esc(label)+'"></meter><span>'+esc(label)+'</span></span>';
}

export function quotaHTML(quota, now = Date.now()) {
  if (!quota?.limits?.length) return '<span class="agent-quota source">' + esc(quota?.error || 'Checking account limits…') + '</span>';
  const age = Math.max(0, now - (quota.updatedAt || 0)), stale = !!quota.error || !quota.updatedAt || age > 600000;
  const ageText = age < 60000 ? 'just now' : age < 3600000 ? Math.floor(age / 60000) + 'm ago' : Math.floor(age / 3600000) + 'h ago';
  const rows = quota.limits.map(w => {
    const reset = !w.resetAt ? 'Reset unknown' : w.resetAt <= now ? 'Reset passed · awaiting reading' : 'resets ' + new Date(w.resetAt).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    const used=Math.max(0,Math.min(100,Number(w.usedPercent)||0));
    return '<span class="agent-quota quota-window' + (stale || w.resetAt && w.resetAt <= now ? ' stale' : used>=100?' exhausted':'') + '"><span class="quota-heading"><span>'+esc(w.label)+'</span><b>'+Math.round(used)+'% used</b></span><meter min="0" max="100" value="'+used+'" aria-label="'+esc(w.label+' · '+Math.round(used)+'% used')+'"></meter><span class="quota-reset">'+esc(reset)+'</span></span>';
  }).join('');
  return '<span class="quota-windows">'+rows+'</span><span class="agent-quota source" title="' + esc(quota.error || 'Account-wide allowance, shared across projects and apps.') + '">' + esc((stale ? 'Stale reading · ' : '') + (quota.source || 'Account') + ' · ' + ageText) + '</span>';
}
