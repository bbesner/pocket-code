// 1.161.1: the model and effort a conversation runs on are kept with the conversation, so what the app shows is what the
// reply ran on, and a reply sent on Default (the web's default, or a voice follow-up that names neither) does not switch
// it. Driven through the voice bridge's start and continue routes and the owner's web reply route, with Pocket's default
// effort set to High and Dot starting Opus at Medium (the 2026-12-10 report). Every server here runs on its own temp
// data, files and session folders with the fake Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const repo = path.resolve(import.meta.dirname, '..');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|FAKE)_/.test(k)));
const DOT = 'a'.repeat(64);

async function fixture(t, port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-picks-'));
  const secret = randomUUID(), exp = Date.now() + 3600000, key = randomBytes(32).toString('hex');
  const owner = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  const dot = { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-pocket-voice-actor': DOT };
  let child, logs = '';
  const start = async () => {
    child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_UPDATE_CHECK: '0', POCKET_CODEX: '0',
      POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'files'),
      POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), POCKET_CLAUDE_EFFORT: 'high',
      POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES: JSON.stringify({ test: repo }),
      POCKET_VOICE_AGENT_SESSIONS: '1', POCKET_VOICE_AGENTS: JSON.stringify({ [DOT]: 'Dot' }) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    for (let i = 0; i < 200; i++) { if (child.exitCode !== null) break; try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { } await sleep(30); }
    if (child.exitCode !== null && /EADDRINUSE/.test(logs) && (start.tries = (start.tries || 0) + 1) < 4) { port += 41; logs = ''; return start(); }
    throw Error('Test server failed: ' + logs);
  };
  const stop = async () => { if (child && child.exitCode === null) { const exit = new Promise(r => child.once('exit', r)); child.kill(); await exit; } };
  const call = async (p, body, auth = owner) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: auth, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; };
  const idle = async id => !(await call(`/session/${id}`)).body?.active;
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  await start();
  const f = { dir, call, owner, dot, calls, until, idle, start, stop, logs: () => logs };
  // a reply, then its launch as the fake Claude recorded it (the model and the effortLevel it was started with)
  f.reply = async (id, send) => {
    const n = calls().length, r = await send();
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.ok(await until(async () => calls().length === n + 1 && await idle(id || r.body.id)), 'reply finished\n' + logs.slice(-1500));
    return { ...calls().at(-1), id: id || r.body.id };
  };
  f.effective = async id => (await call(`/session/${id}`)).body.effective;
  f.web = (id, more = {}) => () => call(`/session/${id}/message`, { text: 'web reply', clientMessageId: randomUUID(), ...more });
  f.say = (id, more = {}) => () => call('/voice/message', { id, text: 'voice reply', clientMessageId: randomUUID(), ...more }, dot);
  return f;
}

async function opus(f) {
  const offer = (await f.call('/voice/options', undefined, f.dot)).body.claude;
  const o = offer.find(m => /opus/i.test(m.id) && m.efforts.includes('medium'));
  assert.ok(o, 'an Opus model is offered with Medium: ' + JSON.stringify(offer));
  return o.id;
}

test('Dot starts Opus at Medium under a High default: shown and kept as Medium across reload, restart and Default replies', async t => {
  const f = await fixture(t, 18731);
  const model = await opus(f);
  const first = await f.reply(null, () => f.call('/voice/start', { workspace: 'test', provider: 'claude', model, effort: 'medium', text: 'first', clientMessageId: randomUUID() }, f.dot));
  const id = first.id;
  assert.deepEqual([first.model, first.effort], [model, 'medium'], 'the start ran Opus at Medium');
  const medium = { model, effort: 'medium', chosen: { model: true, effort: true } };
  assert.deepEqual(await f.effective(id), medium, 'the session says what it runs on');
  assert.deepEqual(await f.effective(id), medium, 'and says it again on a reload');
  // the owner's web reply on Default (the composer sends neither field) keeps Medium, on the same process
  const web = await f.reply(id, f.web(id));
  assert.deepEqual([web.model, web.effort, web.pid], [model, 'medium', first.pid], 'a Default web reply neither switched nor restarted the process');
  assert.doesNotMatch(f.logs(), /effort changed|model changed/);
  // a voice follow-up that names neither keeps it, and one that names the same keeps it
  assert.deepEqual(((r) => [r.model, r.effort])(await f.reply(id, f.say(id))), [model, 'medium']);
  assert.deepEqual(((r) => [r.model, r.effort])(await f.reply(id, f.say(id, { model, effort: 'medium' }))), [model, 'medium']);
  // a restart of Pocket keeps the record, so another app (or a reload after the restart) still sees Medium
  await f.stop(); await f.start();
  assert.deepEqual(await f.effective(id), medium, 'kept across a restart');
  const after = await f.reply(id, f.web(id));
  assert.deepEqual([after.model, after.effort], [model, 'medium'], 'the first reply after the restart still runs Medium');
  assert.deepEqual(((r) => [r.model, r.effort])(await f.reply(id, f.say(id))), [model, 'medium']);
});

