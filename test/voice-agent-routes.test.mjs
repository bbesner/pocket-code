// Conversations a voice assistant started, through the server: the bridge's routes, the owner's Take back, and the
// rule between them (an assistant writes only where it started, until the owner takes it back; the rest is read-only).
// Every server here runs on its own temp data, files and session folders with the fake CLIs.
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
const MODEL = 'gpt-6-astra', EFFORT = 'high';
const READ_ONLY = 'read_only', TAKEN_BACK = 'taken_back';

async function fixture(t, port, on = true, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-var-'));
  const secret = randomUUID(), exp = Date.now() + 3600000, key = randomBytes(32).toString('hex');
  const owner = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  const as = actor => ({ 'content-type': 'application/json', authorization: 'Bearer ' + key, ...(actor ? { 'x-pocket-voice-actor': actor } : {}) });
  let child, logs = '';
  const start = async (more = {}) => {
    child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
      POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'files'),
      POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
      POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES: JSON.stringify({ test: repo }),
      FAKE_CODEX_MODELS: JSON.stringify([{ id: MODEL, supportedReasoningEfforts: [{ reasoningEffort: EFFORT }] }]),
      ...(on ? { POCKET_VOICE_AGENT_SESSIONS: '1' } : {}), POCKET_VOICE_AGENTS: JSON.stringify({ [DOT]: 'Dot', [ARI]: 'Ari' }), ...extra, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    for (let i = 0; i < 200; i++) { if (child.exitCode !== null) break; try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { } await sleep(30); }
    if (child.exitCode !== null && /EADDRINUSE/.test(logs) && (start.tries = (start.tries || 0) + 1) < 4) { port += 43; logs = ''; return start(more); }
    throw Error('Test server failed: ' + logs);
  };
  const stop = async () => { if (child && child.exitCode === null) { const exit = new Promise(r => child.once('exit', r)); child.kill(); await exit; } };
  const call = async (p, body, auth = owner) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: auth, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const lines = name => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; };
  const idle = async id => !(await call(`/session/${id}`)).body?.active;
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  await start();
  const f = { dir, call, owner, as, until, idle, start, stop, logs: () => logs, prompts: () => lines('calls.codex'), lines,
    data: name => JSON.parse(fs.readFileSync(path.join(dir, 'data', name), 'utf8')), dataFile: name => path.join(dir, 'data', name) };
  f.voiceStart = (actor, text = 'first', more = {}) => call('/voice/start', { workspace: 'test', provider: 'codex', model: MODEL, effort: EFFORT, text, clientMessageId: randomUUID(), ...more }, as(actor));
  // A Codex conversation an assistant started, with its first reply finished.
  f.session = async (actor = DOT, text = 'first') => {
    const n = f.prompts().length, made = await f.voiceStart(actor, text);
    assert.equal(made.status, 202, JSON.stringify(made.body));
    assert.ok(await until(async () => f.prompts().length === n + 1 && await idle(made.body.id)), 'first reply finished');
    return made.body.id;
  };
  // A Codex conversation the owner started in Pocket, with its first reply finished.
  f.ownerSession = async (text = 'mine') => {
    const n = f.prompts().length, made = await call('/new', { provider: 'codex', cwd: repo, text, clientMessageId: randomUUID() });
    assert.equal(made.status, 202, JSON.stringify(made.body));
    assert.ok(await until(async () => f.prompts().length === n + 1 && await idle(made.body.id)), 'owner reply finished');
    return made.body.id;
  };
  // A conversation whose reply is waiting on one question.
  f.asking = async (starter = DOT) => {
    const made = starter ? await f.voiceStart(starter, '__QUESTION__') : await call('/new', { provider: 'codex', cwd: repo, text: '__QUESTION__', clientMessageId: randomUUID() });
    assert.equal(made.status, 202, JSON.stringify(made.body));
    let asked;
    assert.ok(await until(async () => { asked = (await call('/cli/session/' + made.body.id)).body?.questions?.[0]; return Boolean(asked); }), 'question waiting');
    return { id: made.body.id, request: asked.id, q: asked.questions[0].id };
  };
  f.say = (id, actor = DOT, text = 'go on', clientMessageId = randomUUID()) => call('/voice/message', { id, text, clientMessageId, model: MODEL, effort: EFFORT }, as(actor));
  f.answer = (id, request, answers, actor = DOT) => call('/voice/answer', { id, request, answers }, as(actor));
  f.status = (id, actor = DOT) => call('/voice/agent-session?id=' + encodeURIComponent(id), undefined, as(actor));
  f.takeBack = (id, auth) => call(`/session/${id}/voice-agent/take-back`, {}, auth);
  f.row = async id => (await call(`/session/${id}`)).body; // the fake Codex lists no threads, so the conversation itself is read
  f.listed = async id => (await call('/sessions')).body.sessions.find(s => s.id === id);
  f.mark = async id => (await f.row(id))?.voiceAgent?.label ?? null; // the agent mark
  return f;
}

