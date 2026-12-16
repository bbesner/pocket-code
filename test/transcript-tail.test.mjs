// 1.164.1: a Claude transcript is read once, then only what was added (transcript-tail.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscriptTail, readLinesFrom } from '../transcript-tail.mjs';
import { normalizeLine } from '../claude-transcript.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const user = t => JSON.stringify({ type: 'user', message: { content: t } }) + '\n';
const asst = t => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } }) + '\n';
const texts = r => r.msgs.map(m => m.text ?? m.blocks[0].text);
let n = 0; const fresh = body => { const f = path.join(dir, `${++n}.jsonl`); fs.writeFileSync(f, body); return f; };
const counted = () => { const c = { lines: 0 }; return [c, new TranscriptTail({ normalize: o => { c.lines++; return normalizeLine(o); }, keep: 6, files: 2 })]; };

test('an unchanged file is not parsed again, and an added line is the only one read', async () => {
  const [c, t] = counted(), f = fresh(user('one') + asst('two'));
  assert.deepEqual(texts(await t.read(f, 6)), ['one', 'two']); assert.equal(c.lines, 2);
  assert.deepEqual(texts(await t.read(f, 6)), ['one', 'two']); assert.equal(c.lines, 2);
  fs.appendFileSync(f, user('three é 🙂'));
  const r = await t.read(f, 6);
  assert.deepEqual(texts(r), ['one', 'two', 'three é 🙂']); assert.equal(r.total, 3); assert.equal(c.lines, 3);
});
test('only the newest are kept, the total counts them all, and fewer can be asked for', async () => {
  const [, t] = counted(), f = fresh(Array.from({ length: 30 }, (_, i) => user('m' + i)).join(''));
  let r = await t.read(f, 6); assert.equal(r.total, 30); assert.deepEqual(texts(r), ['m24', 'm25', 'm26', 'm27', 'm28', 'm29']);
  fs.appendFileSync(f, user('m30')); r = await t.read(f, 2); assert.equal(r.total, 31); assert.deepEqual(texts(r), ['m29', 'm30']);
});
test('a line still being written is not lost or counted twice', async () => {
  const [, t] = counted(), line = user('second'), f = fresh(user('first') + line.slice(0, 20));
  assert.deepEqual(texts(await t.read(f, 6)), ['first']);
  fs.appendFileSync(f, line.slice(20, -1)); let r = await t.read(f, 6);      // whole, its newline not there yet
  assert.deepEqual(texts(r), ['first', 'second']); assert.equal(r.total, 2);
  fs.appendFileSync(f, '\n'); r = await t.read(f, 6); assert.deepEqual(texts(r), ['first', 'second']); assert.equal(r.total, 2);
});
test('a file cut short, rewritten in place or replaced is read from the start', async () => {
  const [, t] = counted(), f = fresh(user('aaaa') + user('bbbb')); await t.read(f, 6);
  fs.writeFileSync(f, user('short')); assert.deepEqual(texts(await t.read(f, 6)), ['short']);
  fs.writeFileSync(f, user('other') + user('added')); assert.deepEqual(texts(await t.read(f, 6)), ['other', 'added']);
  const g = fresh(user('other') + user('added') + user('swapped')); fs.renameSync(g, f);
  assert.deepEqual(texts(await t.read(f, 6)), ['other', 'added', 'swapped']);
  fs.unlinkSync(f); await assert.rejects(t.read(f, 6)); fs.writeFileSync(f, user('back')); assert.deepEqual(texts(await t.read(f, 6)), ['back']);
});
test('bad lines cost themselves only; reads at once agree; a caller cannot change what is kept; old files drop out', async () => {
  const [, t] = counted(), f = fresh('{bad\n\n' + user('ok') + asst('reply'));
  const [a, b] = await Promise.all([t.read(f, 6), t.read(f, 6)]); assert.deepEqual(a, b); assert.equal(a.total, 2);
  a.msgs[1].blocks.push({ t: 'text', text: 'x' }); a.msgs[0].text = 'y';
  const again = await t.read(f, 6); assert.equal(again.msgs[1].blocks.length, 1); assert.equal(again.msgs[0].text, 'ok');
  await t.read(fresh(user('p')), 6); await t.read(fresh(user('q')), 6); assert.equal(t.held.size, 2); assert.ok(!t.held.has(f));
});
test('a line longer than the read size, split inside a character, arrives whole', async () => {
  const big = '🙂é'.repeat(400_000), f = fresh(user(big) + user('after')), got = [];
  const { offset, rest } = await readLinesFrom(f, 0, l => got.push(JSON.parse(l).message.content));
  assert.equal(got[0], big); assert.equal(got[1], 'after'); assert.equal(offset, fs.statSync(f).size); assert.equal(rest, '');
});
