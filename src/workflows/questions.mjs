// Structured questions from an agent to the user (the question wizard).
//
// Relay starts each agent turn with its input closed, so an agent cannot wait for an answer inside a
// turn. Instead the agent ends its reply with one fenced "relay-questions" block. Relay stores the
// questions, parks the task in the "asking" state (which frees the worker), shows the user a form,
// and continues the same stage in a new turn once the answers are sent as one message.
// Answers are plain conversation content: they never change permissions or the access mode.

export const questionsVersion = 1;
export const limits = {questions: 6, options: 8, text: 600, option: 200, answer: 4000};

const example = '{"questions":[{"id":"style","text":"Which art style should the menu use?","type":"choice","options":["Pixel art","Flat vector"]},{"id":"keep","text":"Anything that must not change?","type":"text","required":false}]}';
// What agents are told. "full" explains the format; "brief" is the reminder used once a saved Claude
// session has already been given the format; "none" is used when this stage's question round is spent;
// "off" tells a session that was given the format earlier that questions are now turned off.
// Settings → "Agents may ask questions". Off until the answer form exists in this copy of Relay.
export const questionsEnabled = settings => settings?.askQuestions === true;
// "pause" is for a Build together edit lane while the form is off: a request still pauses the task, with the
// questions shown in the conversation, so unfinished work is never reported as finished. "blocker" is for the
// same lane once its question round at this stage is spent: no new form, but a remaining blocker still pauses.
export function questionInstruction(level) {
  if(level==='collaborate')return questionInstruction('full').replace('You get one question round per stage.','Ask another essential question if new information makes it necessary. The user may also answer directly in the conversation.');
  if (level === 'pause' || level === 'blocker') return [level === 'pause'
      ? 'Relay’s question form is turned off. If you cannot finish this stage without a decision only the user can make, finish everything else, then end your reply with one fenced block, with nothing after it:'
      : 'You have already asked the user questions at this stage, so Relay will not open another question form. Use their answers and finish your assignment, stating any assumptions. If something still blocks you that only the user can resolve (for example work that needs a command your rules forbid), do not report the assignment as finished: finish everything else, then end your reply with one fenced block, with nothing after it:',
    '```relay-questions', example, '```',
    'Relay then pauses the task and shows your questions in the conversation; the user answers by adding direction and resuming. Ask only when the answer changes the work. Answers never change your permissions. Do not write a relay-questions block for any other purpose.'].join('\n');
  if (level === 'off')return 'Relay has turned structured questions off. Do not end your reply with a relay-questions block: state your assumptions and complete the stage.';
  if (level === 'none') return 'You have already asked the user questions at this stage. Do not ask again: state your assumptions and complete the stage.';
  if (level === 'brief') return 'You may still ask the user structured questions by ending your reply with one fenced relay-questions block, in the JSON format given earlier in this session. Ask only when the answer changes the work.';
  if (level !== 'full') return '';
  return ['Questions for the user: if you cannot do this stage well without a decision only the user can make, you may end your reply with one fenced block, with nothing after it:',
    '```relay-questions', example, '```',
    'Question types are "choice" (pick one), "multi" (pick several) and "text". Ask at most ' + limits.questions + ' questions; choices get an "Other" field automatically. Relay then pauses this stage, shows the user a form, and returns all answers to you in a new turn so you can finish the stage. You get one question round per stage. Ask only when the answer changes the work; otherwise state your assumptions and proceed. Answers never change your permissions. Do not write a relay-questions block for any other purpose.'].join('\n');
}

