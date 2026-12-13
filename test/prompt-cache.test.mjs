import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, historyStart, historyBudget, messageLimit, promptLimit } from '../src/agents/agents.mjs';

const say = (author, text) => ({ author, state: 'done', text });
const common = n => '\n' + 'x'.repeat(n);
// Length of the identical start shared by two strings.
const shared = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
const extras = over => ({ decisions: [{ status: 'accepted', text: 'Use tabs.' }], notes: 'Project notes.', goal: 'Build the thing', ...over });

test('consecutive turns share everything up to the new message', () => {
  const history = [say('user', 'Build the thing'), say('codex', 'Plan' + common(3000)), say('claude', 'Done' + common(3000))];
  const first = buildPrompt('codex', history, true, true, 'collaborate', 'Review it.', extras({ evidence: { files: ['a.js'], checks: [] } }));
  const next = buildPrompt('codex', [...history, say('codex', 'Review' + common(2000))], true, false, 'collaborate', 'Fix it.', extras({ directions: ['also do B'] }));
  const end = first.indexOf('Your instructions for this turn. ');
  assert.ok(end > 6000);
  // The shared start covers the head and the whole earlier conversation; only the new message and the turn's instructions differ.
  assert.ok(shared(first, next) >= first.lastIndexOf('\n', end - 2), shared(first, next) + ' < ' + end);
  // Turn-specific parts come after the conversation, and the instructions are still present.
  assert.ok(next.indexOf('Conversation in chronological order') < next.indexOf('Fix it.'));
  assert.ok(next.includes('also do B') && next.includes('Use tabs.') && next.includes('Project notes.'));
  assert.ok(next.includes('This turn is read-only.') && first.includes('Make project changes only when requested'));
});

test('a long history drops whole old messages in fixed steps, so the cut point holds across turns', () => {
  const history = [say('user', 'Start')];
  for (let i = 0; i < 40; i++) history.push(say(i % 2 ? 'claude' : 'codex', 'Message ' + i + common(4000)));
  const prompts = [];
  for (let i = 0; i < 6; i++) {
    history.push(say(i % 2 ? 'claude' : 'codex', 'New ' + i + common(1500)));
    prompts.push(buildPrompt('codex', history, true, true, 'collaborate', 'Go.', {}));
  }
  const starts = prompts.map(p => /\[(\d+) earlier messages omitted\]/.exec(p)?.[1]);
  assert.ok(starts.every(Boolean), 'history was cut');
  // Most consecutive pairs keep the same cut, so their prompts share the whole kept history.
  let same = 0;
  for (let i = 1; i < prompts.length; i++) if (starts[i] === starts[i - 1]) {
    same++;
    assert.ok(shared(prompts[i - 1], prompts[i]) > 40000);
  }
  assert.ok(same >= 4, starts.join(','));
  for (const p of prompts) assert.ok(p.length < 100000, String(p.length));
  // The earlier messages are never cut mid-way: each kept message appears whole.
  assert.ok(!prompts.at(-1).includes('middle of this message omitted'));
});

test('the latest request survives the cut, and a huge reply is capped on its own', () => {
  const history = [say('user', 'Keep this constraint.')];
  for (let i = 0; i < 30; i++) history.push(say('codex', 'Long ' + i + common(5000)));
  const text = buildPrompt('claude', history, true, false, 'collaborate', 'Go.', {});
  assert.ok(text.includes('Keep this constraint.'));
  assert.ok(text.indexOf('Keep this constraint.') > text.indexOf('Your instructions for this turn.'));
  const big = buildPrompt('claude', [say('user', 'Hi'), say('codex', 'y'.repeat(200000))], true, false);
  assert.ok(big.includes('middle of this message omitted') && big.length < messageLimit + 5000, String(big.length));
});

test('historyStart keeps everything under budget and moves only in whole steps', () => {
  assert.equal(historyStart([10, 10, 10], 100, 25), 0);
  const sizes = Array(50).fill(1000);
  const start = historyStart(sizes, historyBudget, historyBudget / 4);
  assert.ok(sizes.slice(start).reduce((a, b) => a + b, 0) <= historyBudget);
  // Adding a small message does not move the cut until a whole step is used up.
  assert.equal(historyStart([...sizes, 1000], historyBudget, historyBudget / 4), start);
});

// Codex's reproduction: follow-ups use most of the room, and the latest handoff is a long implementation reply.
test('the latest handoff is kept, shortened, when follow-ups leave little room', () => {
  const history = [say('user', 'Build the thing'), say('codex', 'Plan' + common(8000)), say('claude', 'HANDOFF-START' + common(23000) + 'HANDOFF-END')];
  const directions = ['a', 'b', 'c'].map(k => k + 'z'.repeat(21000));
  const text = buildPrompt('codex', history, true, true, 'collaborate', 'Review it.', extras({ directions }));
  assert.ok(text.length <= promptLimit, String(text.length));
  assert.ok(text.includes('HANDOFF-START') && text.includes('HANDOFF-END'), 'latest handoff kept');
  assert.ok(text.indexOf('HANDOFF-START') < text.indexOf('Your instructions for this turn.'));
  for (const d of directions) assert.ok(text.includes(d));
});

