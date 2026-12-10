import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { textBlocks } from '../choices.mjs';
import { createOutputReader, claudeOutputRecords, codexOutputRecords, acpOutputRecords, PAGE_CAP, REDACTED } from '../session-output.mjs';

// acp.mjs pulls in codex.mjs, which reads its usage file from the data folder at import: never the live one.
process.env.POCKET_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-so-data-'));
const acp = await import('../acp.mjs');

const SECRET = 'session-output-test-secret-0123456789';
const scan = text => [...String(text).matchAll(/SECRET-[A-Z0-9]+/g)].map(m => ({ start: m.index, end: m.index + m[0].length }));
const reader = (secret = SECRET) => createOutputReader({ secret, scan });
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-so-'));
  t.after(() => { try { fs.chmodSync(dir, 0o700); } catch { } fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

// ---------- synthesized Claude transcript lines (shapes from Claude Code 2.1.33; contents invented) ----------
let seq = 0;
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const ts = (n = seq) => new Date(T0 + n * 1000).toISOString();
const id = p => `${p}-${String(++seq).padStart(4, '0')}`;
const L = {
  user: (uuid, text, at = ts()) => ({ type: 'user', uuid, timestamp: at, message: { role: 'user', content: text } }),
  steer: (uuid, text, at = ts()) => ({ type: 'attachment', uuid, timestamp: at, attachment: { type: 'queued_command', prompt: text } }),
  asst: (uuid, mid, content, stop, at = ts(), extra = {}) => ({ type: 'assistant', uuid, timestamp: at, message: { id: mid, role: 'assistant', content, stop_reason: stop }, ...extra }),
  result: (uuid, at = ts()) => ({ type: 'user', uuid, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu', content: 'TOOLRESULT-TEXT SECRET-INRESULT' }] } }),
  hook: (uuid, at = ts()) => ({ type: 'system', subtype: 'stop_hook_summary', uuid, timestamp: at }),
  interrupt: (uuid, at = ts()) => ({ type: 'user', uuid, timestamp: at, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }),
};
const text = t => ({ type: 'text', text: t });
const toolUse = () => ({ type: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'cat TOOLDETAIL SECRET-INTOOL', description: 'TOOLDETAIL' } });
const thinking = () => ({ type: 'thinking', thinking: 'THINKING-TEXT' });

// One settled turn: a user message, optional progress text + a tool call, then the final API message (thinking + text).
function turn({ user, progress = null, final, uid = id('u') }) {
  const lines = [L.user(uid, user)];
  if (progress !== null) {
    const m1 = id('msg');
    lines.push(L.asst(id('a'), m1, [thinking()], 'tool_use'), L.asst(id('a'), m1, [text(progress)], 'tool_use'), L.asst(id('a'), m1, [toolUse()], 'tool_use'), L.result(id('r')));
  }
  const m2 = id('msg'), finalUuid = id('a');
  lines.push(L.asst(id('a'), m2, [thinking()], 'end_turn'), L.asst(finalUuid, m2, [text(final)], 'end_turn'), L.hook(id('h')));
  return { lines, uid, finalUuid };
}
const jsonl = lines => lines.map(l => JSON.stringify(l)).join('\n') + '\n';
const write = (file, lines) => fs.writeFileSync(file, jsonl(lines));
const append = (file, lines) => fs.appendFileSync(file, jsonl(lines));

async function readAll(r, base, first = null) {
  const pages = []; let cursor = first;
  for (let n = 0; n < 1000; n++) {
    const res = await r.read({ ...base, cursor });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(bytes(res.body) <= PAGE_CAP, `page ${n} is ${bytes(res.body)} bytes`);
    pages.push(res.body);
    if (!res.body.next_cursor) { assert.equal(res.body.truncated, false); return pages; }
    assert.equal(res.body.truncated, true);
    cursor = res.body.next_cursor;
  }
  throw new Error('no end');
}
// Reassemble split items by their byte ranges; every piece must be a whole number of characters.
function reassemble(items) {
  const out = []; let cur = null;
  for (const it of items) {
    const key = `${it.message_id}#${it.part}`;
    if (it.bytes) {
      assert.equal(Buffer.byteLength(it.text), it.bytes.end - it.bytes.start);
      if (it.bytes.start === 0) { cur = { key, item: { ...it }, bufs: [Buffer.from(it.text)] }; out.push(cur); }
      else { assert.equal(cur.key, key); assert.equal(Buffer.concat(cur.bufs).length, it.bytes.start, 'pieces are contiguous'); cur.bufs.push(Buffer.from(it.text)); }
      if (it.bytes.end === it.bytes.total) { cur.item.text = Buffer.concat(cur.bufs).toString('utf8'); delete cur.item.bytes; cur = null; }
    } else { out.push({ key, item: it, bufs: null }); }
  }
  assert.equal(cur, null, 'no item left half reassembled');
  return out.map(x => x.item);
}

const PLAN = [
  '# Proposed v1', '', '## Scope', '', 'We ship the reader in **three** steps, keeping `latest_final` small.', '',
  '| Step | Owner | Risk |', '|---|---|---|', '| Reader | Pocket | low |', '| Bridge | MCP | medium |', '',
  '```js', 'export function read(x) {', '  return `page ${x}`; // "quoted" \\ backslash', '}', '```', '',
  '## Rollout', '', '1. Ship behind a flag', '2. Turn it on for one session', '   - watch the logs', '3. Turn it on for all', '',
  'A line with trailing spaces  ', 'and a hard break — café ✓ 🚀.',
].join('\n');

test('1. a plan reply pinned before two addenda reconstructs byte-for-byte; latest_final moves on, ids stay', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl');
  const plan = turn({ user: 'Write the plan', progress: 'Let me look at the code first.', final: PLAN + '\n\n```done\nPlan v1 delivered\n```' });
  write(file, plan.lines);
  const r = reader(), base = { principal: 'mcp:alice', session: 's1', engine: 'claude', load: () => claudeOutputRecords(file) };
  const first = await r.read({ ...base, mode: 'history', limit: 1 });
  assert.equal(first.status, 200);
  assert.equal(first.body.items.length, 1);
  assert.equal(first.body.items[0].record, 'user_message');
  assert.equal(first.body.snapshot.settled_messages, 3);
  assert.equal(first.body.snapshot.boundary_message_id, plan.finalUuid);
  // the addenda land after the pin
  const add1 = turn({ user: 'Addendum one?', final: 'Addendum one: also cache nothing.' });
  const add2 = turn({ user: 'Addendum two?', final: 'Addendum two: SECRET-ADDENDUM stays out.' });
  append(file, [...add1.lines, ...add2.lines]);
  const rest = await readAll(r, { ...base, mode: 'history', limit: 1 }, first.body.next_cursor);
  const items = reassemble([...first.body.items, ...rest.flatMap(p => p.items)]);
  assert.deepEqual(items.map(i => i.record), ['user_message', 'progress', 'assistant_message', 'reply_card']);
  for (const p of rest) assert.equal(p.snapshot.id, first.body.snapshot.id);
  const final = items.find(i => i.record === 'assistant_message');
  assert.equal(final.text, PLAN, 'the plan Markdown comes back byte-for-byte');
  assert.equal(final.message_id, plan.finalUuid);
  const card = items.find(i => i.record === 'reply_card');
  assert.deepEqual({ card: card.card, outcome: card.outcome, text: card.text, id: card.message_id }, { card: 'done', outcome: 'Plan v1 delivered', text: 'Complete: Plan v1 delivered', id: plan.finalUuid });
  assert.equal(items.find(i => i.record === 'progress').text, 'Let me look at the code first.');
  // latest_final is now the newest addendum
  const latest = await r.read({ ...base });
  assert.equal(latest.body.status, 'ok');
  assert.equal(latest.body.reply.turn_id, add2.uid);
  assert.deepEqual(latest.body.items.map(i => [i.record, i.text, i.redacted]), [['final_part', `Addendum two: ${REDACTED} stays out.`, true]]);
  assert.equal(latest.body.active_turn, null);
  // a fresh history returns the original with the same ids
  const hist = reassemble((await readAll(r, { ...base, mode: 'history', limit: 50 })).flatMap(p => p.items));
  const again = hist.filter(i => i.turn_id === plan.uid);
  assert.deepEqual(again.map(i => [i.message_id, i.turn_id, i.record, i.text]), items.map(i => [i.message_id, i.turn_id, i.record, i.text]));
  assert.equal(hist.length, 4 + 2 + 2);
});

test('2. a 128 KiB+ reply pages under the cap, splits only between characters and reassembles exactly', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl');
  const chunks = [];
  for (let i = 0; chunks.join('').length < 140_000; i++) {
    chunks.push(`## Section ${i} — naïve café 漢字テキスト 🚀🧪\n\n` + '```python\nprint("tab\\t quote \\" ✓ 𝄞")\n```\n' + `Token SECRET-K${i}X here; emoji run 👩‍💻👩‍💻 and "quotes" \\ backslash.\n\n`);
  }
  const big = chunks.join('');
  assert.ok(Buffer.byteLength(big) > 128 * 1024);
  const tr = turn({ user: 'Write it all', progress: 'Reading.', final: big });
  write(file, tr.lines);
  const pages = await readAll(reader(), { principal: 'p', session: 's2', engine: 'claude', load: () => claudeOutputRecords(file) });
  assert.ok(pages.length >= 5, `${pages.length} pages`);
  const all = pages.flatMap(p => p.items);
  for (const it of all) { assert.equal(it.record, 'final_part'); assert.ok(!it.text.includes('�'), 'no piece ends inside a character'); }
  for (const p of pages) assert.ok(!JSON.stringify(p).includes('SECRET-'), 'no secret on any page, even across a boundary');
  const [whole] = reassemble(all);
  const expected = big.replace(/SECRET-[A-Z0-9]+/g, REDACTED);
  assert.equal(whole.text, expected);
  assert.equal(all[0].bytes.total, Buffer.byteLength(expected));
  assert.ok(all.every(i => i.redacted === true));
  assert.deepEqual(pages.map(p => p.reply.turn_id), pages.map(() => tr.uid));
  // all multi-byte (2, 3 and 4 bytes, no ASCII at all): every cut lands among multi-byte characters
  const dense = Array.from({ length: 30_000 }, (_, i) => ['é', '漢', '🚀', 'ж', '𝄞'][i % 5]).join('');
  write(file, turn({ user: 'dense', final: dense }).lines);
  // the session id's length shifts every cut by a byte, so some cut meets a 4-byte character with only 3 bytes of room
  for (let k = 0; k < 24; k++) {
    const dp = await readAll(reader(), { principal: 'p', session: 's2b' + 'x'.repeat(k), engine: 'claude', load: () => claudeOutputRecords(file) });
    assert.ok(dp.length >= 3);
    for (const it of dp.flatMap(p => p.items)) assert.ok(!it.text.includes('�'), 'no piece ends inside a character');
    assert.equal(reassemble(dp.flatMap(p => p.items))[0].text, dense);
  }
});

test('3. more than 400 messages page oldest first with no skips or repeats (default 20, max 50)', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), lines = [], want = [];
  for (let i = 0; i < 230; i++) {
    const u = id('u'), a = id('a');
    lines.push(L.user(u, `question ${i}`), L.asst(a, id('msg'), [text(`answer ${i}`)], 'end_turn'));
    want.push(u, a);
  }
  write(file, lines);
  const base = { principal: 'p', session: 's3', engine: 'claude', mode: 'history', load: () => claudeOutputRecords(file) };
  for (const [limit, per] of [[undefined, 20], [50, 50], [500, 50], ['7', 7]]) {
    const pages = await readAll(reader(), { ...base, limit });
    for (const p of pages) assert.ok(new Set(p.items.map(i => i.message_id)).size <= per);
    assert.equal(pages[0].items.length, per);
    assert.deepEqual(pages.flatMap(p => p.items.map(i => i.message_id)), want);
    assert.equal(pages.length, Math.ceil(want.length / per));
    assert.equal(pages[0].snapshot.settled_messages, 460);
  }
  assert.equal((await reader().read({ ...base, limit: 0 })).status, 400);
  assert.equal((await reader().read({ ...base, limit: 'ten' })).body.error, 'invalid_request');
});

