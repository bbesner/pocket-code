// GET /api/voice/session-output through the server: who may read, what comes back, and that reading changes nothing.
// The reader itself (paging, cursors, finality per engine) is covered in session-output.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const repo = path.resolve(import.meta.dirname, '..');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const DOT = 'a'.repeat(64), ARI = 'b'.repeat(64), STRANGER = 'c'.repeat(64);
const UNAVAILABLE = { error: 'Pocket conversation unavailable.', code: 'unavailable' };
const FAKE_KEY = 'sk-ant-api03-' + 'Zq7'.repeat(32); // shaped like a key; not one
const PLAN = '## Proposed v1\n\n| Step | Owner |\n|---|---|\n| Fence | Pocket |\n| Poll | Dot |\n\n```js\nconst grant = { version: 3 };\n```\n\nLine one  \nLine two — naïve café ☕';

// A Claude transcript in the shape the CLI writes (message ids and stop reasons), in `folder`.
function transcript(root, id, folder, turns) {
  let n = 0;
  const at = () => new Date(Date.parse('2026-12-01T10:00:00Z') + (n++) * 1000).toISOString();
  const lines = [];
  for (const [user, ...replies] of turns) {
    lines.push({ type: 'user', uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: at(), message: { role: 'user', content: user } });
    replies.forEach((text, i) => {
      const last = i === replies.length - 1, mid = 'msg_' + randomUUID().slice(0, 8);
      lines.push({ type: 'assistant', uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: at(), message: { id: mid, role: 'assistant', stop_reason: last ? 'end_turn' : 'tool_use', content: [{ type: 'text', text }] } });
      if (!last) {
        lines.push({ type: 'assistant', uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: at(), message: { id: mid, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input: { command: 'cat TOOL-DETAIL' } }] } });
        lines.push({ type: 'user', uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu' + (n - 1), content: 'TOOL-RESULT' }] } });
      }
    });
  }
  const dir = path.join(root, 'test-workspace');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, id + '.jsonl');
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

async function fixture(t, port, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sor-'));
  const secret = randomUUID(), exp = Date.now() + 3600000, key = randomBytes(32).toString('hex');
  const owner = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  const as = actor => ({ 'content-type': 'application/json', authorization: 'Bearer ' + key, ...(actor ? { 'x-pocket-voice-actor': actor } : {}) });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sor-outside-'));
  let child, logs = '';
  const start = async (more = {}) => {
    child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
      POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'files'),
      POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
      POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES: JSON.stringify({ test: repo }),
      POCKET_VOICE_SUPERVISORS: JSON.stringify({ [DOT]: 'Dot', [ARI]: 'Ari' }), POCKET_VOICE_SESSION_OUTPUT: '1', ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    for (let i = 0; i < 200; i++) { if (child.exitCode !== null) break; try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { } await sleep(30); }
    if (child.exitCode !== null && /EADDRINUSE/.test(logs) && (start.tries = (start.tries || 0) + 1) < 4) { port += 43; logs = ''; return start(more); }
    throw Error('Test server failed: ' + logs);
  };
  const stop = async () => { if (child && child.exitCode === null) { const exit = new Promise(r => child.once('exit', r)); child.kill(); await exit; } };
  const call = async (p, body, auth = owner) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: auth, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null), text: null }; };
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; };
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
  const root = path.join(dir, 'sessions');
  fs.mkdirSync(root, { recursive: true });
  const f = { dir, root, outside, call, owner, as, until, start, stop, logs: () => logs, dataFile: name => path.join(dir, 'data', name) };
  f.read = (id, q = {}, actor = DOT) => call('/voice/session-output?' + new URLSearchParams({ id, ...q }), undefined, as(actor));
  // every page of one read, in order
  f.all = async (id, q = {}, actor = DOT) => {
    const pages = []; let cursor = null;
    for (let i = 0; i < 400; i++) {
      const r = await f.read(id, { ...q, ...(cursor ? { cursor } : {}) }, actor);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(Buffer.byteLength(JSON.stringify(r.body)) <= 32768, 'a page stays under 32 KiB');
      pages.push(r.body);
      if (!r.body.next_cursor) { assert.equal(r.body.truncated, false); break; }
      assert.equal(r.body.truncated, true);
      cursor = r.body.next_cursor;
    }
    return pages;
  };
  return f;
}
// The text of each message in a set of pages, rejoined where a long one was split across pages.
function joined(pages) {
  const out = new Map();
  for (const p of pages) for (const it of p.items) { const k = it.message_id + '/' + it.part; out.set(k, (out.get(k) || '') + (it.text || '')); }
  return [...out.values()];
}
const tree = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => { const p = path.join(e.parentPath, e.name); return [path.relative(dir, p), fs.statSync(p).mtimeMs, fs.statSync(p).size]; }).sort();

