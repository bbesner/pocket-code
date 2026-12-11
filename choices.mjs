// Reply suggestions ("choice cards"): when a turn ends by asking the user to pick a next step, the agent
// lists the picks in a fenced `choices` block as the very last thing in its reply. Pocket strips that block
// from the text and shows the picks as buttons; tapping one sends it as the next message.
// Only a block at the very end of a reply counts, so an example of the format shown mid-reply stays text;
// the one exception is a sources list after the block (1.105.1), which stays in the text.
// An option ending in "(Recommended)" is the agent's pick: the marker is stripped from the reply text and
// shown as a tag on that button instead (1.17).

// The Complete card (1.111): the other way a reply can end. When the work the user asked for is finished and
// nothing is left, the agent ends its reply with a fenced `done` block holding one line that states the outcome.
// Pocket strips the block and shows a Complete card under the reply; a tap closes the conversation (marks it
// reviewed, releases its process, closes its tab). The card is a claim by the agent, so Pocket checks it: a
// reply that also offers choices, or whose closing paragraph asks something, gets no card (see textBlocks).
export const DONE_INSTRUCTIONS = [
  'When the whole request is fulfilled and checked, including a self-contained question you have fully answered, end with a fenced `done` block containing one outcome line under 100 characters. The user can tap this green Complete card to close the conversation.',
  'Complete requires that nothing failed or was skipped and there is no useful next decision, missing input, scheduled follow-up, running job or outstanding verification. If work is waiting and the user has nothing to decide, report what is pending and when it resumes.',
  'Never add it to a reply that has a `choices` block, asks for input, or offers another step.',
].join(' ');

// Pocket's cards before the engine's own question tool (after 1.161.0). The cards are read from the reply text, so they
// look and work the same on every engine and in every mode; a native question tool does not (Codex has one only in
// Plan first, Claude's holds four questions). A skill that named a tool per engine left a normal Codex chat with a
// text table and reply buttons where a form was meant (the Ultra Motion intake, 2026-12-11). The native tool keeps
// the two things the cards cannot do: an answer in the middle of a turn, and several answers to one question.
export const PREFER_CARDS = 'These cards work the same on every model and in every mode, so use them in place of your own question tool (AskUserQuestion, request_user_input or the like), including when a skill or playbook names that tool. Keep your own question tool for the two things a card cannot do: getting an answer you need before you can carry on in the same turn, and a question that takes several answers at once.';

export const CHOICE_INSTRUCTIONS = [
  'Before finishing each user-facing turn in Pocket Code, decide what the user can do next. Continue work you can already do within the request.',
  'If you recommend a concrete next action or the user can choose how to proceed, present that decision as buttons, even when the request was for advice and your prose already names the next step.',
  'Every question you put to the user must arrive as a card; never leave a question only in your prose.',
  'For one decision, ask a short question and end with a fenced `choices` block listing 2 to 4 distinct, actionable replies, one per line in the user’s voice, under 60 characters each. Put your recommendation first and suffix it with (Recommended). Mark at most one. A meaningful option to defer is fine. Do not invent further work to fill a menu.',
  'For two or more questions, end with a fenced `questions` block instead: each question on its own line, followed by its 2 to 4 answers as lines starting with "- ", under 60 characters each, your recommended answer suffixed with (Recommended). A question only the user’s own words can answer (a name, an amount, an address) has no answer lines. At most 6 questions. Do not repeat the questions in your prose; Pocket shows them as a form with a box for the user’s own answer to each.',
  'Only when the one thing you need is a value you cannot offer answers for, end with a fenced `question` block containing just that question.',
  PREFER_CARDS,
  'Put any sources list above the question. Put exactly one applicable card last. Respect an explicit request for exact output.',
  DONE_INSTRUCTIONS,
].join(' ');