test('4. repeated identical messages with equal timestamps keep distinct ids in provider order', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), same = ts(0), lines = [], want = [];
  for (let i = 0; i < 3; i++) { const u = id('u'), a = id('a'); lines.push(L.user(u, 'same', same), L.asst(a, id('msg'), [text('same answer')], 'end_turn', same)); want.push(u, a); }
  write(file, lines);
  const [page] = await readAll(reader(), { principal: 'p', session: 's4', mode: 'history', load: () => claudeOutputRecords(file) });
  assert.deepEqual(page.items.map(i => i.message_id), want);
  assert.equal(new Set(page.items.map(i => i.turn_id)).size, 3);
  assert.deepEqual(page.items.map(i => i.text), ['same', 'same answer', 'same', 'same answer', 'same', 'same answer']);
  // the same through ACP, which has no ids: ordinal anchors
  const ev = []; for (let i = 0; i < 3; i++) ev.push({ type: 'user_chunk', text: 'same' }, { type: 'delta', text: 'same answer' });
  const { records } = acpOutputRecords(ev, acp);
  assert.equal(new Set(records.map(r => r.message_id)).size, 6);
  assert.deepEqual(records.map(r => r.parts[0].text), ['same', 'same answer', 'same', 'same answer', 'same', 'same answer']);
  assert.deepEqual(acpOutputRecords(ev, acp).records.map(r => r.message_id), records.map(r => r.message_id), 'deterministic');
});

