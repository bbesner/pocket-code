// 1.158.0 Questions as cards (the owner: "it should never be a question somewhere in the text of the turn with just a
// plain text box to give a response unless there is just no other way to show the question"). A reply that ends with
// several questions lists them in a fenced `questions` block; Pocket turns it into a card that opens one form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestions, splitQuestions, textBlocks, exclusiveBlocks, CHOICE_INSTRUCTIONS, PREFER_CARDS } from '../choices.mjs';
import { finalReplyCard, isDecision, replyAsksNothing } from '../session-state.mjs';

const REPLY = [
  'The fix is merged. Three things before I rotate the keys.',
  '',
  '```questions',
  'Which Stripe key type should the portal use?',
  '- Restricted key (Recommended)',
  '- Full secret key',
  'When should I rotate the six Kinsta keys?',
  '- Tonight',
  '- Tomorrow 9 AM (Recommended)',
  '- After Damon replies',
  'What should the new webhook be called?',
  '```',
].join('\n');

test('a trailing questions block becomes questions with their answers and the recommended pick', () => {
  const r = splitQuestions(REPLY);
  assert.equal(r.text, 'The fix is merged. Three things before I rotate the keys.');
  assert.deepEqual(r.items, [
    { question: 'Which Stripe key type should the portal use?', options: ['Restricted key', 'Full secret key'], rec: 0 },
    { question: 'When should I rotate the six Kinsta keys?', options: ['Tonight', 'Tomorrow 9 AM', 'After Damon replies'], rec: 1 },
    { question: 'What should the new webhook be called?', options: [] },
  ]);
});

test('textBlocks: the text, then one questions block', () => {
  const blocks = textBlocks(REPLY);
  assert.deepEqual(blocks.map(b => b.t), ['text', 'questions']);
  assert.equal(blocks[1].items.length, 3);
});

test('one question with answers is a choice: reply buttons with the question above them', () => {
  const blocks = textBlocks('Merged.\n\n```questions\nShall I deploy now?\n- Deploy now (Recommended)\n- Wait until morning\n```');
  assert.deepEqual(blocks, [{ t: 'text', text: 'Merged.\n\nShall I deploy now?' }, { t: 'choices', options: ['Deploy now', 'Wait until morning'], rec: 0 }]);
});

test('one question with no answers takes your own words: the answer card', () => {
  const blocks = textBlocks('Ready.\n\n```questions\nWhat should the folder be called?\n```');
  assert.deepEqual(blocks, [{ t: 'text', text: 'Ready.\n\nWhat should the folder be called?' }, { t: 'question', text: 'What should the folder be called?' }]);
});

test('format variations: numbered questions, bold, lettered answers; a lone answer becomes a typed answer', () => {
  assert.deepEqual(parseQuestions('1. **Which region?**\na) us-east-1 (recommended)\nb) us-west-2\n2) Which size?\n- Large'), [
    { question: 'Which region?', options: ['us-east-1', 'us-west-2'], rec: 0 },
    { question: 'Which size?', options: [] },
  ]);
});

test('limits: six questions, five answers each, duplicates once, first recommendation wins', () => {
  const many = Array.from({ length: 8 }, (_, i) => `Question ${i + 1}?`).join('\n');
  assert.equal(parseQuestions(many).length, 6);
  const [q] = parseQuestions('Pick one?\n- A (Recommended)\n- a\n- B (Recommended)\n- C\n- D\n- E\n- F');
  assert.deepEqual(q, { question: 'Pick one?', options: ['A', 'B', 'C', 'D', 'E'], rec: 0 });
});

test('only the very end counts: a questions block shown mid-reply stays text', () => {
  const mid = 'Use this format:\n\n```questions\nWhich one?\n- A\n- B\n```\n\nThat is all.';
  assert.deepEqual(textBlocks(mid).map(b => b.t), ['text']);
});

test('a questions block with no question in it changes nothing', () => {
  assert.equal(splitQuestions('Hi\n\n```questions\n\n```').items, null);
});

test('a reply with questions is never Complete', () => {
  const blocks = exclusiveBlocks([...textBlocks('All done.\n\n```done\nShipped\n```'), ...textBlocks(REPLY)]);
  assert.ok(!blocks.some(b => b.t === 'done'));
  assert.deepEqual(textBlocks(REPLY.replace('```questions', '```done\nShipped\n```\n\n```questions')).map(b => b.t), ['text', 'questions']);
});

test('the reply state: Needs your answer, with the questions on the card', () => {
  const card = finalReplyCard([{ role: 'user', text: 'Deploy it' }, { role: 'assistant', blocks: textBlocks(REPLY) }]);
  assert.equal(card.t, 'questions');
  assert.equal(card.items.length, 3);
  assert.match(card.question, /^Which Stripe key type/);
  assert.ok(isDecision(card));
  assert.equal(replyAsksNothing([{ role: 'assistant', blocks: textBlocks(REPLY) }]), false);
});

test('the instructions: every question as a card, the questions format, and the typed-answer card only as the last resort', () => {
  assert.match(CHOICE_INSTRUCTIONS, /never leave a question only in your prose/);
  assert.match(CHOICE_INSTRUCTIONS, /fenced `questions` block/);
  assert.match(CHOICE_INSTRUCTIONS, /Only when the one thing you need is a value you cannot offer answers for/);
});

test('the instructions: Pocket\'s cards come before the engine\'s own question tool, with the two exceptions', () => {
  assert.ok(CHOICE_INSTRUCTIONS.includes(PREFER_CARDS), 'the sentence travels with the card instructions, to every engine');
  assert.match(PREFER_CARDS, /in place of your own question tool/);
  assert.match(PREFER_CARDS, /AskUserQuestion/);
  assert.match(PREFER_CARDS, /request_user_input/);
  assert.match(PREFER_CARDS, /including when a skill or playbook names that tool/);
  assert.match(PREFER_CARDS, /in the same turn/);
  assert.match(PREFER_CARDS, /several answers at once/);
  // It sits with the question formats, before the closing rules and the Complete card's instructions.
  assert.ok(CHOICE_INSTRUCTIONS.indexOf(PREFER_CARDS) > CHOICE_INSTRUCTIONS.indexOf('fenced `question` block'));
  assert.ok(CHOICE_INSTRUCTIONS.indexOf(PREFER_CARDS) < CHOICE_INSTRUCTIONS.indexOf('Put exactly one applicable card last'));
});
