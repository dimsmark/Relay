// Phone alerts through ntfy (https://ntfy.sh or a self-hosted ntfy server). The phone runs the ntfy app
// and subscribes to the same topic, so alerts arrive even when Relay isn't open on it. Off until the
// user sets a topic in Settings. Task titles are only included if the user turns that on.

export const alertEvents = ['done', 'error', 'blocked', 'limit'];
const defaults = {server: 'https://ntfy.sh', topic: '', details: false, on: {done: true, error: true, blocked: true, limit: true}};

export function alertSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {...defaults, ...v, on: {...defaults.on, ...(v.on || {})}};
}

// Validate what the user typed in Settings.
export function checkAlertSettings(input) {
  const bad = message => Object.assign(new Error(message), {status: 400});
  const v = alertSettings(input);
  const topic = String(v.topic || '').trim();
  if (topic && !/^[A-Za-z0-9_-]{6,64}$/.test(topic)) throw bad('The alert topic must be 6–64 letters, numbers, dashes or underscores.');
  let server = String(v.server || defaults.server).trim().replace(/\/+$/, '');
  let url;
  try { url = new URL(server); } catch { throw bad('Enter the full address of the ntfy server, such as https://ntfy.sh.'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw bad('Enter the full address of the ntfy server, such as https://ntfy.sh.');
  server = url.origin + url.pathname.replace(/\/+$/, '');
  return {server, topic, details: v.details === true, on: Object.fromEntries(alertEvents.map(e => [e, v.on[e] !== false]))};
}

const headerSafe = text => String(text).replace(/[^\x20-\x7e]/g, '').slice(0, 200);

export async function sendAlert(settings, {event, title, body, click, tags = []}) {
  const s = alertSettings(settings);
  if (!s.topic) return false;
  if (event && s.on[event] === false) return false;
  const headers = {'Title': headerSafe(title), 'Tags': tags.join(','), 'Priority': event === 'done' ? '3' : '4'};
  if (click) headers.Click = click;
  const res = await fetch(s.server + '/' + encodeURIComponent(s.topic), {method: 'POST', headers, body: Buffer.from(String(body).slice(0, 1000), 'utf8'), signal: AbortSignal.timeout(10000)});
  if (!res.ok) throw new Error('The alert service answered ' + res.status + '.');
  return true;
}

// What an alert says for each way a task can end.
export function alertFor(event, {project, session, detail, details, agent, stage}) {
  const name = details && session ? '“' + session + '”' : 'A task';
  const where = details && project ? ' in ' + project : '';
  const text = {
    done: [name + ' finished' + where + '.', 'Relay: task finished', ['white_check_mark']],
    error: [name + ' failed' + where + '. Open Relay to retry or switch agent.', 'Relay: task failed', ['x']],
    blocked: [name + ' is blocked' + where + ': verification still asks for changes. It needs your decision.', 'Relay: needs your decision', ['warning']],
    asking: [name + ' has questions for you' + where + '. Open Relay to answer them; the task continues once you do.', 'Relay: questions for you', ['question']],
    limit: [(detail || 'A spending limit was reached.') + (details && session ? ' (' + session + ')' : ''), 'Relay: spending limit', ['moneybag']],
  }[event];
  // Questions use the "needs my decision" switch in Settings.
  const context=[agent,stage].filter(Boolean).join(' · ');
  const extra=details&&detail&&event!=='limit'?' '+String(detail).slice(0,240):'';
  return {event: event === 'asking' ? 'blocked' : event, body: (context?context+': ':'')+text[0]+extra,
    title: details&&project?text[1]+' · '+project:text[1], tags: text[2]};
}
