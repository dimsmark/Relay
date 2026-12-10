// A usage limit records the model that hit it (null when unknown). It puts an agent to sleep only when
// it covers the model Relay would launch next: Settings' model for that agent ('' means the CLI default).
// An unknown limit model, or a default launch model, is treated as covered: Relay cannot tell otherwise.
export const limitCovers = (limit, model) => !limit?.model || !model || String(limit.model).toLowerCase() === String(model).toLowerCase();
export const sleeping = (limit, now = Date.now(), model = '') => !!limit && !limit.manualWakeAt && (!limit.resetAt || limit.resetAt > now) && limitCovers(limit, model);
// A current limit on a model other than the one Relay would launch next (the agent stays awake).
export const otherModelLimited = (limit, now = Date.now(), model = '') => !!limit && !limit.manualWakeAt && (!limit.resetAt || limit.resetAt > now) && !limitCovers(limit, model);
// An active run is stronger evidence than a stale availability probe.
export function restReason(input, id, now = Date.now() + (input.skew || 0)) {
  if (input.active?.agent === id) return null;
  if (input.agents?.[id] === false) return 'offline';
  return sleeping(input.limits?.[id], now, input.models?.[id]) ? 'limit' : null;
}
export function limitLabel(limit, now = Date.now()) {
  if (!limit) return '';
  if(limit.manualWakeAt)return 'Allowance marked available by you · not yet confirmed';
  const which = limit.model ? limit.model + ' limit · ' : '';
  if (!limit.resetAt) return which + 'Asleep · reset time unavailable';
  const seconds = Math.max(0, Math.ceil((limit.resetAt - now) / 1000));
  if (!seconds) return which + 'Reset expected · not yet confirmed';
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60);
  return which + 'Wakes in ' + (h ? h + 'h ' + m + 'm' : m ? m + 'm ' + seconds % 60 + 's' : seconds + 's');
}