test('5. a cursor replays to the identical page after a restart; another secret refuses it', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), lines = [];
  for (let i = 0; i < 30; i++) lines.push(...turn({ user: `q${i}`, final: `a${i}` }).lines);
  write(file, lines);
  const base = { principal: 'p', session: 's5', engine: 'claude', mode: 'history', load: () => claudeOutputRecords(file) };
  const a = reader(), p1 = await a.read(base), p2 = await a.read({ ...base, cursor: p1.body.next_cursor });
  const restarted = reader(Buffer.from(SECRET));
  assert.deepEqual(await restarted.read({ ...base, cursor: p1.body.next_cursor }), p2);
  assert.deepEqual(await reader('another-secret-that-is-long-enough').read({ ...base, cursor: p1.body.next_cursor }), { status: 400, body: { error: 'invalid_cursor' } });
  assert.throws(() => createOutputReader({ secret: 'short', scan }), /secret/);
});

test('6. retries repeat a page, appends between pages change nothing, a rewritten history is invalidated', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), lines = [];
  for (let i = 0; i < 12; i++) lines.push(...turn({ user: `q${i}`, progress: `p${i}`, final: `a${i}` }).lines);
  write(file, lines);
  const base = { principal: 'p', session: 's6', engine: 'claude', mode: 'history', limit: 5, load: () => claudeOutputRecords(file) };
  const r = reader(), undisturbed = await readAll(r, base);
  // retry the same cursor twice
  const again = await r.read({ ...base, cursor: undisturbed[0].next_cursor });
  assert.deepEqual(again.body, undisturbed[1]);
  assert.deepEqual((await r.read({ ...base, cursor: undisturbed[0].next_cursor })).body, undisturbed[1]);
  // append between pages: same pages, the appended turns are not in the pinned snapshot
  const first = await r.read(base);
  const extra = turn({ user: 'late question', final: 'late answer' });
  append(file, [...extra.lines, L.user(id('u'), 'and a running one')]);
  const after = await readAll(r, base, first.body.next_cursor);
  assert.deepEqual([first.body, ...after], undisturbed);
  assert.ok(!after.flatMap(p => p.items).some(i => i.turn_id === extra.uid));
  // latest_final continuation keeps its reply even when a newer one settles between pages
  const bigFinal = 'x'.repeat(50_000);
  append(file, turn({ user: 'big', final: bigFinal }).lines);
  const lf = { ...base, mode: 'latest_final', limit: undefined };
  const lf1 = await r.read(lf);
  append(file, turn({ user: 'newer', final: 'newer answer' }).lines);
  const lfRest = await readAll(r, lf, lf1.body.next_cursor);
  assert.equal(reassemble([...lf1.body.items, ...lfRest.flatMap(p => p.items)])[0].text, bigFinal);
  assert.ok(lfRest.every(p => p.reply.turn_id === lf1.body.reply.turn_id));
  // rewrite an earlier line in place (same uuid, other text): the pinned prefix no longer matches
  const cursor = (await r.read(base)).body.next_cursor;
  const raw = fs.readFileSync(file, 'utf8').split('\n');
  const k = raw.findIndex(l => l.includes('"q1"'));
  raw[k] = raw[k].replace('"q1"', '"q1 (edited)"');
  fs.writeFileSync(file, raw.join('\n'));
  assert.deepEqual(await r.read({ ...base, cursor }), { status: 409, body: { error: 'snapshot_invalidated' } });
  // a removed line (compaction or rewind that rewrote the file)
  const c2 = (await r.read(base)).body.next_cursor;
  fs.writeFileSync(file, raw.filter((_, i) => i !== k).join('\n'));
  assert.deepEqual(await r.read({ ...base, cursor: c2 }), { status: 409, body: { error: 'snapshot_invalidated' } });
});

