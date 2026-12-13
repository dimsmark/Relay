// A usage limit records the model that hit it (null when unknown). It puts an agent to sleep only when
// it covers the model Relay would launch next: Settings' model for that agent ('' means the CLI default).
// An unknown limit model, or a default launch model, is treated as covered: Relay cannot tell otherwise.
export const limitCovers = (limit, model) => !limit?.model || !model || String(limit.model).toLowerCase() === String(model).toLowerCase();
export const sleeping = (limit, now = Date.now(), model = '') => !!limit && !limit.manualWakeAt && (!limit.resetAt || limit.resetAt > now) && limitCovers(limit, model);
// A current limit on a model other than the one Relay would launch next (the agent stays awake).
export const otherModelLimited = (limit, now = Date.now(), model = '') => !!limit && !limit.manualWakeAt && (!limit.resetAt || limit.resetAt > now) && !limitCovers(limit, model);
// These labels are the normalized account-wide windows produced by provider-quotas.mjs.
// Named buckets cover only a known matching model, never the unknown CLI default.
export function quotaCovers(window, model = '') {
  if (/^(5-hour|Weekly|Quota|\d+-(hour|minute))$/.test(window.label)) return true;
  const scope = window.label?.split(' · ')[1]?.toLowerCase();
  if (!scope || !model) return false;
  const family = value => /(?:^|[^a-z])(opus|sonnet|haiku)(?:$|[^a-z])/.exec(value)?.[1];
  model = String(model).toLowerCase();
  return scope === model || !!family(scope) && family(scope) === family(model);
}
export function quotaUncertain(input, id, now = Date.now() + (input.skew || 0)) {
  const q = input.accountQuotas?.[id];
  return !!q && (!!input.stale || !!q.error || !q.updatedAt || now - q.updatedAt > 600000 ||
    (q.limits || []).some(w => quotaCovers(w, input.models?.[id]) && w.resetAt && w.resetAt <= now));
}
export function effectiveLimit(input, id, now = Date.now() + (input.skew || 0)) {
  const old = input.limits?.[id], q = input.accountQuotas?.[id];
  if (q && !input.stale && !q.error && q.updatedAt && now - q.updatedAt <= 600000 &&
      (!old?.manualWakeAt || q.updatedAt > old.manualWakeAt)) {
    const exhausted = (q.limits || []).filter(w => Number.isFinite(w.usedPercent) && w.usedPercent >= 100 &&
      (!w.resetAt || w.resetAt > now) && quotaCovers(w, input.models?.[id]));
    // All exhausted windows must reset before the account is available again.
    if (exhausted.length) return {accountQuota: true, resetAt: exhausted.some(w => !w.resetAt) ? null : Math.max(...exhausted.map(w => w.resetAt))};
  }
  return sleeping(old, now, input.models?.[id]) ? old : null;
}
export function restLabel(input, id, now = Date.now() + (input.skew || 0)) {
  const limit = effectiveLimit(input, id, now);
  return limit ? limitLabel(limit, now) : quotaUncertain(input, id, now) ? 'Limits stale · availability unknown' : '';
}
// Active runs, including parallel lanes and other tasks, are stronger evidence than quota readings.
export function restReason(input, id, now = Date.now() + (input.skew || 0)) {
  if (input.active?.agent === id || input.active?.lanes?.some(l => l.agent === id && l.state === 'running')) return null;
  if (input.agents?.[id] === false) return 'offline';
  if (input.busy?.[id] > 0 || input.running?.some(r => r.agent === id)) return null;
  return effectiveLimit(input, id, now) ? 'limit' : null;
}
export function limitLabel(limit, now = Date.now()) {
  if (!limit) return '';
  if(limit.manualWakeAt)return 'Allowance marked available by you · not yet confirmed';
  const which = limit.accountQuota ? 'Account limit · ' : limit.model ? limit.model + ' limit · ' : '';
  if (!limit.resetAt) return which + 'Asleep · reset time unavailable';
  const seconds = Math.max(0, Math.ceil((limit.resetAt - now) / 1000));
  if (!seconds) return which + 'Reset expected · not yet confirmed';
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60);
  return which + 'Wakes in ' + (h ? h + 'h ' + m + 'm' : m ? m + 'm ' + seconds % 60 + 's' : seconds + 's');
}
