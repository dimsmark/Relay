// Only provider error/rate-limit events reach this parser, never assistant prose or tool output.
// A transient failure ("exceeded retry limit, last status: 429 Too Many Requests") is not a usage
// limit: it fails that one turn and must not hold the agent for hours.
function timestamp(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 1e9) return n < 1e12 ? n * 1000 : n;
  if (typeof value === 'string' && /T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) {
    const parsed = Date.parse(value); if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}
export function providerLimit(event, now = Date.now()) {
  const info = event.rate_limit_info || event.error || event;
  const message = [event.message, typeof event.error==='string'?event.error:event.error?.message, event.result, ...(Array.isArray(event.errors) ? event.errors : [])].filter(v => typeof v === 'string').join('\n');
  const code = String(info.code || info.type || event.subtype || '');
  if (info.status !== 'rejected' && !/(?:rate.?limit|usage_limit|quota_exceeded)/i.test(code) && !/(?:usage|rate|message|token|weekly|daily|session) limit.{0,45}(?:reached|exceeded)|(?:hit|reached|exceeded).{0,45}(?:usage |rate |message |token |weekly |daily |session |your )limit|quota.{0,25}(?:exceeded|exhausted)/i.test(message)) return null;
  let resetAt = timestamp(info.resetsAt ?? info.resets_at ?? info.reset_at ?? event.resets_at ?? event.reset_at);
  const retry = Number(info.retry_after ?? event.retry_after);
  if (!resetAt && Number.isFinite(retry) && retry > 0) resetAt = now + retry * 1000;
  const iso = message.match(/(?:reset|retry|try again)[\s\S]{0,60}?(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))/i);
  if (!resetAt && iso) resetAt = timestamp(iso[1]);
  const relative = message.match(/(?:retry|try again|resets?) in\s+(?:(\d+)\s*(?:hours?|hrs?|h)\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)\s*)?(?:(\d+)\s*(?:seconds?|secs?|s))?/i);
  if (!resetAt && relative && relative.slice(1).some(Boolean)) resetAt = now + (Number(relative[1] || 0) * 3600 + Number(relative[2] || 0) * 60 + Number(relative[3] || 0)) * 1000;
  const clock=message.match(/resets?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z_]+\/[A-Za-z_\/]+|UTC)\)/i);
  if(!resetAt&&clock){
    // The date comes from the original event time in the explicitly reported timezone.
    // Solve for that wall clock via Intl, including the timezone's daylight-saving offset.
    try {
      const format=new Intl.DateTimeFormat('en-CA',{timeZone:clock[4],year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
      const parts=ms=>Object.fromEntries(format.formatToParts(ms).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
      const local=parts(now),hour=Number(clock[1])%12+(clock[3].toLowerCase()==='pm'?12:0),minute=Number(clock[2]||0);
      if(Number(clock[1])>=1&&Number(clock[1])<=12&&minute<60){
        for(let day=0;day<2&&!resetAt;day++){
          const target=Date.UTC(local.year,local.month-1,local.day+day,hour,minute),desired=new Date(target);
          let guess=target;
          for(let i=0;i<4;i++){const p=parts(guess);guess+=target-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);}
          const p=parts(guess);
          if(guess>now&&p.day===desired.getUTCDate()&&p.month===desired.getUTCMonth()+1&&p.hour===hour&&p.minute===minute)resetAt=guess;
        }
      }
    } catch { /* Unknown timezone: retain the notice without inventing a countdown. */ }
  }
  // Clock-only notices without a timezone are preserved, not guessed in the server's timezone.
  return {detectedAt: now, resetAt, reason: message.slice(0, 1800) || 'The provider reported a usage limit.'};
}

// Whether the limit a waiting task (state waiting_limit) waits for has probably reset. key names that
// reset, so one reset resumes a task once. A limit cleared since (a run on that agent and model
// succeeded, or the agent's limit is now on another model) counts as reached. An unknown reset time
// never counts as reached by time alone, not even once the recorded limit stops applying after 5 hours.
export function waitStatus(wait, limits, now = Date.now()) {
  if (!wait?.agent) return {ready: false, unknown: true};
  const lim = limits?.[wait.agent];
  if(lim?.manualWakeAt)return {ready:true,confirmed:false,manual:true,key:'manual:'+lim.manualWakeAt};
  if (!lim || (lim.model ?? null) !== (wait.model ?? null)) return {ready: true, confirmed: true, key: 'cleared:' + (wait.since || 0)};
  if (!lim.resetAt) return {ready: false, unknown: true};
  return lim.resetAt <= now ? {ready: true, resetAt: lim.resetAt, key: 'reset:' + lim.resetAt} : {ready: false, resetAt: lim.resetAt};
}

// Settings → "Restart held tasks when a limit resets" (auto, off by default): queue a resume for each
// waiting task whose reset has arrived, at most once per reset. Nothing while new starts are paused
// (held). Resumed tasks queue like any other task. Returns how many were queued.
export function resumeAfterResets(store, {auto = false, held = false, now = Date.now()} = {}) {
  if (!auto || held) return 0;
  const limits = store.providerLimits();
  let queued = 0;
  for (const w of store.limitWaits()) {
    if(w.wait.manualHold)continue;
    const status = waitStatus(w.wait, limits, now);
    if (!status.ready || w.wait.attempted === status.key) continue;
    if (store.autoResume(w.projectId, w.id, status.key)) queued++;
  }
  return queued;
}