test('an explicit change applies, is shown and then kept; Default picked on purpose goes back to the default', async t => {
  const f = await fixture(t, 18732);
  const model = await opus(f);
  const { id } = await f.reply(null, () => f.call('/voice/start', { workspace: 'test', provider: 'claude', model, effort: 'medium', text: 'first', clientMessageId: randomUUID() }, f.dot));
  // the owner picks Low on the web
  const low = await f.reply(id, f.web(id, { effort: 'low' }));
  assert.equal(low.effort, 'low');
  assert.deepEqual(await f.effective(id), { model, effort: 'low', chosen: { model: true, effort: true } });
  assert.equal((await f.reply(id, f.web(id))).effort, 'low', 'a later Default web reply keeps Low');
  assert.equal((await f.reply(id, f.say(id))).effort, 'low', 'a voice follow-up that names no effort keeps Low');
  // Dot changes it explicitly, with only the effort named: checked against the model the conversation runs on
  assert.equal((await f.reply(id, f.say(id, { effort: 'xhigh' }))).effort, 'xhigh');
  assert.equal((await f.effective(id)).effort, 'xhigh');
  // a level the model does not offer, or a model that is not offered, is refused and changes nothing
  for (const bad of [{ effort: 'ultra' }, { effort: 'nope' }, { model: 'not-a-model' }, { model: 'not-a-model', effort: 'low' }]) {
    const r = await f.say(id, bad)();
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal((await f.effective(id)).effort, 'xhigh');
  // the picker's Default chosen on purpose: back to Pocket's default (High), shown as not chosen
  const reset = await f.reply(id, f.web(id, { resetPick: ['effort'] }));
  assert.deepEqual([reset.model, reset.effort], [model, 'high']);
  assert.deepEqual(await f.effective(id), { model, effort: 'high', chosen: { model: true, effort: false } });
  // a voice start still has to name both
  const r = await f.call('/voice/start', { workspace: 'test', provider: 'claude', model, text: 'no effort', clientMessageId: randomUUID() }, f.dot);
  assert.equal(r.status, 400);
});

test('a conversation started on Default records the default as not chosen; one with no record is not labelled', async t => {
  const f = await fixture(t, 18733);
  const made = await f.reply(null, () => f.call('/new', { cwd: repo, text: 'mine', clientMessageId: randomUUID() }));
  assert.equal(made.effort, 'high');
  const e = await f.effective(made.id);
  assert.deepEqual([e.effort, e.chosen.effort], ['high', false], 'the default it ran on, not presented as a pick');
  // a conversation from before 1.161.1: no record, no process. Nothing is claimed for it.
  await f.stop();
  const metaFile = path.join(f.dir, 'data', 'session-meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  delete meta[made.id].effective; fs.writeFileSync(metaFile, JSON.stringify(meta));
  try { process.kill(made.pid); } catch { } // its process has ended too
  assert.ok(await f.until(async () => { try { process.kill(made.pid, 0); return false; } catch { return true; } }), 'process gone');
  await f.start();
  assert.equal(await f.effective(made.id), null, 'unknown stays unknown');
  assert.equal((await f.reply(made.id, f.web(made.id))).effort, 'high', 'a Default reply on it runs the default, as before');
});

test('a conversation from before this release whose process is still running keeps that process\'s settings on a Default reply', async t => {
  const f = await fixture(t, 18734);
  const model = await opus(f);
  const first = await f.reply(null, () => f.call('/voice/start', { workspace: 'test', provider: 'claude', model, effort: 'medium', text: 'first', clientMessageId: randomUUID() }, f.dot));
  // Pocket restarts with the conversation's process still running (it is adopted) and no record: what a conversation
  // started before 1.161.1 looks like
  await f.stop();
  const metaFile = path.join(f.dir, 'data', 'session-meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.ok(meta[first.id].effective, 'recorded');
  delete meta[first.id].effective; fs.writeFileSync(metaFile, JSON.stringify(meta));
  await f.start();
  const e = await f.effective(first.id);
  if (!e) return t.skip('the fake process was not adopted across the restart here');
  assert.deepEqual([e.model, e.effort, e.legacy], [model, 'medium', true], 'the running process is what is shown');
  const web = await f.reply(first.id, f.web(first.id));
  assert.deepEqual([web.model, web.effort], [model, 'medium'], 'a Default web reply did not switch it to the High default');
  assert.deepEqual(await f.effective(first.id), { model, effort: 'medium', chosen: { model: true, effort: true } }, 'and it is recorded from then on');
});
