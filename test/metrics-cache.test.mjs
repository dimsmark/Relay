import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meter, estimate } from '../src/core/metrics.mjs';

const recorded = readFileSync(new URL('./fixtures/codex-subagent.jsonl', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).map(JSON.parse).find(e => e.type === 'turn.completed');

test('Codex recorded usage keeps total input in disjoint billing categories', () => {
  const baseline = meter('codex', recorded);
  assert.equal(baseline.input, 19554);
  assert.equal(baseline.read, 19328);
  assert.equal(baseline.write, 0);
  // Synthetic writes test our inclusive-input assumption, not provider semantics.
  // The recording itself has zero writes.
  const event = {...recorded, usage: {...recorded.usage, cache_write_input_tokens: 12000}};
  const usage = meter('codex', event);
  assert.equal(usage.input, 7554);
  assert.equal(usage.write, 12000);
  assert.equal(usage.input + usage.read + usage.write, event.usage.input_tokens);
  const rates = {input: 2, read: .2, write: 2.5, output: 10};
  assert.equal(estimate(usage, rates), (7554 * 2 + 19328 * .2 + 12000 * 2.5 + 179 * 10) / 1e6);
});

test('Codex missing or invalid write counts remain compatible and nonnegative', () => {
  for (const write of [undefined, null, -1, NaN, Infinity, '100']) {
    const usage = meter('codex', {type: 'turn.completed', usage: {
      input_tokens: 100, cached_input_tokens: 80, cache_write_input_tokens: write, output_tokens: 12,
    }});
    assert.equal(usage.input, 20);
    assert.equal(usage.write, 0);
  }
  assert.equal(meter('codex', {type: 'turn.completed', usage: {
    input_tokens: 1, cached_input_tokens: 2, cache_write_input_tokens: 3,
  }}).input, 0);
});