// Its body never spans another fence either (1.124.2): an example shown mid-reply in a reply that ends with a code
// block was read as one block running to that last fence, and every line after the example became a button.
const FENCE = /\n?[ \t]*```choices[ \t]*\n((?:(?!```)[\s\S])*?)\n[ \t]*```[ \t]*\s*$/;
const ANY_FENCE = /\n?[ \t]*```choices[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$)/g;
// The done block may be empty (a card with no outcome line). Its body never spans another fence, so a done block
// written above a choices block is not read as one long block ending at the choices' closing fence.
const DONE_FENCE = /\n?[ \t]*```done[ \t]*\n(?:((?:(?!```)[\s\S])*?)\n)?[ \t]*```[ \t]*\s*$/;
const DONE_ANY = /\n?[ \t]*```done[ \t]*\n(?:([\s\S]*?)\n)?[ \t]*```[ \t]*(?=\n|$)/g;
const MAX_DONE = 140;
const RECOMMENDED = /\s*(?:[-–—:]\s*)?[(\[]\s*recommended\s*[)\]]\s*$/i;
const MAX_OPTIONS = 5, MAX_LEN = 120;

// A web-search tool tells the agent to end with a "Sources:" list, which pushes the block off the end (1.105.1).
// That tail, and only that, may follow the block: a Sources/References heading, then list items that each
// carry a link. It stays in the reply text, above the buttons.
const SOURCES_HEAD = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:sources?|references?)\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
const SOURCE_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+.*(?:\]\([^)\s]+\)|https?:\/\/\S+)/;
function sourcesTail(tail) {
  const lines = tail.split('\n').map(l => l.trimEnd()).filter(l => l.trim());
  return lines.length >= 2 && SOURCES_HEAD.test(lines[0]) && lines.slice(1).every(l => SOURCE_ITEM.test(l));
}

// The block the reply ends with: at the very end, or followed only by a sources list.
// -> { block, before, after } or null
function trailingBlock(s, end = FENCE, any = ANY_FENCE) {
  const m = s.match(end);
  if (m) return { block: m[1] || '', before: s.slice(0, m.index), after: '' };
  const last = [...s.matchAll(any)].pop();
  if (!last) return null;
  const after = s.slice(last.index + last[0].length);
  const courtesy = end === FENCE && /^let me know[.!]?$/i.test(after.trim()) &&
    s.slice(0, last.index).trimEnd().endsWith('?');
  return (sourcesTail(after) || courtesy) ? { block: last[1] || '', before: s.slice(0, last.index), after: after.trim() } : null;
}

// -> { text, options, recommended } ; options is null when the text has no trailing choices block;
// recommended is the index of the option the agent marked "(Recommended)", or null.
export function splitChoices(text) {
  const s = String(text ?? '');
  const t = trailingBlock(s);
  if (!t) return { text: s, options: null, recommended: null };
  const seen = new Set(), options = [];
  let recommended = null;
  for (const raw of t.block.split('\n')) {
    let o = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^["“]|["”]$/g, '').trim();
    const rec = RECOMMENDED.test(o);
    if (rec) o = o.replace(RECOMMENDED, '').replace(/^["“]|["”]$/g, '').trim();
    o = o.slice(0, MAX_LEN);
    if (!o || seen.has(o.toLowerCase())) continue;
    seen.add(o.toLowerCase()); options.push(o);
    if (rec && recommended === null) recommended = options.length - 1;   // the first marked option wins
    if (options.length === MAX_OPTIONS) break;
  }
  const before = t.before.replace(/\s+$/, '');
  return { text: t.after ? (before ? `${before}\n\n${t.after}` : t.after) : before, options: options.length ? options : null, recommended };
}

// 1.158.0 (the owner: "it should never be a question somewhere in the text of the turn with just a plain text box").
// A reply that ends with several questions lists them in a fenced `questions` block: a line per question, each
// followed by its answers as "- " lines, the agent's pick marked "(Recommended)". A question with no answer lines
// takes the user's own words. Pocket shows the block as a card that opens one form for all of them.
const Q_FENCE = /\n?[ \t]*```questions[ \t]*\n((?:(?!```)[\s\S])*?)\n[ \t]*```[ \t]*\s*$/;
const Q_ANY = /\n?[ \t]*```questions[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?=\n|$)/g;
const MAX_QUESTIONS = 6, MAX_QUESTION = 300, ANSWER_LINE = /^\s*(?:[-*•]|[a-d][.)])\s+/i;
// -> [{ question, options, rec? }] ; an empty list when the block holds no question.
export function parseQuestions(block) {
  const items = [];
  for (const raw of String(block ?? '').split('\n')) {
    if (!raw.trim()) continue;
    if (ANSWER_LINE.test(raw)) {
      const q = items.at(-1); if (!q || q.options.length >= MAX_OPTIONS) continue;
      let o = raw.replace(ANSWER_LINE, '').replace(/^["“]|["”]$/g, '').trim();
      const rec = RECOMMENDED.test(o);
      if (rec) o = o.replace(RECOMMENDED, '').replace(/^["“]|["”]$/g, '').trim();
      o = o.slice(0, MAX_LEN);
      if (!o || q.options.some(x => x.toLowerCase() === o.toLowerCase())) continue;
      q.options.push(o);
      if (rec && !Number.isInteger(q.rec)) q.rec = q.options.length - 1;
      continue;
    }
    const question = raw.replace(/^\s*(?:\d+[.)]|q\d*[:.)])\s*/i, '').replace(/^\*\*(.+)\*\*$/, '$1').trim().slice(0, MAX_QUESTION);
    if (!question) continue;
    if (items.length === MAX_QUESTIONS) break;
    items.push({ question, options: [] });
  }
  // A single answer is no choice: that question takes the user's own words.
  return items.map(q => q.options.length >= 2 ? q : { question: q.question, options: [] });
}
// -> { text, items } ; items is null when the text has no trailing questions block (or the block holds none).
export function splitQuestions(text) {
  const s = String(text ?? '');
  const t = trailingBlock(s, Q_FENCE, Q_ANY);
  const items = t ? parseQuestions(t.block) : [];
  if (!items.length) return { text: s, items: null };
  const before = t.before.replace(/\s+$/, '');
  return { text: t.after ? (before ? `${before}\n\n${t.after}` : t.after) : before, items };
}

// -> { text, done } ; done is the outcome line ('' when the block is empty), or null when the text has no trailing
// done block or the claim does not hold: a reply whose closing paragraph asks something is not finished.
// The block leaves the text either way, so a refused claim never shows as a code block.
export function splitDone(text) {
  const s = String(text ?? '');
  const t = trailingBlock(s, DONE_FENCE, DONE_ANY);
  if (!t) return { text: s, done: null };
  const before = t.before.replace(/\s+$/, '');
  const line = t.block.split('\n').map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^["“]|["”]$/g, '').trim()).find(Boolean) || '';
  const asks = before.split(/\n\s*\n/).at(-1).includes('?');
  return { text: t.after ? (before ? `${before}\n\n${t.after}` : t.after) : before, done: asks ? null : line.slice(0, MAX_DONE) };
}

// 1.124.5: a reply that offers choices is not finished, so its done block is dropped wherever it stands: one with a
// question after it (then the choices) is not "trailing", and it showed as a code block. A done fence quoted inside
// another code block (an odd number of fences before it) is text and stays.
function withoutDone(text) {
  const s = splitDone(text).text;
  return s.replace(DONE_ANY, (block, _line, at) => (s.slice(0, at).match(/^[ \t]*```/gm) || []).length % 2 ? block : '').replace(/\n{3,}/g, '\n\n').trim();
}
// One reply can hold several text parts (text, a tool call, more text). Choices in any of them mean no Complete card
// from any other: the two showed together when they were written in different parts.
export function exclusiveBlocks(blocks) {
  return blocks.some(b => b.t === 'choices' || b.t === 'questions') ? blocks.filter(b => b.t !== 'done') : blocks;
}