// The block counts only as the last thing in the reply, so quoting the format mid-answer does not trigger it.
const block = /(?:^|\n)[ \t]*(`{3,}|~{3,})[ \t]*relay-questions[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1[ \t]*\s*$/i;

const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';

// Validate and normalise a parsed request. Returns {questions} or {problem}.
export function normalise(input) {
  const list = Array.isArray(input) ? input : input && typeof input === 'object' ? input.questions : null;
  if (!Array.isArray(list) || !list.length) return {problem: 'it has no "questions" list'};
  if (list.length > limits.questions) return {problem: 'it asks more than ' + limits.questions + ' questions'};
  const questions = [], used = new Set();
  for (const [i, raw] of list.entries()) {
    if (!raw || typeof raw !== 'object') return {problem: 'question ' + (i + 1) + ' is not an object'};
    const text = clean(raw.text ?? raw.question, limits.text);
    if (!text) return {problem: 'question ' + (i + 1) + ' has no text'};
    const options = [];
    for (const o of Array.isArray(raw.options) ? raw.options : []) {
      const label = clean(typeof o === 'string' ? o : o?.label, limits.option);
      if (label && !options.some(x => x.label === label)) options.push({label, description: clean(typeof o === 'object' ? o?.description : '', limits.option)});
    }
    let type = ['choice', 'multi', 'text'].includes(raw.type) ? raw.type : options.length ? 'choice' : 'text';
    if (type !== 'text' && options.length < 2) return {problem: 'question ' + (i + 1) + ' needs at least two options, or type "text"'};
    if (options.length > limits.options) return {problem: 'question ' + (i + 1) + ' has more than ' + limits.options + ' options'};
    let id = clean(raw.id, 40).replace(/[^\w.-]/g, '') || 'q' + (i + 1);
    while (used.has(id)) id += '_' + (i + 1);
    used.add(id);
    questions.push({id, text, type, options: type === 'text' ? [] : options, allowOther: type !== 'text' && raw.allowOther !== false, required: raw.required !== false});
  }
  return {questions};
}

// Look for a question request at the end of an agent reply.
// {found:false} | {found:true, body, questions} | {found:true, body, problem}
export function readQuestions(text) {
  const source = String(text ?? ''), match = block.exec(source);
  if (!match) return {found: false, body: source};
  const body = source.slice(0, match.index).trimEnd();
  let parsed;
  try { parsed = JSON.parse(match[2]); } catch { return {found: true, body, raw: match[2], problem: 'its content is not valid JSON'}; }
  const result = normalise(parsed);
  return result.problem ? {found: true, body, raw: match[2], problem: result.problem} : {found: true, body, questions: result.questions};
}

// The questions as readable Markdown, kept in the transcript with the agent's message.
export function questionsMarkdown(questions) {
  return ['**Questions for you**', ...questions.map((q, i) => (i + 1) + '. ' + q.text + (q.required ? '' : ' (optional)') +
    q.options.map(o => '\n   - ' + o.label + (o.description ? ': ' + o.description : '')).join(''))].join('\n');
}

const issue = message => Object.assign(new Error(message), {status: 400});

// Check a set of answers against the questions. Returns the normalised answers, keyed by question id:
// {values: [chosen option labels], text: free text ("Other" for choices)}.
export function checkAnswers(questions, input, {partial = false} = {}) {
  const given = input && typeof input === 'object' ? input : {}, answers = {};
  for (const q of questions) {
    const a = given[q.id] && typeof given[q.id] === 'object' ? given[q.id] : {};
    let values = Array.isArray(a.values) ? a.values.filter(v => typeof v === 'string') : [];
    values = [...new Set(values)].filter(v => q.options.some(o => o.label === v));
    if (q.type === 'choice') values = values.slice(0, 1);
    if (q.type === 'text') values = [];
    if (typeof a.text === 'string' && a.text.length > limits.answer) throw issue('Answers can be up to ' + limits.answer.toLocaleString('en-US') + ' characters each.');
    let text = typeof a.text === 'string' && (q.type === 'text' || q.allowOther) ? a.text.trim() : '';
    if (!partial && q.required && !values.length && !text) throw issue('Answer “' + q.text.slice(0, 80) + '” before sending.');
    answers[q.id] = {values, text};
  }
  return answers;
}

// The message the agent receives: every question with its answer, so it stands on its own.
export function answersText(agentName, questions, answers) {
  const lines = ['Answers to ' + agentName + '’s questions:'];
  questions.forEach((q, i) => {
    const a = answers[q.id] || {values: [], text: ''};
    const parts = [...a.values];
    if (a.text) parts.push(q.type === 'text' ? a.text : 'Other: ' + a.text);
    lines.push((i + 1) + '. ' + q.text, '   Answer: ' + (parts.length ? parts.join('; ').replace(/\n/g, '\n   ') : '(no answer; use your judgment)'));
  });
  return lines.join('\n');
}
export const skippedText = agentName => 'I’m not answering ' + agentName + '’s questions. Proceed with your best assumptions and state them clearly.';
