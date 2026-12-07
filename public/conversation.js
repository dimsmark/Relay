import {routes} from './routes.js';

// A column contains the agent's actual output and the requests relevant to that agent.
export function messageAgents(message, byId) {
  if (message.author === 'codex' || message.author === 'claude') return [message.author];
  if (message.author === 'user') {
    const receiver = byId.get(message.receipt)?.author;
    if (receiver === 'codex' || receiver === 'claude') return [receiver];
    if (message.mode === 'continued') return ['claude'];
    const agents = new Set(routes[message.mode]?.stages.map(stage => stage.agent));
    if (agents.size === 1) return [...agents];
  }
  return ['codex','claude'];
}

// Only link successive agent turns observed in the same task.
export function handoffs(messages) {
  const previous = new Map(), links = new Map();
  for (const m of messages) {
    if (m.task == null || !['codex','claude'].includes(m.author)) continue;
    const from = previous.get(m.task);
    if (from?.state === 'done' && from.author !== m.author) links.set(m.id,from);
    previous.set(m.task,m);
  }
  return links;
}

// Conversation layout. "auto" shows side-by-side columns only on wide screens with enough height for
// the messages (a short message area reads better as one list); an explicit "split" asks for columns
// whenever they can still be read (narrow windows and high zoom fall back to one timeline); "timeline"
// always shows one list; "bubbles" is that one list drawn as a chat, with Codex on the left, Claude on
// the right and the user's own messages in the middle. The height is the message area's own, which does not change with the layout,
// so the choice cannot flip back and forth.
export const viewChoices = ['auto', 'timeline', 'split', 'bubbles'];
export const densityChoices = ['comfortable', 'compact'];
export const splitMinimum = {auto: {pane: 850, window: 960, height: 360}, split: {pane: 560, window: 600, height: 0}};
export function chooseLayout(choice, paneWidth, windowWidth, paneHeight = Infinity) {
  const want = viewChoices.includes(choice) ? choice : 'auto';
  if (want === 'timeline' || want === 'bubbles') return {split: false, fallback: false};
  const min = splitMinimum[want];
  const fits = paneWidth >= min.pane && windowWidth >= min.window && !(paneHeight < min.height);
  return {split: fits, fallback: want === 'split' && !fits};
}

// A message that belongs to several columns is shown in full once, in the column of the agent
// that acts on it first; the other columns get a one-line pointer to it.
export function placement(message, byId) {
  const agents = messageAgents(message, byId);
  if (agents.length < 2) return {primary: agents[0], pointers: []};
  const first = routes[message.mode]?.stages.find(stage => agents.includes(stage.agent))?.agent;
  const primary = first || agents[0];
  return {primary, pointers: agents.filter(agent => agent !== primary)};
}

// Which side of the chat-bubble view a message sits on. Agents other than Claude Code go left.
export function bubbleSide(author) {
  if (author === 'user') return 'middle';
  return author === 'claude' ? 'right' : 'left';
}