test('7. running, first-ever running, stopped, interrupted, abandoned, steered and failed turns', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), r = reader();
  const base = { principal: 'p', session: 's7', engine: 'claude', load: () => claudeOutputRecords(file) };
  const hist = async extra => reassemble((await readAll(r, { ...base, mode: 'history', limit: 50, ...extra })).flatMap(p => p.items));

  // first-ever turn still running
  const u0 = id('u'), m0 = id('msg');
  write(file, [L.user(u0, 'start'), L.asst(id('a'), m0, [text('Looking around.')], 'tool_use'), L.asst(id('a'), m0, [toolUse()], 'tool_use')]);
  const startedAt = T0 + seq * 1000 - 5000;
  let res = await r.read({ ...base, activeTurn: { startedAt } });
  assert.equal(res.body.status, 'no_final_reply');
  assert.deepEqual(res.body.active_turn, { turn_id: u0, started_at: new Date(startedAt).toISOString(), state: 'running' });
  assert.deepEqual(res.body.items, []);
  assert.equal((await r.read({ ...base, mode: 'history', activeTurn: { startedAt } })).body.snapshot.settled_messages, 0);

  // a settled turn, then a running one: the settled final plus the running turn
  const t1 = turn({ user: 'first', progress: 'Let me check.', final: 'First answer.' });
  write(file, t1.lines);
  const u2 = id('u'), m2 = id('msg'), run = T0 + (seq + 1) * 1000;
  append(file, [L.user(u2, 'second', new Date(run).toISOString()), L.asst(id('a'), m2, [text('Working on it.')], 'tool_use', new Date(run + 1000).toISOString())]);
  res = await r.read({ ...base, activeTurn: { startedAt: run - 100 } });
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.reply.turn_id, t1.uid);
  assert.deepEqual(res.body.items.map(i => i.text), ['First answer.']);
  assert.equal(res.body.active_turn.turn_id, u2);
  let h = await hist({ activeTurn: { startedAt: run - 100 } });
  assert.deepEqual(h.map(i => [i.record, i.text]), [['user_message', 'first'], ['progress', 'Let me check.'], ['assistant_message', 'First answer.']]);

  // Pocket started a turn that has written nothing yet: the newest closed turn is still the settled one
  write(file, t1.lines);
  res = await r.read({ ...base, activeTurn: { startedAt: Date.parse(t1.lines.at(-1).timestamp) + 60_000 } });
  assert.equal(res.body.reply.turn_id, t1.uid);
  assert.equal(res.body.active_turn.turn_id, null);
  // without a start time the newest turn is taken as the running one
  assert.equal((await r.read({ ...base, activeTurn: {} })).body.status, 'no_final_reply');

  // stopped with the CLI's marker: never final, labelled interrupted, the marker is no user message
  const stopped = [L.user(id('u'), 'third'), L.asst(id('a'), 'mS', [text('Halfway SECRET-HALF there.')], 'tool_use'), L.asst(id('a'), 'mS', [toolUse()], 'tool_use'), L.result(id('r')), L.interrupt(id('i'))];
  write(file, [...t1.lines, ...stopped]);
  res = await r.read(base);
  assert.equal(res.body.reply.turn_id, t1.uid);
  h = await hist();
  assert.deepEqual(h.slice(3).map(i => [i.record, i.text]), [['user_message', 'third'], ['interrupted', `Halfway ${REDACTED} there.`]]);
  assert.ok(!h.some(i => i.text.includes('Request interrupted')));

  // the newest turn never closed and Pocket is not running it: its outcome decides; without one, incomplete
  const unclosed = [L.user(id('u'), 'fourth', ts(seq + 1)), L.asst(id('a'), 'mU', [text('Partial answer')], 'tool_use', ts(seq + 2))];
  write(file, [...t1.lines, ...unclosed]);
  res = await r.read(base);
  assert.equal(res.body.status, 'incomplete');
  assert.equal(res.body.coverage.complete, false);
  assert.deepEqual(res.body.items, []);
  const hu = await r.read({ ...base, mode: 'history' });
  assert.equal(hu.body.status, 'incomplete');
  assert.equal(hu.body.snapshot.settled_messages, 3, 'the unverified newest turn is left out of the snapshot');
  res = await r.read({ ...base, lastOutcome: { kind: 'stopped', at: Date.now() } });
  assert.equal(res.body.status, 'ok'); assert.equal(res.body.reply.turn_id, t1.uid);
  assert.equal((await hist({ lastOutcome: { kind: 'stopped', at: Date.now() } })).at(-1).record, 'interrupted');
  assert.equal((await r.read({ ...base, lastOutcome: { kind: 'finished', at: Date.now() } })).body.status, 'incomplete', 'Pocket cannot prove a reply the file never closed');
  assert.equal((await r.read({ ...base, lastOutcome: { kind: 'stopped', at: T0 } })).body.status, 'incomplete', 'an outcome older than the turn is about another turn');

  // abandoned (a new message arrived while it never closed) and steered (a queued_command line mid-turn)
  const ab = [L.user(id('u'), 'fifth'), L.asst(id('a'), 'mA', [text('Abandoned text')], 'tool_use')];
  const steerId = id('s');
  const st = [L.user(id('u'), 'sixth'), L.asst(id('a'), 'mP', [text('Before the steer')], 'tool_use'), L.asst(id('a'), 'mP', [toolUse()], 'tool_use'), L.result(id('r')), L.steer(steerId, 'also do Y'), L.asst(id('a'), 'mQ', [text('Did X and Y.')], 'end_turn')];
  write(file, [...t1.lines, ...ab, ...st]);
  h = await hist();
  assert.deepEqual(h.slice(3).map(i => [i.record, i.text]), [['user_message', 'fifth'], ['interrupted', 'Abandoned text'], ['user_message', 'sixth'], ['progress', 'Before the steer'], ['user_message', 'also do Y'], ['assistant_message', 'Did X and Y.']]);
  res = await r.read(base);
  assert.equal(res.body.reply.turn_id, steerId);

  // an API error ends the turn as failed
  write(file, [...t1.lines, L.user(id('u'), 'seventh'), L.asst(id('a'), 'mE', [text('API Error: overloaded')], 'stop_sequence', ts(), { isApiErrorMessage: true })]);
  assert.equal((await r.read(base)).body.reply.turn_id, t1.uid);
  assert.equal((await hist()).at(-1).record, 'interrupted');
});