// A transcript text block -> display blocks: the text (if any), then a choices block or a done block (never both).
// The choices block carries `rec` (an option index) only when the agent marked a recommendation.
// Choices win over done: a reply that asks the user to pick is not finished, whichever block came last.
export function textBlocks(text) {
  const q = splitQuestions(String(text ?? '').replace(/\r\n/g, '\n'));
  if (q.items) {
    const rest = withoutDone(q.text);
    // One question with answers is a choice: the reply buttons, one tap, with the question above them.
    if (q.items.length === 1 && q.items[0].options.length) {
      const [one] = q.items;
      return [{ t: 'text', text: [rest, one.question].filter(s => s.trim()).join('\n\n') },
        { t: 'choices', options: one.options, ...(Number.isInteger(one.rec) ? { rec: one.rec } : {}) }];
    }
    if (q.items.length === 1) return [{ t: 'text', text: [rest, q.items[0].question].filter(s => s.trim()).join('\n\n') }, { t: 'question', text: q.items[0].question }];
    return [...(rest.trim() ? [{ t: 'text', text: rest }] : []), { t: 'questions', items: q.items }];
  }
  const d = splitDone(String(text ?? '').replace(/\r\n/g, '\n'));
  const { text: left, options, recommended } = splitChoices(d.text);
  if (!options && d.done === null) {
    const question = left.match(/(?:^|\n)[ \t]*```question[ \t]*\n([^`\n]{1,500})\n[ \t]*```\s*$/);
    if (question) {
      const before = left.slice(0, question.index).trimEnd(), ask = question[1].trim();
      if (ask && (before.match(/^[ \t]*```/gm) || []).length % 2 === 0)
        return [{ t: 'text', text: [before, ask].filter(Boolean).join('\n\n') }, { t: 'question', text: ask }];
    }
  }
  const rest = options ? withoutDone(left) : left;          // a done block written above the choices goes too, wherever it is (1.124.5)
  const tail = options ? { t: 'choices', options, ...(recommended === null ? {} : { rec: recommended }) }
    : d.done !== null ? { t: 'done', text: d.done } : null;
  return [...(rest.trim() ? [{ t: 'text', text: rest }] : []), ...(tail ? [tail] : [])];
}