test('off by default: the route answers nobody', async t => {
  const f = await fixture(t, 18531, { POCKET_VOICE_SESSION_OUTPUT: '' });
  const id = randomUUID();
  transcript(f.root, id, repo, [['Plan it', PLAN]]);
  await f.start();
  const r = await f.read(id);
  assert.deepEqual([r.status, r.body], [404, UNAVAILABLE]);
});

test('who may read: an enrolled connector, a voice workspace, and one answer for every refusal', async t => {
  const f = await fixture(t, 18532);
  const id = randomUUID(), elsewhere = randomUUID();
  transcript(f.root, id, repo, [['Plan it', 'Looking at the code.', PLAN]]);
  transcript(f.root, elsewhere, f.outside, [['Private', 'Not for voice.']]);
  await f.start();
  const refusals = { unnamed: await f.read(id, {}, null), stranger: await f.read(id, {}, STRANGER), unknown: await f.read(randomUUID()), notAnId: await f.read('../etc/passwd'),
    otherWorkspace: await f.read(elsewhere), noSuchGrant: await f.read(id, { delegation: randomUUID() }) };
  for (const [name, r] of Object.entries(refusals)) assert.deepEqual([r.status, r.body], [404, UNAVAILABLE], name);
  // neither the owner's cookie nor the loopback CLI token is this capability
  assert.equal((await f.call('/voice/session-output?id=' + id)).status, 404);
  const cli = { authorization: 'Bearer ' + fs.readFileSync(f.dataFile('cli-token'), 'utf8').trim(), 'x-pocket-voice-actor': DOT };
  assert.equal((await f.call('/voice/session-output?id=' + id, undefined, cli)).status, 404);
  assert.equal((await f.call('/voice/session-output?id=' + id, undefined, { ...f.as(DOT), 'x-forwarded-for': '192.0.2.1' })).status, 404);
  const ok = await f.read(id);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.status, ok.body.mode, ok.body.session_id, ok.body.active_turn], ['ok', 'latest_final', id, null]);
  assert.deepEqual(ok.body.items.map(i => [i.record, i.text]), [['final_part', PLAN]], 'the final answer whole, Markdown intact; the progress line is not final');
  assert.ok(!JSON.stringify(ok.body).includes('TOOL-'), 'no tool data');
  assert.equal((await f.read(id, { mode: 'nope' })).status, 400);
  assert.equal((await f.read(id, { cursor: 'garbage' })).body.error, 'invalid_cursor');
  // history: oldest first, labelled
  const hist = await f.read(id, { mode: 'history' });
  assert.deepEqual(hist.body.items.map(i => [i.record, i.role, i.text]), [['user_message', 'user', 'Plan it'], ['progress', 'assistant', 'Looking at the code.'], ['assistant_message', 'assistant', PLAN]]);
});

test('a long history pages under the cap, cursors belong to one connector, and a restart does not break them', async t => {
  const f = await fixture(t, 18533);
  const id = randomUUID(), big = ('Ünïcødé ☕ line with a table | a | b |\n').repeat(4200); // well over 128 KiB of UTF-8
  const turns = Array.from({ length: 220 }, (_, i) => [`question ${i}`, i % 50 === 0 ? `same text` : `answer ${i}`]);
  turns.push(['the big one', big], ['secret', `The key is ${FAKE_KEY} and that is all.`]);
  const file = transcript(f.root, id, repo, turns);
  await f.start();
  const before = fs.readFileSync(file);
  const pages = await f.all(id, { mode: 'history' });
  const texts = joined(pages);
  assert.equal(texts.length, turns.length * 2, 'every message once: no skips, no repeats');
  assert.equal(texts[0], 'question 0');
  assert.equal(texts[turns.length * 2 - 3], big, 'the long reply reassembles exactly across pages');
  assert.ok(pages.length > 20);
  assert.ok(pages[0].items.length <= 20, 'default page size');
  assert.equal((await f.read(id, { mode: 'history', limit: '500' })).body.items.length, 50, 'the most one page holds');
  const flat = JSON.stringify(pages);
  assert.ok(!flat.includes(FAKE_KEY) && !flat.includes(FAKE_KEY.slice(0, 30)), 'the secret is withheld on whatever page it falls');
  assert.ok(texts.at(-1).includes('[sensitive text withheld]'));
  assert.ok(new Set(pages.map(p => p.snapshot.id)).size === 1, 'one pinned snapshot through the whole read');
  // the same cursor again is the same page; another connector cannot use it; nor can another mode or conversation
  const cursor = pages[3].next_cursor, again = await f.read(id, { mode: 'history', cursor });
  assert.deepEqual(again.body, pages[4]);
  assert.deepEqual([(await f.read(id, { mode: 'history', cursor }, ARI)).status, (await f.read(id, { mode: 'history', cursor }, ARI)).body.error], [400, 'invalid_cursor']);
  assert.equal((await f.read(id, { cursor })).body.error, 'invalid_cursor');
  // appended while paging: the pinned read is unchanged
  fs.appendFileSync(file, JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId: id, cwd: repo, timestamp: new Date().toISOString(), message: { role: 'user', content: 'later' } }) + '\n');
  assert.deepEqual((await f.read(id, { mode: 'history', cursor })).body.items, pages[4].items);
  await f.stop(); await f.start();
  assert.deepEqual((await f.read(id, { mode: 'history', cursor })).body.items, pages[4].items, 'after a restart the cursor opens the same page');
  // rewritten history: said so, never a page that silently skips
  fs.writeFileSync(file, before.subarray(before.indexOf('\n') + 1));
  const gone = await f.read(id, { mode: 'history', cursor });
  assert.deepEqual([gone.status, gone.body], [409, { error: 'snapshot_invalidated' }]);
});