// ---------- Codex: faked readCodexOutput ----------
const cxRow = (turnId, item) => ({ id: item.id, turnId, type: item.type, phase: item.phase ?? null,
  msg: item.type === 'userMessage' ? { role: 'user', text: item.text } : item.text ? { role: 'assistant', blocks: textBlocks(item.text) } : { role: 'assistant', blocks: [{ t: 'tool', name: item.type, detail: '' }] }, startedAtMs: null, completedAtMs: null });
function codexFake({ statuses = { A: 'completed', B: 'interrupted', C: 'inProgress' }, turnsNull = false, complete = true } = {}) {
  const rows = [
    cxRow('A', { id: 'a1', type: 'userMessage', text: 'Do A' }),
    cxRow('A', { id: 'a2', type: 'agentMessage', phase: 'commentary', text: 'Looking at A.' }),
    cxRow('A', { id: 'a3', type: 'reasoning' }),
    cxRow('A', { id: 'a4', type: 'commandExecution' }),
    cxRow('A', { id: 'a5', type: 'agentMessage', phase: 'commentary', text: 'One more note.' }),
    cxRow('A', { id: 'a6', type: 'agentMessage', phase: 'final_answer', text: 'A is done.\n\n```choices\nShip it (Recommended)\nWait\n```' }),
    cxRow('B', { id: 'b1', type: 'userMessage', text: 'Do B' }),
    cxRow('B', { id: 'b2', type: 'agentMessage', text: 'Partial B' }),
    cxRow('C', { id: 'c1', type: 'userMessage', text: 'Do C' }),
    cxRow('C', { id: 'c2', type: 'agentMessage', text: 'Working on C' }),
  ];
  const turns = turnsNull ? null : Object.entries(statuses).map(([id, status]) => ({ id, status, startedAt: 1_700_000_000, completedAt: status === 'completed' ? 1_700_000_100 : null }));
  return { readCodexOutput: async () => ({ turns, rows, complete }) };
}
test('8a. Codex: completed vs interrupted vs in progress, commentary never final, missing status is incomplete', async () => {
  const r = reader(), base = { principal: 'p', session: 'cx:t', engine: 'codex' };
  const load = opts => () => codexOutputRecords('t', codexFake(opts));
  let res = await r.read({ ...base, load: load() });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual(res.body.reply, { turn_id: 'A', message_ids: ['a6'], completed_at: new Date(1_700_000_100_000).toISOString() });
  assert.deepEqual(res.body.items.map(i => [i.record, i.text]), [['final_part', 'A is done.'], ['reply_card', '- Ship it (Recommended)\n- Wait']]);
  assert.deepEqual(res.body.items[1].options, ['Ship it', 'Wait']);
  assert.equal(res.body.items[1].recommended, 0);
  assert.deepEqual(res.body.active_turn, { turn_id: 'C', started_at: new Date(1_700_000_000_000).toISOString(), state: 'running' });
  const [h] = await readAll(r, { ...base, mode: 'history', load: load() });
  assert.deepEqual(h.items.map(i => [i.message_id, i.record]), [['a1', 'user_message'], ['a2', 'progress'], ['a5', 'progress'], ['a6', 'assistant_message'], ['a6', 'reply_card'], ['b1', 'user_message'], ['b2', 'interrupted']]);
  // Pocket names the running turn by id
  res = await r.read({ ...base, load: load({ statuses: { A: 'completed', B: 'completed', C: 'completed' } }), activeTurn: { id: 'C', startedAt: 1_700_000_000_000 } });
  assert.equal(res.body.reply.turn_id, 'B');
  assert.equal(res.body.active_turn.turn_id, 'C');
  // a failed turn is never final
  res = await r.read({ ...base, load: load({ statuses: { A: 'completed', B: 'failed', C: 'failed' } }) });
  assert.equal(res.body.reply.turn_id, 'A');
  // no status for A while later turns have one: incomplete, never a guess
  res = await r.read({ ...base, load: load({ statuses: { B: 'interrupted', C: 'interrupted' } }) });
  assert.equal(res.body.status, 'incomplete');
  assert.equal(res.body.coverage.reason, 'turn_status_unknown');
  // a turn that started after the statuses were read counts as running
  res = await r.read({ ...base, load: load({ statuses: { A: 'completed', B: 'completed' } }) });
  assert.equal(res.body.reply.turn_id, 'B'); assert.equal(res.body.active_turn.turn_id, 'C');
  // no statuses at all (an app-server that cannot say)
  res = await r.read({ ...base, load: load({ turnsNull: true }) });
  assert.equal(res.body.status, 'incomplete');
  // items not read in full
  res = await r.read({ ...base, load: load({ complete: false }) });
  assert.equal(res.body.status, 'incomplete');
  assert.equal(res.body.coverage.complete, false);
});

