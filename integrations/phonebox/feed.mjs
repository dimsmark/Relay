// The status Relay pushes to PhoneBox (its webhook API, key "relay-studio"). PhoneBox keeps the last value in its
// data.json and hands it to the phone, where the Relay Studio page draws it (relay-studio.html) and a built-in
// "Pushed value" widget lists it.
//
// Built field by field from the studio widget's own state (studio-widget.mjs), which is already limited to names of
// projects, agents, stages, timing and counts. This is narrower still: no project names, no task ids, no model names.
// Every string is either fixed text below or a stage/workflow name from Relay's own workflows (routes.js), never text
// that came from a request, a conversation, a file or a command.
import {routes, agentsMeta} from '../../public/routes.js';
import {sleeping} from '../../public/studio-limits.js';

export const PUSH_KEY = 'relay-studio';
export const FEED_VERSION = 1;
// A value older than this is gone from PhoneBox, so a stopped Relay can't leave "working" on the phone for long.
export const TTL_SECONDS = 150;
const IDS = ['claude', 'codex'];
const STATUS = new Set(['done', 'running', 'waiting']);
const STAGE_NAMES = new Set(Object.values(routes).flatMap(r => (r.stages || []).map(s => s.stage)));
const stageText = s => STAGE_NAMES.has(s) ? s : 'Working';
const count = n => Math.max(0, Math.min(999, Math.floor(Number(n) || 0)));
const time = n => Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : null;
const name = id => agentsMeta[id]?.name || id;

// Which agents a running task keeps busy: one, or both during Build together's two-lane stages.
function workers(row) {
  const stage = routes[row.mode]?.stages?.[row.step];
  const list = Array.isArray(stage?.parallel) ? stage.parallel : [row.agent];
  return list.filter(a => IDS.includes(a));
}

function minutes(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 1 ? 'just started' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}

// state: the studio widget's state() result. Returns the PhoneBox payload.
export function phoneboxStatus(state, now = Date.now()) {
  if (!state) return offlineStatus(now);
  const running = Array.isArray(state.running) ? state.running : [];
  const agents = {};
  for (const id of IDS) {
    const online = !!state.agents?.[id];
    const limit = state.limits?.[id];
    const limited = !!limit && sleeping(limit, now, state.models?.[id] || '');
    agents[id] = {online, working: false, stage: null, since: null, tasks: 0, helpers: 0, stopping: false,
      limited, resetAt: limited ? time(limit.resetAt) : null};
  }
  // The most recently started task an agent works on gives its stage and timer.
  const latest = {};
  for (const row of running) {
    for (const id of workers(row)) {
      const a = agents[id];
      a.tasks++;
      if (id === row.agent) a.helpers += count(row.helpers);
      if (!latest[id] || (row.started || 0) > (latest[id].started || 0)) latest[id] = row;
    }
  }
  for (const id of IDS) {
    const row = latest[id], a = agents[id];
    a.tasks = count(a.tasks); a.helpers = count(a.helpers);
    if (!row || !a.online) continue;
    a.working = true;
    a.stage = stageText(String(row.stage || ''));
    a.since = time(row.stepStarted) || time(row.started);
    a.stopping = !!row.stopping;
  }
  const active = state.active && routes[state.active.mode] ? state.active : null;
  const stages = (Array.isArray(state.stages) ? state.stages : []).slice(0, 12)
    .filter(s => ['claude', 'codex', 'relay'].includes(s?.agent) && STATUS.has(s?.status))
    .map(s => ({agent: s.agent, stage: stageText(String(s.stage || '')), status: s.status}));
  const relay = {v: FEED_VERSION, online: true, sent: now, agents,
    workflow: active ? routes[active.mode].label : null, stages: active ? stages : [],
    running: count(running.length), waiting: count(Array.isArray(state.waiting) ? state.waiting.length : state.waiting),
    attention: count(state.attention), asking: count(state.asking)};
  return {...summary(relay), relay, ttl: TTL_SECONDS};
}

export function offlineStatus(now = Date.now()) {
  const relay = {v: FEED_VERSION, online: false, sent: now};
  return {title: 'Relay', value: 'Relay offline', sub: 'Start Relay on the PC', level: 'error', items: [], relay, ttl: TTL_SECONDS};
}

// The fields PhoneBox's own "Pushed value" widget shows (value, sub, level, items).
function summary(relay) {
  const busy = IDS.filter(id => relay.agents[id].working);
  const value = busy.length === 2 ? 'Both working' : busy.length ? name(busy[0]) + ' working' : 'Idle';
  const needs = relay.attention + relay.asking;
  const parts = [];
  if (relay.running) parts.push(relay.running + ' running');
  if (relay.waiting) parts.push(relay.waiting + ' waiting');
  if (needs) parts.push(needs + ' need' + (needs === 1 ? 's' : '') + ' you');
  const items = IDS.map(id => {
    const a = relay.agents[id];
    const text = !a.online ? 'Offline' : a.limited ? 'Usage limit' : a.working
      ? a.stage + (a.since ? ' · ' + minutes(relay.sent - a.since) : '') + (a.helpers ? ' · ' + a.helpers + ' helper' + (a.helpers === 1 ? '' : 's') : '')
      : 'Idle';
    return {label: name(id), value: text, level: !a.online ? 'error' : a.limited ? 'warn' : a.working ? 'info' : 'ok'};
  });
  return {title: 'Relay', value, sub: parts.join(' · ') || 'Nothing running', level: needs ? 'warn' : busy.length ? 'info' : 'ok', items};
}

// What counts as a change worth pushing: everything except the send time.
export const changeKey = payload => JSON.stringify({...payload, relay: {...payload.relay, sent: 0}});