test('turned off: a voice write is the owner\'s own, as before; nothing is marked and nothing new answers', async t => {
  const f = await fixture(t, 18511, false);
  const mine = await f.ownerSession(), dots = await f.session(DOT), unnamed = await f.session(null);
  for (const id of [mine, dots, unnamed]) {
    assert.equal(await f.mark(id), null);
    assert.equal((await f.row(id)).lastOrigin ?? null, null, 'an owner start, as before');
    const n = f.prompts().length;
    assert.equal((await f.say(id, ARI)).status, 202, 'voice writes reach any conversation in a voice workspace');
    assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  }
  assert.equal((await f.status(dots)).status, 404);
  assert.deepEqual((await f.takeBack(dots)).body, { ok: true, took: false, saved: true, voiceAgent: null });
  assert.equal((await f.call('/me')).body.features.voiceAgents, undefined);
  assert.equal((await f.call('/voice-agents')).body.on, false);
  assert.ok(!fs.existsSync(f.dataFile('voice-agents.json')), 'nothing recorded while off');
});

test('an assistant\'s start is its own agent conversation; it may go on there, and only there', async t => {
  const f = await fixture(t, 18512);
  const dots = await f.session(DOT), aris = await f.session(ARI), mine = await f.ownerSession();
  assert.equal(await f.mark(dots), 'Dot');
  assert.equal(await f.mark(aris), 'Ari');
  assert.equal(await f.mark(mine), null);
  const row = await f.row(dots);
  assert.deepEqual([row.lastOrigin, row.lastOriginRef], ['voice', 'Dot'], 'the reply is the assistant\'s, by name and never by fingerprint');
  assert.ok(!JSON.stringify(row).includes(DOT), 'the fingerprint is not sent to the app');
  assert.equal((await f.call(`/session/${dots}`)).body.voiceAgent.label, 'Dot');
  assert.equal((await f.call(`/session/${dots}/pending-approvals`)).body.voiceAgent.label, 'Dot');
  assert.equal((await f.call('/me')).body.features.voiceAgents, 2);
  // its own conversation: the message starts a reply, as unattended work under its name
  let n = f.prompts().length;
  assert.equal((await f.say(dots, DOT, 'keep going')).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(dots)));
  assert.match(f.prompts().at(-1).text, /keep going/);
  // every other conversation is read-only, with one answer for all of them: the owner's, another assistant's, one that
  // does not exist, an id that is not an id, and whoever asks without being enrolled
  n = f.prompts().length;
  const refusals = { owners: await f.say(mine), anothers: await f.say(aris), unknown: await f.say(randomUUID()), unknownCodex: await f.say('cx-' + randomUUID()), notAnId: await f.say('nope'), reserved: await f.say('__proto__'),
    stranger: await f.say(dots, STRANGER), unnamed: await f.say(dots, null), strangerOwners: await f.say(mine, STRANGER) };
  const first = refusals.owners;
  assert.deepEqual([first.status, first.body.code], [403, READ_ONLY]);
  for (const [name, r] of Object.entries(refusals)) assert.deepEqual([r.status, r.body], [first.status, first.body], name);
  await sleep(400);
  assert.equal(f.prompts().length, n, 'none of them reached the provider');
  // what the assistant is told: only its own record says anything
  assert.deepEqual((await f.status(dots)).body, { id: dots, started_by_this_assistant: true, may_continue: true, taken_back: false });
  const others = { started_by_this_assistant: false, may_continue: false, taken_back: false };
  for (const id of [mine, aris, randomUUID()]) assert.deepEqual((await f.status(id)).body, { id, ...others });
  assert.equal((await f.status(dots, STRANGER)).status, 404);
  assert.equal((await f.status(dots, null)).status, 404);
  // a connection that is not enrolled starts nothing
  const stranger = await f.voiceStart(STRANGER), unnamed = await f.voiceStart(null);
  assert.deepEqual([stranger.status, stranger.body.code, unnamed.status, unnamed.body.code], [403, 'not_enrolled', 403, 'not_enrolled']);
  await sleep(300);
  assert.equal(f.prompts().length, n);
});