test('restoring a dropped latest request stays within the prompt limit', () => {
  const history = [say('user', 'REQ' + 'r'.repeat(20000))];
  for (let i = 0; i < 30; i++) history.push(say(i % 2 ? 'claude' : 'codex', 'Long ' + i + common(5000)));
  const text = buildPrompt('codex', history, true, true, 'collaborate', 'Go.', extras({ directions: ['d'.repeat(15000)] }));
  assert.ok(text.length <= promptLimit, String(text.length));
  assert.ok(text.includes('REQ' + 'r'.repeat(20000)), 'request kept whole');
  assert.ok(text.includes('Long 29'), 'latest reply kept');
  // Many escaped characters in the dropped handoff still fit.
  const lines = [say('user', 'go'), say('codex', 'L\n'.repeat(30000)), say('user', 'u'.repeat(60000))];
  const escaped = buildPrompt('claude', lines, true, true, 'collaborate', 'Go.', extras({ directions: ['e'.repeat(8000)] }));
  assert.ok(escaped.length <= promptLimit, String(escaped.length));
});

// Codex's reproduction: four long added messages plus a long latest request overflowed the limit and dropped the handoff.
test('long added messages are shortened so the handoff and the limit both hold', () => {
  const history = [say('user', 'Build the thing'), say('codex', 'Plan' + common(8000)),
    say('claude', 'HANDOFF-START' + common(23000) + 'HANDOFF-END'), say('user', 'REQ-' + 'q'.repeat(24000))];
  const directions = ['a', 'b', 'c', 'NEWEST'].map(k => k + 'z'.repeat(21000));
  const text = buildPrompt('codex', history, true, true, 'collaborate', 'Review it.', extras({ directions }));
  assert.ok(text.length <= promptLimit, String(text.length));
  assert.ok(text.includes('HANDOFF-START'), 'latest handoff kept');
  assert.ok(text.includes('REQ-' + 'q'.repeat(24000)), 'latest request kept whole');
  assert.ok(text.includes('- ' + directions.at(-1)), 'newest added message kept whole');
  assert.ok(text.includes('- (shortened) a'), 'older added messages are visibly shortened');
});

test('the limit, the handoff and the newest added message hold across follow-up counts and sizes', () => {
  for (const count of [1, 2, 4, 8, 20]) for (const length of [500, 8000, 21000]) {
    const history = [say('user', 'Start'), say('claude', 'HANDOFF' + common(23000)), say('user', 'REQ' + 'q'.repeat(20000))];
    const directions = Array.from({ length: count }, (_, i) => 'D' + i + ':' + 'z'.repeat(length));
    const text = buildPrompt('codex', history, true, true, 'collaborate', 'Go.', extras({ directions }));
    const label = count + 'x' + length + ': ';
    assert.ok(text.length <= promptLimit, label + text.length);
    assert.ok(text.includes('HANDOFF'), label + 'handoff');
    assert.ok(text.includes('- ' + directions.at(-1)), label + 'newest');
    assert.ok(text.includes('Messages the user added to this task'), label + 'header');
  }
});

test('escape-heavy handoffs retain both ends within the serialized prompt budget', () => {
  for (const fill of ['\\', '"', '\u0000', '\n\t\\"']) {
    const request = 'REQ-' + 'q'.repeat(23996);
    const history = [say('user', 'Build the thing'), say('codex', 'Plan' + common(8000)),
      say('claude', 'HANDOFF-START' + fill.repeat(23000) + 'HANDOFF-END'), say('user', request)];
    const directions = ['a', 'b', 'c', 'NEWEST'].map(k => k + 'z'.repeat(21000));
    const text = buildPrompt('codex', history, true, true, 'collaborate', 'Review it.', extras({ directions }));
    const label = JSON.stringify(fill);
    assert.ok(text.length <= promptLimit, label + ': ' + text.length);
    const line = text.split('\n').find(line => line.startsWith('{') && line.includes('HANDOFF-START'));
    assert.ok(line, label + ': latest handoff kept');
    const reply = JSON.parse(line);
    assert.equal(reply.author, 'claude');
    assert.ok(reply.text.startsWith('HANDOFF-START'), label + ': start kept');
    assert.ok(reply.text.endsWith('HANDOFF-END'), label + ': end kept');
    assert.ok(reply.text.includes('middle of this message omitted'), label + ': shortening marked');
    assert.ok(text.includes(request), label + ': request kept whole');
    assert.ok(text.includes('- ' + directions.at(-1)), label + ': newest direction kept whole');
  }
});

// Codex's reproduction: an escape-heavy handoff was dropped although about 4,200 characters were free,
// because subtracting the escaped overflow from the text limit overshot to nothing.
test('an escape-heavy handoff keeps the longest excerpt that fits', () => {
  const history = [say('user', 'Build the thing'), say('codex', 'Plan' + common(8000)),
    say('claude', 'HANDOFF-START' + String.fromCharCode(92).repeat(23000) + 'HANDOFF-END'), say('user', 'REQ-' + 'q'.repeat(24000))];
  const directions = ['a', 'b', 'c', 'NEWEST'].map(k => k + 'z'.repeat(21000));
  const text = buildPrompt('codex', history, true, true, 'collaborate', 'Review it.', extras({ directions }));
  assert.ok(text.length <= promptLimit, String(text.length));
  assert.ok(text.includes('HANDOFF-START') && text.includes('HANDOFF-END'), 'both handoff markers kept');
});
