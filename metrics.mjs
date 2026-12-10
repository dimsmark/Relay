const count = n => Number.isFinite(n) && n >= 0 ? n : 0;
export function meter(agent, event) {
  if (agent === 'codex' && event.type === 'turn.completed' && event.usage) {
    const u = event.usage;
    const read = count(u.cached_input_tokens);
    const write = count(u.cache_write_input_tokens);
    // Assume cache writes are included in input_tokens, like cached reads, to
    // keep billing categories disjoint. Recorded CLI samples have zero writes;
    // verify this assumption against a real nonzero-write event. Older CLIs
    // omit the write field.
    return {input: Math.max(0, count(u.input_tokens) - read - write), read, write, output: count(u.output_tokens), cost: null, model: event.model || null};
  }
  if (agent === 'claude' && event.type === 'result') {
    const models = Object.entries(event.modelUsage || {});
    const usage = event.usage;
    if (!models.length && !usage && !Number.isFinite(event.total_cost_usd)) return null;
    const sum = key => models.reduce((total, [,v]) => total + count(v[key]), 0);
    const hasTokens = Boolean(models.length || usage);
    return {input: hasTokens ? (models.length ? sum('inputTokens') : count(usage.input_tokens)) : null,
      read: hasTokens ? (models.length ? sum('cacheReadInputTokens') : count(usage.cache_read_input_tokens)) : null,
      write: hasTokens ? (models.length ? sum('cacheCreationInputTokens') : count(usage.cache_creation_input_tokens)) : null,
      output: hasTokens ? (models.length ? sum('outputTokens') : count(usage.output_tokens)) : null,
      cost: Number.isFinite(event.total_cost_usd) ? event.total_cost_usd : null, model: models.map(([name]) => name).join(', ') || null};
  }
  return null;
}
export function estimate(usage, rates) {
  if (!usage || !rates || usage.input == null) return null;
  return ['input','read','write','output'].reduce((sum,key) => sum + usage[key] * rates[key] / 1e6, 0);
}