test('the owner works in the assistant\'s conversation without taking it back: a message, an answer and Stop change nothing', async t => {
  const f = await fixture(t, 18513);
  const id = await f.session(DOT);
  let n = f.prompts().length;
  assert.equal((await f.call(`/session/${id}/message`, { text: 'by hand', clientMessageId: randomUUID() })).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  assert.equal((await f.call(`/session/${id}/stop`, {})).status < 500, true);
  assert.equal(await f.mark(id), 'Dot', 'still the assistant\'s');
  assert.equal((await f.row(id)).lastOrigin ?? null, null, 'the newest reply was the owner\'s own');
  n = f.prompts().length;
  assert.equal((await f.say(id, DOT, 'and on')).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  assert.equal((await f.status(id)).body.may_continue, true);
});

test('Take back: only the signed-in owner, in one step, for good; the mark goes and the assistant can only read', async t => {
  const f = await fixture(t, 18514);
  const id = await f.session(DOT);
  // nobody but the owner's browser can take it back: not the bridge key, not the loopback CLI token, not another site
  assert.equal((await f.takeBack(id, f.as(DOT))).status, 401);
  const cli = { 'content-type': 'application/json', authorization: 'Bearer ' + fs.readFileSync(f.dataFile('cli-token'), 'utf8').trim() };
  assert.equal((await f.takeBack(id, cli)).status, 401);
  assert.equal((await f.takeBack(id, { ...f.owner, origin: 'https://evil.example' })).status, 403);
  assert.equal(await f.mark(id), 'Dot');
  assert.equal((await f.takeBack('nope')).status, 400);
  const took = await f.takeBack(id);
  assert.deepEqual(took.body, { ok: true, took: true, label: 'Dot', saved: true, voiceAgent: null });
  assert.equal(await f.mark(id), null);
  assert.equal((await f.call(`/session/${id}`)).body.voiceAgent ?? null, null);
  assert.equal((await f.call(`/session/${id}/pending-approvals`)).body.voiceAgent, null);
  const n = f.prompts().length, late = await f.say(id);
  assert.deepEqual([late.status, late.body.code], [403, TAKEN_BACK]);
  assert.deepEqual((await f.say(id, ARI)).body.code, READ_ONLY, 'another assistant learns nothing from it');
  const st = (await f.status(id)).body;
  assert.deepEqual([st.started_by_this_assistant, st.may_continue, st.taken_back, typeof st.taken_back_at], [true, false, true, 'string']);
  assert.deepEqual((await f.takeBack(id)).body, { ok: true, took: false, label: 'Dot', saved: true, voiceAgent: null }, 'once');
  // a restart keeps it, and so does the same start arriving again
  await f.stop(); await f.start();
  assert.deepEqual((await f.say(id)).body.code, TAKEN_BACK);
  assert.equal(await f.mark(id), null);
  await sleep(300);
  assert.equal(f.prompts().length, n, 'nothing from the assistant reached the provider after Take back');
  // the owner goes on as usual, and the assistant can start a new conversation of its own
  assert.equal((await f.call(`/session/${id}/message`, { text: 'mine now', clientMessageId: randomUUID() })).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  assert.equal(await f.mark(await f.session(DOT)), 'Dot');
  assert.ok(f.lines('data/automation-audit.jsonl').some(a => a.action === 'voice-agent' && a.event === 'taken-back' && a.sessionId === id && a.agent === DOT.slice(0, 12)));
});

test('answers: the assistant answers a question in its own conversation, and nowhere else', async t => {
  const f = await fixture(t, 18515);
  const own = await f.asking(DOT), owners = await f.asking(null), taken = await f.asking(DOT);
  // not in the owner's conversation, not in its own after Take back, not another assistant in this one
  const no = await f.answer(owners.id, owners.request, { [owners.q]: ['Blue'] });
  assert.deepEqual([no.status, no.body.code], [403, READ_ONLY]);
  assert.equal((await f.takeBack(taken.id)).body.took, true);
  const gone = await f.answer(taken.id, taken.request, { [taken.q]: ['Blue'] });
  assert.deepEqual([gone.status, gone.body.code], [403, TAKEN_BACK]);
  assert.deepEqual((await f.answer(own.id, own.request, { [own.q]: ['Blue'] }, ARI)).body.code, READ_ONLY);
  for (const c of [owners, taken, own]) assert.ok((await f.call('/cli/session/' + c.id)).body.questions.length === 1, 'still waiting');
  const ok = await f.answer(own.id, own.request, { [own.q]: ['Blue'] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(await f.until(() => f.idle(own.id)));
  assert.equal((await f.answer(own.id, own.request, { [own.q]: ['Blue'] })).status, 409, 'answered once');
  // the owner answers the other two in Pocket as usual
  for (const c of [owners, taken]) {
    assert.equal((await f.call(`/session/${c.id}/questions/${c.request}/answer`, { answers: { [c.q]: ['Red'] } })).status, 200);
    assert.ok(await f.until(() => f.idle(c.id)));
  }
});

test('Take back while the assistant\'s message is on its way: the reply starts whole or not at all', async t => {
  const f = await fixture(t, 18516);
  let started = 0, refused = 0;
  for (let i = 0; i < 5; i++) {
    const id = await f.session(DOT), n = f.prompts().length;
    const [r, took] = await Promise.all([f.say(id, DOT, 'race ' + i), (async () => { await sleep(i * 2); return f.takeBack(id); })()]);
    assert.equal(took.body.took, true);
    await sleep(500);
    if (r.status === 202) { started++; assert.ok(await f.until(async () => f.prompts().length === n + 1), 'acknowledged, so it reached the provider'); }
    else { refused++; assert.ok([403, 409].includes(r.status), JSON.stringify(r.body)); assert.equal(f.prompts().length, n, 'refused, so nothing reached the provider'); }
    assert.ok(await f.until(() => f.idle(id)));
    assert.deepEqual((await f.say(id)).body.code, TAKEN_BACK);
    assert.equal(await f.mark(id), null);
  }
  t.diagnostic(`started ${started}, refused ${refused}`);
});

test('the assistant\'s replies are unattended work: the daily limit and Pause all hold them, never the owner', async t => {
  const f = await fixture(t, 18517);
  const id = await f.session(DOT); // one unattended reply today
  assert.equal((await f.call('/automation/settings', { group: 'limits', values: { dailyReplies: 2 } })).status, 200);
  let n = f.prompts().length;
  assert.equal((await f.say(id)).status, 202); // two
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  n = f.prompts().length;
  const held = await f.say(id), heldStart = await f.voiceStart(DOT);
  assert.deepEqual([held.status, held.body.code, heldStart.status, heldStart.body.code], [429, 'daily_limit', 429, 'daily_limit'], JSON.stringify([held.body, heldStart.body]));
  await sleep(300);
  assert.equal(f.prompts().length, n);
  assert.equal(await f.mark(id), 'Dot', 'held by a limit is not taken back');
  assert.equal((await f.call(`/session/${id}/message`, { text: 'mine', clientMessageId: randomUUID() })).status, 202, 'the limit does not hold the owner');
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  assert.equal((await f.call('/automation/settings', { group: 'limits', values: { dailyReplies: 'off' } })).status, 200);
  // Pause all stops the assistant's running reply and starts none; Resume leaves the conversation the assistant's
  n = f.prompts().length;
  assert.equal((await f.say(id, DOT, '__SLOW__')).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1));
  assert.equal((await f.call('/pause', {})).status, 200);
  assert.ok(await f.until(() => f.idle(id)));
  const paused = await f.say(id), pausedStart = await f.voiceStart(DOT);
  assert.deepEqual([paused.status, pausedStart.status], [409, 409]);
  await sleep(300);
  assert.equal(f.prompts().length, n + 1);
  assert.equal(await f.mark(id), 'Dot');
  assert.equal((await f.call('/resume', {})).status, 200);
  assert.equal((await f.say(id)).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 2 && await f.idle(id)));
});

test('what the assistant left waiting never starts after Take back: its retry after a usage limit', async t => {
  const f = await fixture(t, 18518, true, { POCKET_RETRY_BUFFER_MS: '0' });
  // control: the retry of the assistant's reply does start by itself when the conversation is still its own
  const kept = await f.session(DOT);
  let n = f.prompts().length;
  assert.equal((await f.say(kept, DOT, '__LIMIT__ carry on')).status, 202);
  assert.ok(await f.until(async () => f.prompts().length >= n + 2, 12000), 'the retry started after the limit reset');
  assert.ok(await f.until(() => f.idle(kept)));
  // taken back while the retry waits: it never starts
  const taken = await f.session(DOT);
  n = f.prompts().length;
  assert.equal((await f.say(taken, DOT, '__LIMIT__ carry on')).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(taken)));
  assert.equal((await f.takeBack(taken)).body.took, true);
  await sleep(5000);
  assert.equal(f.prompts().length, n + 1, 'no retry after Take back');
});

test('Claude conversations: the start is the assistant\'s from its first moment, and Take back holds there too', async t => {
  const f = await fixture(t, 18519, true, { POCKET_VOICE_SESSION_OUTPUT: '1' });
  const offer = (await f.call('/voice/options', undefined, f.as(DOT))).body.claude[0], model = offer.id, effort = offer.efforts[0];
  const prompts = () => f.lines('calls');
  const made = await f.call('/voice/start', { workspace: 'test', provider: 'claude', model, effort, text: 'first', clientMessageId: randomUUID() }, f.as(DOT));
  assert.equal(made.status, 202, JSON.stringify(made.body));
  const id = made.body.id;
  assert.equal((await f.status(id)).body.may_continue, true, 'recorded before the reply exists');
  assert.ok(await f.until(async () => prompts().length === 1 && await f.idle(id)));
  assert.equal(await f.mark(id), 'Dot');
  const listed = await f.listed(id);
  assert.deepEqual([listed.voiceAgent, listed.lastOrigin, listed.lastOriginRef], [{ label: 'Dot' }, 'voice', 'Dot'], 'the list row carries the agent mark');
  assert.ok(!JSON.stringify(listed).includes(DOT));
  const say = (actor, text) => f.call('/voice/message', { id, text, clientMessageId: randomUUID(), model, effort }, f.as(actor));
  assert.equal((await say(DOT, 'second')).status, 202);
  assert.ok(await f.until(async () => prompts().length === 2 && await f.idle(id)));
  assert.match(prompts().at(-1).text, /second/);
  assert.deepEqual((await say(ARI, 'no')).body.code, READ_ONLY);
  assert.equal((await f.takeBack(id)).body.took, true);
  assert.equal((await f.listed(id)).voiceAgent, undefined, 'the mark leaves the list');
  const late = await say(DOT, 'third');
  assert.deepEqual([late.status, late.body.code], [403, TAKEN_BACK]);
  await sleep(400);
  assert.equal(prompts().length, 2);
  // read-only is still reading: the complete output opens for the assistant after Take back
  const read = await f.call('/voice/session-output?id=' + id, undefined, f.as(DOT));
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.ok(Array.isArray(read.body.items));
  // the same start delivered twice is one conversation and one record
  const key = randomUUID(), body = { workspace: 'test', provider: 'claude', model, effort, text: 'again', clientMessageId: key };
  const a = await f.call('/voice/start', body, f.as(DOT)), b = await f.call('/voice/start', body, f.as(DOT));
  assert.deepEqual([a.status, b.status, a.body.id], [202, 202, b.body.id]);
  assert.ok(await f.until(async () => prompts().length === 3 && await f.idle(a.body.id)));
  assert.equal(f.data('voice-agents.json').sessions[a.body.id].agent, DOT);
});

test('names: the owner renames an assistant; the mark follows, and a name grants nothing', async t => {
  const f = await fixture(t, 18520);
  const id = await f.session(DOT);
  const list = (await f.call('/voice-agents')).body;
  assert.equal(list.on, true);
  assert.deepEqual(list.agents, [{ id: DOT, label: 'Dot', defaultLabel: 'Dot', holding: 1 }, { id: ARI, label: 'Ari', defaultLabel: 'Ari', holding: 0 }]);
  assert.equal((await f.call(`/voice-agents/${DOT}/label`, { label: 'Ari' }, f.as(DOT))).status, 401, 'the bridge cannot rename');
  assert.equal((await f.call(`/voice-agents/${STRANGER}/label`, { label: 'X' })).status, 404);
  assert.equal((await f.call(`/voice-agents/${DOT}/label`, { label: '  Dottie\n ' })).body.label, 'Dottie');
  assert.equal(await f.mark(id), 'Dottie');
  assert.equal((await f.row(id)).lastOriginRef, 'Dot', 'the reply already started keeps the name it started under');
  // calling Dot "Ari" does not make it Ari
  assert.equal((await f.call(`/voice-agents/${DOT}/label`, { label: 'Ari' })).body.label, 'Ari');
  const aris = await f.session(ARI);
  assert.deepEqual((await f.say(aris, DOT)).body.code, READ_ONLY);
  assert.equal((await f.call(`/voice-agents/${DOT}/label`, { label: '' })).body.label, 'Dot');
});

test('an enrollment that is dropped: the assistant holds nothing, and its conversations show no mark', async t => {
  const f = await fixture(t, 18521);
  const id = await f.session(DOT);
  await f.stop(); await f.start({ POCKET_VOICE_AGENTS: JSON.stringify({ [ARI]: 'Ari' }) });
  assert.equal(await f.mark(id), null);
  assert.deepEqual((await f.say(id)).body.code, READ_ONLY);
  assert.equal((await f.status(id)).status, 404);
  await f.stop(); await f.start();
  assert.equal(await f.mark(id), 'Dot', 'enrolled again, what it started is still its own');
  assert.equal((await f.say(id)).status, 202);
});