test('8b. Codex: the real readCodexOutput reads statuses before items, pages both, and falls back for old builds', async t => {
  const dir = tmp(t), log = path.join(dir, 'calls.log'), data = path.join(dir, 'thread.json');
  const fake = path.join(import.meta.dirname, 'fixtures', 'session-output', 'fake-app-server.mjs');
  const bin = path.join(dir, 'codex');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
  const turns = [{ id: 'T1', status: 'completed', startedAt: 1_700_000_000, completedAt: 1_700_000_050 }, { id: 'T2', status: 'interrupted', startedAt: 1_700_000_100 }, { id: 'T3', status: 'inProgress', startedAt: 1_700_000_200 }];
  const items = [
    { turnId: 'T1', item: { id: 'i1', type: 'userMessage', content: [{ type: 'text', text: 'Plan it' }] }, startedAtMs: 1_700_000_000_000 },
    { turnId: 'T1', item: { id: 'i2', type: 'agentMessage', phase: 'commentary', text: 'Checking.' } },
    { turnId: 'T1', item: { id: 'i3', type: 'commandExecution', command: 'ls SECRET-CMD', status: 'completed', exitCode: 0 } },
    { turnId: 'T1', item: { id: 'i4', type: 'imageGeneration', result: 'A'.repeat(20000) } },
    { turnId: 'T1', item: { id: 'i5', type: 'agentMessage', phase: 'final_answer', text: 'Plan ready.\n\n```done\nPlanned\n```' }, completedAtMs: 1_700_000_050_000 },
    { turnId: 'T2', item: { id: 'i6', type: 'userMessage', content: [{ type: 'text', text: 'More' }] } },
    { turnId: 'T2', item: { id: 'i7', type: 'agentMessage', text: 'Half' } },
    { turnId: 'T3', item: { id: 'i8', type: 'userMessage', content: [{ type: 'text', text: 'Again' }] } },
  ];
  const run = mode => {
    fs.writeFileSync(data, JSON.stringify({ mode, turns, items })); fs.rmSync(log, { force: true });
    const env = { ...process.env, FAKE_OUTPUT_FILE: data, FAKE_OUTPUT_LOG: log, POCKET_DATA_DIR: dir, CODEX_HOME: dir };
    const p = spawnSync(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'session-output', 'run-codex-output.mjs'), bin], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(p.status, 0, p.stdout + p.stderr);
    return { ...JSON.parse(p.stdout), calls: fs.readFileSync(log, 'utf8').trim().split('\n') };
  };
  for (const mode of ['normal', 'noturns', 'legacy', 'unpaged']) {
    const { raw, out, calls } = run(mode);
    assert.equal(raw.complete, true);
    assert.deepEqual(raw.rows.map(r => r.id), ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8'], mode);
    assert.ok(!JSON.stringify(raw).includes('AAAAAAAAAA'), 'image payloads are dropped as items are read');
    assert.deepEqual(out.turns.map(x => x.status), ['completed', 'interrupted', 'running'], mode);
    assert.deepEqual(out.records.map(x => [x.message_id, x.kind]), [['i1', 'user'], ['i2', 'progress'], ['i5', 'final'], ['i6', 'user'], ['i7', 'interrupted'], ['i8', 'user']], mode);
    if (mode === 'normal') {
      assert.equal(calls.indexOf('thread/turns/list') > -1 && calls.indexOf('thread/turns/list') < calls.indexOf('thread/items/list'), true, 'statuses first');
      assert.ok(calls.filter(c => c === 'thread/items/list').length >= 3, 'items are paged');
      assert.ok(calls.filter(c => c === 'thread/turns/list').length >= 2, 'turns are paged');
    } else assert.ok(calls.includes('thread/read'), mode);
    assert.ok(calls.every(c => ['initialize', 'thread/turns/list', 'thread/items/list', 'thread/read'].includes(c)), 'read methods only');
  }
  // Codex answers an empty page, not an error, for a thread outside its paged store. With no turns from thread/read
  // either, and a first message on record, that is missing history: never "no reply yet".
  const gone = run('nohistory');
  assert.deepEqual([gone.raw.complete, gone.raw.reason, gone.raw.rows.length], [false, 'history_unavailable', 0]);
  assert.deepEqual(gone.out.coverage, { complete: false, reason: 'history_unavailable' });
  assert.ok(gone.calls.includes('thread/read'), 'an empty page is checked');
  assert.deepEqual(fs.readdirSync(dir).filter(f => !['calls.log', 'thread.json', 'codex'].includes(f)), [], 'nothing written to the data folder');
});