test('reading changes nothing, and a reply still running is named beside the last finished one', async t => {
  const f = await fixture(t, 18534);
  const id = randomUUID();
  const file = transcript(f.root, id, repo, [['Plan it', PLAN]]);
  await f.start();
  await f.call('/sessions'); await sleep(300);
  const hash = () => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const skip = n => /(^|\/)(cli-token|cli-url|server\.log|.*\.log|rate|usage)/.test(n);
  const snap = () => tree(path.join(f.dir, 'data')).filter(([n]) => !skip(n)).map(([n, , size]) => n + ':' + size), h0 = hash(), d0 = snap();
  for (const q of [{}, { mode: 'history' }, { mode: 'history', limit: '1' }]) await f.all(id, q);
  assert.equal(hash(), h0, 'the transcript is untouched');
  assert.deepEqual(snap(), d0, 'no seen marker, snapshot or cache written');
  const row = (await f.call('/sessions')).body.sessions.find(s => s.id === id);
  assert.ok(row && !row.seenAt, 'still unread for the owner');
  // the owner starts a reply that does not finish: the read names it and returns the previous final answer
  assert.equal((await f.call(`/session/${id}/message`, { text: '__HANG__', clientMessageId: randomUUID() })).status, 202);
  assert.ok(await f.until(async () => (await f.call(`/session/${id}`)).body.active === true));
  await sleep(400);
  const during = await f.read(id);
  assert.equal(during.status, 200, JSON.stringify(during.body));
  assert.equal(during.body.active_turn?.state, 'running', JSON.stringify(during.body.active_turn));
  assert.deepEqual(during.body.items.map(i => i.text), [PLAN], 'the previous settled reply');
  const hist = joined(await f.all(id, { mode: 'history' }));
  assert.deepEqual(hist, ['Plan it', PLAN], 'history stops at the settled boundary');
  await f.call(`/session/${id}/stop`, {});
});

test('a read that names a delegation is held to that grant, page by page', async t => {
  const f = await fixture(t, 18535, { POCKET_VOICE_SUPERVISION: 'read' });
  const id = randomUUID();
  transcript(f.root, id, repo, Array.from({ length: 30 }, (_, i) => [`q${i}`, `a${i}`]));
  await f.start();
  const asked = await f.call('/voice/supervision', { action: 'begin', id, requestId: randomUUID(), terms: { goal: 'Watch it', finishLine: 'Done card', evidence: 'The Complete card' } }, f.as(DOT));
  assert.equal(asked.status, 202, JSON.stringify(asked.body));
  const delegation = asked.body.delegation_id;
  assert.deepEqual((await f.read(id, { delegation })).body, UNAVAILABLE, 'a request the owner has not allowed opens nothing');
  assert.equal((await f.call(`/session/${id}/supervision/${delegation}/decision`, { decision: 'allow' })).status, 200);
  const first = await f.read(id, { mode: 'history', delegation });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.next_cursor);
  assert.deepEqual((await f.read(id, { mode: 'history', delegation }, ARI)).body, UNAVAILABLE, 'another connector cannot borrow the grant');
  assert.equal((await f.call(`/session/${id}/supervision/take-back`, {})).body.took, true);
  const next = await f.read(id, { mode: 'history', delegation, cursor: first.body.next_cursor });
  assert.deepEqual([next.status, next.body], [404, UNAVAILABLE], 'the next page is refused once the owner has taken it back');
  assert.equal((await f.read(id, { mode: 'history', cursor: first.body.next_cursor })).status, 200, 'the connector\'s own chat read, with no delegation, is unaffected');
});
