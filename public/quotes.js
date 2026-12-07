// Quoted replies: exact passages the user selected in the conversation, carried with the next message.
// Pure helpers shared by the browser and the tests.

export const quoteLimits = {count: 4, text: 2000};

// A quote keeps the selected text exactly (only outer blank lines are trimmed) and where it came from.
export function makeQuote({text, message, author, stage}) {
  const exact = String(text ?? '').replace(/^\s*\n|\n\s*$/g, '').replace(/\s+$/, '');
  if (!exact.trim()) return null;
  return {text: exact.slice(0, quoteLimits.text), cut: exact.length > quoteLimits.text,
    message: Number.isSafeInteger(message) ? message : null, author: String(author || ''), stage: String(stage || '')};
}

// Add a quote to the composer's list: the same passage from the same message is not added twice,
// and the oldest quote drops off past the limit. Returns a new list.
export function addQuote(list, quote) {
  if (!quote) return list.slice();
  const rest = list.filter(q => !(q.message === quote.message && q.text === quote.text));
  return [...rest, quote].slice(-quoteLimits.count);
}

// Read a stored list defensively (localStorage can hold anything).
export function readQuotes(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list.map(q => q && makeQuote(q)).filter(Boolean).slice(-quoteLimits.count) : [];
  } catch { return []; }
}

// The text agents receive ahead of the user's message: each quote as a Markdown block quote with
// its source, so the reply stands on its own in the transcript and in the agent's history.
export function quoteText(list, name = a => a) {
  if (!list?.length) return '';
  return list.map(q => {
    const source = [q.author ? name(q.author) : '', q.stage, q.message != null ? 'message #' + q.message : ''].filter(Boolean).join(' · ');
    const body = q.text.split(/\r?\n/).map(line => line ? '> ' + line : '>').join('\n');
    return body + (q.cut ? '\n> …' : '') + (source ? '\n— ' + source : '');
  }).join('\n\n') + '\n\n';
}