// ---------- ACP ----------
const acpEvents = () => [
  { type: 'user_chunk', text: 'Plan ', messageId: 'u1' }, { type: 'user_chunk', text: 'it', messageId: 'u1' },
  { type: 'reasoning', text: 'THINKING-TEXT' },
  { type: 'delta', text: 'Looking first.', messageId: 'm1' },
  { type: 'tool', id: 't1', title: 'bash', kind: 'execute', status: 'pending', input: { command: 'cat TOOLDETAIL' } },
  { type: 'tool', id: 't1', status: 'completed', update: true },
  { type: 'delta', text: 'Here is the plan.\n\n```choi', messageId: 'm2' }, { type: 'delta', text: 'ces\nGo ahead (Recommended)\nNot yet\n```', messageId: 'm3' },
  { type: 'user_chunk', text: 'Go ahead', messageId: 'u2' },
  { type: 'delta', text: 'Done going ahead.', messageId: 'm4' },
];
test('8c. ACP: older turns final by rule, the newest needs Pocket to prove it settled', async () => {
  const r = reader(), base = { principal: 'p', session: 'acp:x', engine: 'acp', load: async () => acpOutputRecords(acpEvents(), acp) };
  let res = await r.read(base);
  assert.equal(res.body.status, 'incomplete');
  assert.equal(res.body.coverage.reason, 'newest_turn_unverified');
  res = await r.read({ ...base, lastOutcome: { kind: 'finished', at: 1_700_000_000_000 } });
  assert.deepEqual(res.body.items.map(i => i.text), ['Done going ahead.']);
  assert.equal(res.body.reply.completed_at, new Date(1_700_000_000_000).toISOString());
  res = await r.read({ ...base, lastOutcome: { kind: 'stopped', at: 1 } });
  assert.deepEqual(res.body.items.map(i => [i.record, i.text]), [['final_part', 'Here is the plan.'], ['reply_card', '- Go ahead (Recommended)\n- Not yet']]);
  res = await r.read({ ...base, activeTurn: { startedAt: 5 } });
  assert.equal(res.body.items[0].text, 'Here is the plan.');
  assert.equal(res.body.active_turn.state, 'running');
  // an outcome about another reply (anchor mismatch) proves nothing
  const { turns } = acpOutputRecords(acpEvents(), acp);
  assert.match(turns.at(-1).anchor, /^[0-9a-f]{64}$/);
  assert.equal((await r.read({ ...base, lastOutcome: { kind: 'finished', at: 1, anchor: 'f'.repeat(64) } })).body.status, 'incomplete');
  assert.equal((await r.read({ ...base, lastOutcome: { kind: 'finished', at: 1, anchor: turns.at(-1).anchor } })).body.status, 'ok');
  const [h] = await readAll(r, { ...base, mode: 'history', lastOutcome: { kind: 'stopped', at: 1 } });
  assert.deepEqual(h.items.map(i => [i.record, i.text]), [['user_message', 'Plan it'], ['progress', 'Looking first.'], ['assistant_message', 'Here is the plan.'], ['reply_card', '- Go ahead (Recommended)\n- Not yet'], ['user_message', 'Go ahead'], ['interrupted', 'Done going ahead.']]);
  assert.ok(!JSON.stringify(h).includes('THINKING') && !JSON.stringify(h).includes('TOOLDETAIL'));
});

