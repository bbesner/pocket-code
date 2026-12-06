// 1.158 Cross-engine side chat: the side chat runs on the agent and model the person picks, which may not be the
// conversation's own. The same agent forks (a copy of the conversation); another agent, or an OpenRouter or Antigravity
// conversation, starts fresh with Pocket's snapshot. Fake CLIs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { sideChatArgs, codexSideStart, codexSideFork, sideNoteMessage, sideNoteHead, SIDE_NOTE_HEAD, sideSinceText, sideNote, SNAP_BRIEF, SIDE_BRIEF, CODEX_SIDE_PROMPT } from '../sidechat.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const repo = path.resolve(import.meta.dirname, '..');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|GEMINI|GOOGLE)_/.test(k)));
const msg = (text, extra = {}) => ({ text, clientMessageId: randomUUID(), ...extra });
const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const DRAFT = 'Use the staging database for this run, not production.';

// ---------- unit ----------
test('sideChatArgs: a fork resumes the parent; a fresh side chat has no history, its own instructions, model and effort', () => {
  const fork = sideChatArgs({ parentId: 'p-1', model: 'claude-test', effort: 'high', budgetUsd: 2 });
  assert.deepEqual(fork.slice(fork.indexOf('--resume'), fork.indexOf('--resume') + 3), ['--resume', 'p-1', '--fork-session']);
  assert.deepEqual(JSON.parse(fork[fork.indexOf('--settings') + 1]), { disableAllHooks: true, effortLevel: 'high' });
  assert.match(fork[fork.indexOf('--append-system-prompt') + 1], /^You are the side chat for the conversation above/);
  const fresh = sideChatArgs({ parentId: 'cx:abc', model: 'claude-other', effort: 'ultra', budgetUsd: 2, fork: false, snap: { who: 'Codex · GPT-6 Sol', cwd: '/w', branch: true } });
  assert.ok(!fresh.includes('--resume') && !fresh.includes('--fork-session') && !fresh.includes('cx:abc'), 'nothing to resume');
  for (const f of ['--no-session-persistence', '--strict-mcp-config']) assert.ok(fresh.includes(f), f);
  assert.equal(fresh[fresh.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.equal(fresh[fresh.indexOf('--model') + 1], 'claude-other');
  assert.deepEqual(JSON.parse(fresh[fresh.indexOf('--settings') + 1]), { disableAllHooks: true }, 'an effort Claude does not take is left to the CLI');
  const sys = fresh[fresh.indexOf('--append-system-prompt') + 1];
  assert.match(sys, /another agent \(Codex · GPT-6 Sol\) working in \/w/);
  assert.match(sys, /read the files in \/w yourself/);
  assert.match(sys, /suggest Branch/);
  const noBranch = sideChatArgs({ parentId: 'agy:x', fork: false, snap: { who: 'A\u2028B', branch: false } });
  assert.doesNotMatch(noBranch.at(-1), /Branch|\u2028/, 'no Branch offered where there is none, no line separators');
});

test('codexSideStart: a fresh Codex side chat is ephemeral, read-only, never asks, with MCP off and the snapshot instructions', () => {
  const cfg = { 'features.apps': false, mcp_servers: { m: { enabled: false } } };
  const s = codexSideStart('/w', cfg, { model: 'gpt-x', snap: { who: 'Claude Code · Opus', cwd: '/w' } });
  assert.deepEqual({ ...s, developerInstructions: undefined }, { ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: undefined, config: cfg, cwd: '/w', model: 'gpt-x' });
  assert.match(s.developerInstructions, /another agent \(Claude Code · Opus\) working in \/w/);
  assert.match(s.developerInstructions, /The sandbox is read-only/);
  assert.equal(codexSideStart(null, {}).cwd, undefined); assert.equal(codexSideStart(null, {}).model, undefined);
  const f = codexSideFork('t1', cfg, { model: 'gpt-y' });
  assert.equal(f.developerInstructions, CODEX_SIDE_PROMPT); assert.equal(f.model, 'gpt-y'); assert.equal(f.threadId, 't1');
});

test('sideNoteMessage: a note drafted on another agent names it; the page reads both forms', () => {
  assert.equal(sideNoteMessage('Do it.'), SIDE_NOTE_HEAD + '\n\nDo it.');
  assert.equal(sideNoteMessage('Do it.', 'Codex · GPT-6 Sol'), "Note sent from Pocket Code's side chat (Codex · GPT-6 Sol), where I was asking about this conversation:\n\nDo it.");
  assert.equal(sideNoteHead('A (b)\nc'), "Note sent from Pocket Code's side chat (A b c), where I was asking about this conversation:", 'no brackets or line breaks');
  const src = fs.readFileSync(path.join(repo, 'public/app.js'), 'utf8').match(/const SIDE_NOTE_LINE = (\/.*\/);/);
  assert.ok(src, 'public/app.js reads the line');
  const re = eval(src[1]);
  assert.equal(sideNoteMessage('x').match(re)[1], undefined);
  assert.equal(sideNoteMessage('x', 'Codex · GPT-6 Sol').match(re)[1], 'Codex · GPT-6 Sol');
  assert.equal(sideNoteMessage('x', 'Codex').replace(re, ''), 'x');
});

test('sideSinceText keepFirst and sideNote with a snapshot', () => {
  const msgs = [{ role: 'user', text: 'The goal: move the cameras' }];
  for (let i = 0; i < 50; i++) msgs.push({ role: 'assistant', blocks: [{ t: 'text', text: 'step ' + i + ' ' + 'x'.repeat(80) }] });
  const s = sideSinceText(msgs, 1000, { keepFirst: true });
  assert.ok(s.text.startsWith('The person wrote: The goal: move the cameras\n('), s.text.slice(0, 120));
  assert.match(s.text, /lines in between left out for length\)/);
  assert.match(s.text, /step 49/); assert.doesNotMatch(s.text, /step 0 /);
  assert.equal(s.lines, 51);
  const plain = sideSinceText(msgs, 1000);
  assert.doesNotMatch(plain.text, /The goal/); assert.match(plain.text, /^\(\d+ earlier lines left out for length\)/);

  const first = sideNote({ first: true, state: { kind: 'finished' }, snapshot: { about: ['Agent: Codex · GPT-6 Sol', 'Folder: /w'], since: s } });
  assert.ok(first.startsWith(SNAP_BRIEF));
  assert.match(first, /About the conversation:\n- Agent: Codex · GPT-6 Sol\n- Folder: \/w\n/);
  assert.match(first, /The conversation so far, oldest first \(tool output and long text shortened\):\nThe person wrote: The goal/);
  assert.doesNotMatch(first, /copy above/);
  assert.match(sideNote({ first: true, state: {}, snapshot: null }), /could not read the conversation's messages/);
  assert.match(sideNote({ first: true, state: {}, snapshot: { about: [], since: sideSinceText([]) } }), /no messages yet/);
  assert.ok(sideNote({ first: true, state: {} }).startsWith(SIDE_BRIEF), 'a fork is unchanged');
});

// ---------- HTTP ----------
async function fixture(t, port, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sidex-'));
  const secret = randomUUID(), exp = Date.now() + 3600000;
  const headers = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  const codexHome = path.join(dir, 'codex-home'); fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-test"\n\n[mcp_servers.memstem]\ncommand = "memstem"\n');
  const home = path.join(dir, 'home'); fs.mkdirSync(home);
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), HOME: home, POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'docs'),
    POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), CODEX_HOME: codexHome, ...extraEnv } });
  let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  t.after(async () => { if (child.exitCode === null) { const e = new Promise(r => child.once('exit', r)); child.kill(); await e; } await sleep(300); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  for (let i = 0; i < 200; i++) { if (child.exitCode !== null) break; try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } await sleep(30); }
  const call = async (p, body, method) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const until = async (fn, ms = 8000, what = 'condition') => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('timed out waiting for ' + what + '; log tail: ' + logs.slice(-1500)); };
  const idle = id => until(async () => { const b = (await call('/session/' + encodeURIComponent(id))).body; return b && b.active === false ? b : null; }, 12000, 'the reply to end');
  const events = async (side, stop) => {
    const ac = new AbortController(), seen = [], timer = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/side/${side}/events?from=0`, { headers, signal: ac.signal }); const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read(); if (done) return seen; buf += dec.decode(value, { stream: true }); let i;
        while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').find(l => l.startsWith('data: ')); buf = buf.slice(i + 2); if (!d) continue; const ev = JSON.parse(d.slice(6)); seen.push(ev); if (stop(ev, seen)) { ac.abort(); return seen; } }
      }
    } catch (e) { if (e.name === 'AbortError') return seen; throw e; } finally { clearTimeout(timer); }
  };
  fs.mkdirSync(path.join(dir, 'sessions', 'test-workspace'), { recursive: true });
  return { dir, call, until, idle, events, logs: () => logs };
}

test('HTTP: a Claude conversation with a Codex side chat: a fresh, read-only thread with the snapshot, then what is new', async t => {
  const f = await fixture(t, 18892);
  const parent = (await f.call('/new', { cwd: repo, ...msg('Move the lobby cameras to the new NVR') })).body.id;
  await f.idle(parent);
  const g = (await f.call(`/session/${parent}/side`)).body;
  assert.deepEqual(g.guests.map(x => x.id), ['claude', 'codex']); assert.equal(g.parent, 'claude'); assert.equal(g.guest, 'claude');
  // the picks it refuses, before anything starts
  for (const [what, body] of [['an agent that cannot be a guest', { provider: 'acp' }], ['a Claude model on Codex', { provider: 'codex', model: 'claude-opus-5-5' }],
    ['an effort only Codex has, on Claude', { provider: 'claude', effort: 'ultra' }], ['a made-up effort', { provider: 'claude', effort: 'turbo' }], ['a model with odd characters', { provider: 'codex', model: 'gpt x;rm' }]]) {
    const r = await f.call(`/session/${parent}/side`, { text: 'hi', ...body });
    assert.equal(r.status, 400, what + ': ' + JSON.stringify(r.body));
  }
  assert.equal(lines(path.join(f.dir, 'calls.threads')).filter(x => x.side).length, 0, 'nothing started for a refused pick');

  const s = await f.call(`/session/${parent}/side`, { text: 'What is it doing?', provider: 'codex', model: 'gpt-test-2', effort: 'high' });
  assert.equal(s.status, 202, JSON.stringify(s.body));
  assert.equal(s.body.provider, 'codex'); assert.equal(s.body.mode, 'snapshot'); assert.equal(s.body.effort, 'high'); assert.match(s.body.label, /^Codex/);
  await f.events(s.body.side, e => e.type === 'result');
  const start = lines(path.join(f.dir, 'calls.threads')).filter(x => x.side);
  assert.equal(start.length, 1); assert.equal(start[0].method, 'thread/start');
  assert.deepEqual([start[0].ephemeral, start[0].sandbox, start[0].approvalPolicy, start[0].model], [true, 'read-only', 'never', 'gpt-test-2']);
  assert.deepEqual(start[0].config, { 'features.apps': false, mcp_servers: { memstem: { enabled: false } } }, 'MCP servers and apps off');
  assert.equal(lines(path.join(f.dir, 'calls.forks')).length, 0, 'no fork of a Claude conversation into Codex');
  const sideThread = () => lines(path.join(f.dir, 'calls.codex')).filter(x => x.text.startsWith('<pocket-side-chat>'));
  const q1 = sideThread()[0];
  assert.equal(q1.effort, 'high'); // the model was set when the thread started
  assert.ok(q1.text.startsWith('<pocket-side-chat>\n' + SNAP_BRIEF), q1.text.slice(0, 200));
  assert.match(q1.text, /- Agent: Claude Code/); assert.match(q1.text, new RegExp('- Folder: ' + repo.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
  assert.match(q1.text, /The conversation so far, oldest first[^\n]*\nThe person wrote: Move the lobby cameras to the new NVR\n/);
  assert.match(q1.text, /<\/pocket-side-chat>\n\nWhat is it doing\?$/);
  // the conversation takes another turn; the next question hears only that
  assert.equal((await f.call(`/session/${parent}/message`, msg('Now label them'))).status, 202);
  await f.idle(parent);
  assert.equal((await f.call(`/session/${parent}/side`, { text: 'And now?', side: s.body.side, provider: 'claude' })).status, 202, 'a pick sent with a later question is ignored');
  await f.events(s.body.side, (e, all) => all.filter(x => x.type === 'result').length === 2);
  const q2 = sideThread()[1];
  assert.match(q2.text, /Since you last looked, oldest first:\nThe person wrote: Now label them\n/);
  assert.doesNotMatch(q2.text, /Move the lobby cameras|About the conversation/);
  assert.equal(lines(path.join(f.dir, 'calls.threads')).filter(x => x.side).length, 1, 'still the one thread');
  const view = (await f.call(`/session/${parent}/side`)).body.chat;
  assert.deepEqual([view.provider, view.mode, view.effort, view.model], ['codex', 'snapshot', 'high', 'gpt-test'], 'the model Codex says it runs (the fake always answers gpt-test)');
  assert.doesNotMatch(f.logs(), /could not read the conversation|side chat note failed/);
});

test('HTTP: a Codex conversation with a Claude side chat starts fresh; a drafted note says which agent it came from', async t => {
  const f = await fixture(t, 18893);
  const parent = (await f.call('/new', { cwd: repo, provider: 'codex', ...msg('Plan the camera rollout') })).body.id;
  await f.idle(parent);
  assert.equal((await f.call(`/session/${parent}/side`)).body.guest, 'codex', 'the conversation\'s own agent by default');
  const s = await f.call(`/session/${parent}/side`, { text: 'Tell it to use staging __SIDEDRAFT__', provider: 'claude', effort: 'low' });
  assert.equal(s.status, 202, JSON.stringify(s.body)); assert.equal(s.body.mode, 'snapshot'); assert.equal(s.body.provider, 'claude');
  const seen = await f.events(s.body.side, e => e.type === 'result');
  assert.deepEqual(seen.find(e => e.type === 'assistant').msg.blocks.at(-1), { t: 'note', text: DRAFT, id: 'n1' });
  const call = lines(path.join(f.dir, 'calls.side'))[0];
  assert.equal(call.fresh, true); assert.equal(call.parent, null); assert.ok(!call.args.includes('--resume'));
  assert.equal(JSON.parse(call.args[call.args.indexOf('--settings') + 1]).effortLevel, 'low');
  assert.equal(call.cwd, repo, 'it reads the conversation\'s folder');
  const input = lines(path.join(f.dir, 'calls.side-input'))[0].full;
  assert.match(input, /- Agent: Codex/); assert.match(input, /The conversation so far[^\n]*\nIt said: Codex test response\./); // the fake keeps no user messages
  const sent = await f.call(`/session/${parent}/side/note`, { text: DRAFT, how: 'start', note: 'n1', side: s.body.side, clientMessageId: randomUUID() });
  assert.equal(sent.status, 202, JSON.stringify(sent.body)); assert.equal(sent.body.outcome, 'started');
  await f.until(() => lines(path.join(f.dir, 'calls.codex')).some(x => x.threadId === parent.slice(3) && x.text.includes(DRAFT)), 8000, 'the note to reach the conversation');
  const turn = lines(path.join(f.dir, 'calls.codex')).find(x => x.threadId === parent.slice(3) && x.text.includes(DRAFT));
  assert.match(turn.text, /^Note sent from Pocket Code's side chat \(Claude Code[^)]*\), where I was asking about this conversation:\n\nUse the staging/);
});

test('HTTP: the same agent still forks, with the model picked', async t => {
  const f = await fixture(t, 18894);
  const parent = (await f.call('/new', { cwd: repo, provider: 'codex', ...msg('Plan the camera rollout') })).body.id;
  await f.idle(parent);
  const s = await f.call(`/session/${parent}/side`, { text: 'Why?', provider: 'codex', model: 'gpt-test-3', effort: 'low' });
  assert.equal(s.status, 202, JSON.stringify(s.body)); assert.equal(s.body.mode, 'fork');
  await f.events(s.body.side, e => e.type === 'result');
  const fork = lines(path.join(f.dir, 'calls.forks')).at(-1);
  assert.equal(fork.threadId, parent.slice(3)); assert.equal(fork.ephemeral, true); assert.equal(fork.side, true);
  const q = lines(path.join(f.dir, 'calls.codex')).find(x => x.text.startsWith('<pocket-side-chat>'));
  assert.equal(q.effort, 'low');
  assert.match(q.text, /The copy above was taken just now/);
});

test('HTTP: an Antigravity conversation gets a Claude side chat; a note goes now or starts a reply, never after', async t => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sidex-agy-'));
  t.after(() => fs.rmSync(store, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const f = await fixture(t, 18895, { POCKET_CODEX: '0', POCKET_AGY_ENABLE: '1', POCKET_AGY_CMD: path.join(repo, 'test/fake-agy.mjs'), FAKE_AGY_STORE: store });
  const start = await f.call('/new', { provider: 'antigravity', cwd: repo, text: 'Audit the camera list __NOASK__', model: 'gemini-4-neon' });
  assert.equal(start.status, 202, JSON.stringify(start.body));
  const id = start.body.id, e = encodeURIComponent(id);
  await f.idle(id);
  const g = (await f.call(`/session/${e}/side`)).body;
  assert.equal(g.enabled, true); assert.equal(g.parent, 'antigravity'); assert.equal(g.guest, 'claude'); assert.deepEqual(g.guests.map(x => x.id), ['claude']);
  const s = await f.call(`/session/${e}/side`, { text: 'Tell it to use staging __SIDEDRAFT__' });
  assert.equal(s.status, 202, JSON.stringify(s.body)); assert.equal(s.body.mode, 'snapshot');
  await f.events(s.body.side, ev => ev.type === 'result');
  const call = lines(path.join(f.dir, 'calls.side'))[0];
  assert.equal(call.fresh, true);
  const sys = call.args[call.args.indexOf('--append-system-prompt') + 1];
  assert.match(sys, /another agent \(Antigravity/); assert.doesNotMatch(sys, /suggest Branch/, 'Antigravity has no Branch');
  const input = lines(path.join(f.dir, 'calls.side-input'))[0].full;
  assert.match(input, /The person wrote: Audit the camera list/);
  // a reply that runs until stopped: Send now goes in; After this reply is refused, there is no queue
  assert.equal((await f.call(`/session/${e}/message`, { text: 'long one __HANG__', approvalMode: 'full' })).status, 202);
  await f.until(async () => (await f.call(`/session/${e}`)).body?.active, 8000, 'the reply to start');
  const after = await f.call(`/session/${e}/side/note`, { text: DRAFT, how: 'after', note: 'n1', side: s.body.side });
  assert.equal(after.status, 409); assert.equal(after.body.code, 'no-queue');
  const now = await f.call(`/session/${e}/side/note`, { text: DRAFT, how: 'now', note: 'n1', side: s.body.side, clientMessageId: randomUUID() });
  assert.equal(now.status, 202, JSON.stringify(now.body)); assert.equal(now.body.ok, true);
  const done = await f.idle(id);
  // agy steers the running reply: the note joins the message it was running
  const said = done.messages.filter(m => m.role === 'user').map(m => m.text).join('\n');
  assert.ok(said.includes("Note sent from Pocket Code's side chat (Claude Code), where I was asking about this conversation:\n\n" + DRAFT), said);
});