test('9. cursors are bound to principal, session and mode; tampering and garbage get one generic answer', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), lines = [];
  for (let i = 0; i < 25; i++) lines.push(...turn({ user: `q${i}`, final: `a${i}` }).lines);
  write(file, lines);
  const r = reader(), base = { principal: 'mcp:alice', session: 's9', engine: 'claude', mode: 'history', load: () => claudeOutputRecords(file) };
  const c = (await r.read(base)).body.next_cursor;
  assert.ok(c);
  const generic = { status: 400, body: { error: 'invalid_cursor' } };
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
  for (const [why, req] of [
    ['principal', { ...base, principal: 'mcp:mallory', cursor: c }],
    ['session', { ...base, session: 'other', cursor: c }],
    ['mode', { ...base, mode: 'latest_final', cursor: c }],
    ['engine', { ...base, engine: 'codex', cursor: c }],
    ['payload', { ...base, cursor: flip(c, 3) }],
    ['mac', { ...base, cursor: flip(c, c.length - 2) }],
    ['garbage', { ...base, cursor: 'not a cursor' }],
    ['dots', { ...base, cursor: 'a.b' }],
    ['number', { ...base, cursor: 12345 }],
    ['huge', { ...base, cursor: 'A'.repeat(5000) + '.' + 'A'.repeat(22) }],
    ['forged', { ...base, cursor: Buffer.from(JSON.stringify({ n: 1, b: 'x', h: 'y', t: 'c', i: 0, o: 0 })).toString('base64url') + '.' + 'A'.repeat(22) }],
  ]) assert.deepEqual(await r.read(req), generic, why);
  assert.equal((await r.read({ ...base, cursor: c })).status, 200);
  for (const bad of [{ ...base, principal: '' }, { ...base, session: undefined }, { ...base, mode: 'raw' }, { ...base, load: null }])
    assert.deepEqual(await r.read(bad), { status: 400, body: { error: 'invalid_request' } });
  assert.deepEqual(await r.read({ ...base, load: async () => { throw new Error('ENOENT /secret/path') } }), { status: 503, body: { error: 'unavailable' } });
  assert.deepEqual(await r.read({ ...base, load: () => claudeOutputRecords(path.join(dir, 'missing.jsonl')) }), { status: 503, body: { error: 'unavailable' } });
  const brokenScan = createOutputReader({ secret: SECRET, scan: () => { throw new Error('detector broke') } });
  assert.deepEqual(await brokenScan.read(base), { status: 503, body: { error: 'unavailable' } });
});

test('10. secrets are withheld and nothing but visible text and cards comes out', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl');
  const lines = [
    { type: 'user', uuid: id('m'), timestamp: ts(), isMeta: true, message: { role: 'user', content: 'META-TEXT skill instructions' } },
    L.user(id('u'), '<system-reminder>REMINDER-TEXT</system-reminder>'),
    L.user(id('u'), 'My key is SECRET-ABC123, keep it'),
    L.asst(id('a'), 'mX', [thinking(), text('Checking SECRET-ABC123 now.'), toolUse()], 'tool_use'),
    L.result(id('r')),
    { type: 'assistant', uuid: id('a'), timestamp: ts(), isSidechain: true, message: { id: 'side', content: [text('SIDECHAIN-TEXT')], stop_reason: 'end_turn' } },
    { type: 'user', uuid: id('c'), timestamp: ts(), isCompactSummary: true, message: { role: 'user', content: 'COMPACT-TEXT summary' } },
    { type: 'user', uuid: id('n'), timestamp: ts(), origin: { kind: 'task-notification' }, message: { role: 'user', content: 'TASKNOTE-TEXT' } },
    L.asst(id('a'), 'mY', [text('Pick one:\n\n```choices\nUse SECRET-OPT1\nSkip\n```')], 'end_turn'),
  ];
  write(file, lines);
  const r = reader(), base = { principal: 'p', session: 's10', engine: 'claude', load: () => claudeOutputRecords(file) };
  const pages = await readAll(r, { ...base, mode: 'history' });
  const all = JSON.stringify(pages);
  for (const hidden of ['SECRET-', 'META-TEXT', 'REMINDER-TEXT', 'THINKING-TEXT', 'TOOLDETAIL', 'TOOLRESULT-TEXT', 'SIDECHAIN-TEXT', 'COMPACT-TEXT', 'TASKNOTE-TEXT'])
    assert.ok(!all.includes(hidden), hidden);
  const items = pages.flatMap(p => p.items);
  assert.deepEqual(items.map(i => [i.record, i.text, i.redacted ?? false]), [
    ['user_message', `My key is ${REDACTED}, keep it`, true],
    ['progress', `Checking ${REDACTED} now.`, true],
    ['assistant_message', 'Pick one:', false],
    ['reply_card', `- Use ${REDACTED}\n- Skip`, true],
  ]);
  assert.deepEqual(items[3].options, [`Use ${REDACTED}`, 'Skip']);
  // the task notification's follow-up reply is its own turn, so this reply is the latest final
  const latest = await r.read(base);
  assert.deepEqual(latest.body.items.map(i => i.record), ['final_part', 'reply_card']);
});

test('11. reading changes nothing: a read-only transcript in a read-only folder', async t => {
  const dir = tmp(t), file = path.join(dir, 's.jsonl'), lines = [];
  for (let i = 0; i < 40; i++) lines.push(...turn({ user: `q${i}`, progress: `p${i}`, final: `a${i} ` + 'z'.repeat(3000) }).lines);
  write(file, lines);
  fs.chmodSync(file, 0o444); fs.chmodSync(dir, 0o555);
  const before = { stat: fs.statSync(file), hash: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), list: fs.readdirSync(dir) };
  const r = reader(), base = { principal: 'p', session: 's11', engine: 'claude', load: () => claudeOutputRecords(file) };
  const h = await readAll(r, { ...base, mode: 'history', limit: 50 });
  const lf = await readAll(r, base);
  assert.equal(h.flatMap(p => p.items).filter(i => i.record === 'user_message').length, 40);
  assert.equal(lf[0].status, 'ok');
  const after = fs.statSync(file);
  assert.equal(after.mtimeMs, before.stat.mtimeMs);
  assert.equal(after.size, before.stat.size);
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), before.hash);
  assert.deepEqual(fs.readdirSync(dir), before.list);
});
