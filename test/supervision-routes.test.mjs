// Delegated supervision through the server: the connector's routes, the owner's routes and the fence between them.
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
const UNAVAILABLE = { error: 'Pocket conversation unavailable.', code: 'unavailable' };

async function fixture(t, port, level, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-supr-'));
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
      ...(level ? { POCKET_VOICE_SUPERVISION: level } : {}), POCKET_VOICE_SUPERVISORS: JSON.stringify({ [DOT]: 'Dot', [ARI]: 'Ari' }), ...extra, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const f = { dir, call, owner, as, until, idle, start, stop, logs: () => logs, prompts: () => lines('calls.codex'), answered: () => lines('calls.cxapprovals'),
    data: name => JSON.parse(fs.readFileSync(path.join(dir, 'data', name), 'utf8')), dataFile: name => path.join(dir, 'data', name), lines };
  // A Codex conversation that has finished one reply with `text`.
  f.session = async (text = 'first') => {
    const n = f.prompts().length;
    const made = await call('/voice/start', { workspace: 'test', provider: 'codex', model: MODEL, effort: EFFORT, text, clientMessageId: randomUUID() }, as(DOT));
    assert.equal(made.status, 202, JSON.stringify(made.body));
    assert.ok(await until(async () => f.prompts().length === n + 1 && await idle(made.body.id)), 'first reply finished');
    return made.body.id;
  };
  // A Codex conversation whose reply is waiting on one question with these option labels.
  f.asking = async (labels = ['Merge it', 'Wait']) => {
    const prompt = '__CXREQ__ ' + JSON.stringify({ method: 'item/tool/requestUserInput', params: { questions: [{ id: 'q', question: 'What now?', options: labels.map(label => ({ label, description: '' })) }] } });
    const made = await call('/voice/start', { workspace: 'test', provider: 'codex', model: MODEL, effort: EFFORT, text: prompt, clientMessageId: randomUUID() }, as(DOT));
    assert.equal(made.status, 202, JSON.stringify(made.body));
    let request;
    assert.ok(await until(async () => { request = (await call('/cli/session/' + made.body.id)).body?.questions?.[0]?.id; return Boolean(request); }), 'question waiting');
    return { id: made.body.id, request };
  };
  f.terms = (over = {}) => ({ goal: 'Ship the fix', finishLine: 'PR merged', evidence: 'CI green on main', decisions: ['Merge it', 'Merge and deploy'], idleText: 'Continue.', model: MODEL, effort: EFFORT, ...over });
  f.begin = (id, actor = DOT, terms = f.terms(), more = {}) => call('/voice/supervision', { action: 'begin', id, requestId: randomUUID(), terms, ...more }, as(actor));
  f.status = (id, actor = DOT) => call('/voice/supervision?id=' + encodeURIComponent(id), undefined, as(actor));
  // The connector asks, the owner allows it in Pocket: the only way a grant starts.
  f.grant = async (id, actor = DOT, terms = f.terms()) => {
    const asked = await f.begin(id, actor, terms);
    assert.equal(asked.status, 202, JSON.stringify(asked.body));
    assert.equal(asked.body.status, 'pending');
    const ok = await call(`/session/${id}/supervision/${asked.body.delegation_id}/decision`, { decision: 'allow' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const st = await f.status(id, actor);
    assert.equal(st.body.status, 'active', JSON.stringify(st.body));
    return st.body;
  };
  f.fence = (g, more = {}) => ({ delegation: g.delegation_id, version: g.ownership_version, ...more });
  f.answer = (id, request, g, answers, action = randomUUID(), actor = DOT) => call('/voice/answer', { id, request, answers, supervision: f.fence(g, { action }) }, as(actor));
  f.reply = (id, g, st, text, clientMessageId = randomUUID(), actor = DOT) => call('/voice/message', { id, text, clientMessageId, model: MODEL, effort: EFFORT,
    supervision: f.fence(g, { revision: st.revision, decisionAt: (st.decision || st.idle)?.decision_at }) }, as(actor));
  f.takeBack = id => call(`/session/${id}/supervision/take-back`, {});
  f.row = async id => (await call('/sessions')).body.sessions.find(s => s.id === id);
  f.view = async id => (await call(`/session/${id}`)).body.supervision ?? null; // what the conversation's strip is drawn from
  return f;
}

test('turned off: no supervision route answers, grants cannot start, and Pocket works by hand as before', async t => {
  const f = await fixture(t, 18511, null);
  const id = await f.session();
  assert.deepEqual((await f.begin(id)).body, UNAVAILABLE);
  assert.equal((await f.begin(id)).status, 404);
  assert.deepEqual((await f.status(id)).body, UNAVAILABLE);
  const fenced = await f.call('/voice/message', { id, text: 'Continue.', clientMessageId: randomUUID(), model: MODEL, effort: EFFORT, supervision: { delegation: 'x', version: 1, revision: 'r', decisionAt: 1 } }, f.as(DOT));
  assert.deepEqual([fenced.status, fenced.body.code], [404, 'unavailable']);
  // the connector's ordinary writes and the owner's own are untouched
  assert.equal((await f.call('/voice/message', { id, text: 'by voice', clientMessageId: randomUUID(), model: MODEL, effort: EFFORT }, f.as(DOT))).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === 2 && await f.idle(id)));
  assert.equal((await f.call(`/session/${id}/message`, { text: 'by hand', clientMessageId: randomUUID() })).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === 3 && await f.idle(id)));
  assert.deepEqual((await f.takeBack(id)).body, { ok: true, took: false, saved: true, supervision: null });
  assert.equal(await f.view(id), null);
  assert.equal((await f.call('/supervisors')).body.level, 'off');
});

test('read level: a connector asks, only the signed-in owner can allow it, and every refusal looks the same', async t => {
  const f = await fixture(t, 18512, 'read');
  const { id, request } = await f.asking();
  // not enrolled, no actor named, an unknown conversation, a conversation that is not a Pocket id: one answer
  const refusals = { stranger: await f.begin(id, STRANGER), unnamed: await f.begin(id, null), unknown: await f.begin(randomUUID()), notAnId: await f.begin('nope'),
    noGrant: await f.status(id), unknownStatus: await f.status(randomUUID()), strangerStatus: await f.status(id, STRANGER) };
  for (const [name, r] of Object.entries(refusals)) assert.deepEqual([r.status, r.body], [404, UNAVAILABLE], name);
  assert.equal((await f.begin(id, DOT, f.terms({ goal: '' }))).status, 400);
  assert.equal((await f.begin(id, DOT, f.terms({ model: 'no-such-model' }))).status, 400, 'the reply model is checked when the owner is asked');
  assert.equal((await f.begin(id, DOT, f.terms({ goal: 'Use sk-ant-api03-' + 'A'.repeat(95) }))).status, 422, 'a secret in the terms is refused');
  const requestId = randomUUID();
  const asked = await f.call('/voice/supervision', { action: 'begin', id, requestId, terms: f.terms() }, f.as(DOT));
  assert.equal(asked.status, 202);
  assert.equal(asked.body.status, 'pending');
  assert.equal(asked.body.owner_in_control, true);
  assert.equal(asked.body.link, '/#/chat/' + encodeURIComponent(id));
  const again = await f.call('/voice/supervision', { action: 'begin', id, requestId, terms: f.terms() }, f.as(DOT));
  assert.equal(again.body.delegation_id, asked.body.delegation_id, 'a retry of the request is the same request');
  assert.equal((await f.call('/voice/supervision', { action: 'begin', id, requestId, terms: f.terms({ goal: 'Other' }) }, f.as(DOT))).body.code, 'request_conflict');
  assert.equal((await f.begin(id, ARI)).body.code, 'already_supervised');
  // pending is not supervision: no strip, no status, no writes; the owner sees the request in the conversation
  const pend = await f.status(id);
  assert.equal(pend.body.status, 'pending');
  assert.ok(!('revision' in pend.body) && !('question_requests' in pend.body), 'nothing about the conversation before the owner allows it');
  assert.equal((await f.row(id)).supervision ?? null, null);
  assert.equal(await f.view(id), null);
  assert.ok((await f.row(id)).pendingApprovals >= 1);
  const cards = (await f.call(`/session/${id}/pending-approvals`)).body.items.filter(c => c.kind === 'supervision');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, 'Let Dot supervise this conversation?');
  assert.deepEqual([cards[0].terms.may, cards[0].terms.replies], [[], ''], 'at the read level the card promises reading only');
  assert.equal((await f.call(`/session/${id}/pending-approvals`)).body.supervision, null);
  // nobody but the owner's browser can allow it: not the bridge key, not the loopback CLI token, not another site
  const decide = `/session/${id}/supervision/${asked.body.delegation_id}/decision`;
  assert.equal((await f.call(decide, { decision: 'allow' }, f.as(DOT))).status, 401);
  const cli = { 'content-type': 'application/json', authorization: 'Bearer ' + fs.readFileSync(f.dataFile('cli-token'), 'utf8').trim() };
  assert.equal((await f.call(decide, { decision: 'allow' }, cli)).status, 401);
  assert.equal((await f.call(decide, { decision: 'allow' }, { ...f.owner, origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.call(decide, { decision: 'maybe' })).status, 400);
  assert.equal((await f.status(id)).body.status, 'pending');
  const allowed = await f.call(decide, { decision: 'allow' });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.supervision.label, 'Dot');
  assert.equal((await f.call(decide, { decision: 'allow' })).status, 409, 'answered once');
  const st = (await f.status(id)).body;
  assert.equal(st.status, 'active');
  assert.ok(st.ownership_version > asked.body.ownership_version);
  assert.match(st.revision, /^[0-9a-f]{24}$/);
  assert.equal(st.state.running, true);
  assert.equal(st.question_requests.length, 1);
  assert.equal(st.question_requests[0].request_id, request);
  assert.deepEqual(st.question_requests[0].questions[0].permitted, ['Merge it']);
  assert.deepEqual([st.question_requests[0].actionable, st.question_requests[0].why], [false, 'supervised_answers_off']);
  assert.equal(st.terms.goal, 'Ship the fix');
  assert.deepEqual((await f.status(id, ARI)).body, UNAVAILABLE, 'another supervisor learns nothing');
  const row = await f.row(id);
  assert.deepEqual([row.supervision.label, row.supervision.id], ['Dot', st.delegation_id]);
  assert.equal((await f.view(id)).label, 'Dot');
  assert.equal((await f.call(`/session/${id}/pending-approvals`)).body.items.filter(c => c.kind === 'supervision').length, 0);
  // read level: the exact answer is refused, and so is the old route while the grant stands
  const no = await f.answer(id, request, st, { q: ['Merge it'] });
  assert.deepEqual([no.status, no.body.code], [403, 'supervision_off']);
  const legacy = await f.call('/voice/answer', { id, request, answers: { q: ['Merge it'] } }, f.as(DOT));
  assert.deepEqual([legacy.status, legacy.body.code], [409, 'supervised']);
  assert.equal(f.answered().length, 0);
  // reading the conversation is not steering it
  await f.call(`/session/${id}`); await f.call(`/session/${id}/pending-approvals`); await f.call('/sessions');
  assert.equal((await f.status(id)).body.status, 'active');
  // the owner answers by hand: the grant ends first, then the owner's answer lands
  assert.equal((await f.call(`/session/${id}/questions/${request}/answer`, { answers: { q: ['Wait'] } })).status, 200);
  const ended = (await f.status(id)).body;
  assert.deepEqual([ended.status, ended.ended.reason, ended.ended.by, ended.owner_in_control], ['ended', 'owner_steered', 'owner', true]);
  assert.equal(await f.view(id), null);
  assert.deepEqual(f.answered().map(a => a.result.answers.q.answers), [['Wait']]);
  const audit = fs.readFileSync(f.dataFile('automation-audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(x => x.action === 'supervision');
  assert.deepEqual(audit.map(x => x.event), ['requested', 'started', 'ended']);
  assert.ok(!JSON.stringify(audit).includes('Ship the fix'), 'the audit has no terms text');
});

test('exact answers: the supervisor answers first, once, with a permitted option; the owner then sees it answered', async t => {
  const f = await fixture(t, 18513, 'answers');
  const { id, request } = await f.asking();
  const g = await f.grant(id);
  assert.deepEqual([g.question_requests[0].actionable, g.question_requests[0].questions[0].permitted], [true, ['Merge it']]);
  const notMine = await f.answer(id, request, g, { q: ['Wait'] });
  assert.deepEqual([notMine.status, notMine.body.code], [403, 'not_delegated'], 'an option the owner did not name');
  const stale = await f.answer(id, randomUUID(), g, { q: ['Merge it'] });
  assert.deepEqual([stale.status, stale.body.code], [409, 'stale'], 'a request that is not the live one is never turned into a message');
  assert.deepEqual([(await f.answer(id, request, g, {})).status], [403], 'a partial answer');
  const other = await f.answer(id, request, g, { q: ['Merge it'] }, randomUUID(), ARI);
  assert.deepEqual([other.status, other.body.code], [409, 'supervision_ended'], 'another supervisor cannot use the grant');
  const old = await f.answer(id, request, { ...g, ownership_version: g.ownership_version - 1 }, { q: ['Merge it'] });
  assert.deepEqual([old.status, old.body.code, old.body.owner_in_control], [409, 'supervision_ended', true], 'an old ownership version');
  assert.equal(f.answered().length, 0);
  const action = randomUUID();
  const [a, b] = await Promise.all([f.answer(id, request, g, { q: ['Merge it'] }, action), f.answer(id, request, g, { q: ['Merge it'] }, action)]);
  assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.body, b.body]));
  assert.deepEqual(a.body, b.body, 'the same receipt for the same action');
  assert.deepEqual((await f.answer(id, request, g, { q: ['Merge it'] }, action)).body, a.body, 'and for a later retry');
  const changed = await f.answer(id, request, g, { q: ['Wait'] }, action);
  assert.deepEqual([changed.status, changed.body.code], [409, 'action_conflict']);
  const second = await f.answer(id, request, g, { q: ['Merge it'] }, randomUUID());
  assert.deepEqual([second.status, second.body.code], [409, 'already_answered'], 'a different action id cannot answer the same request again');
  assert.ok(await f.until(() => f.idle(id)));
  assert.deepEqual(f.answered().map(x => x.result.answers.q.answers), [['Merge it']], 'the provider heard exactly one answer');
  // the owner, a moment late, is told it is no longer waiting; that late tap still takes the conversation back
  assert.equal((await f.call(`/session/${id}/questions/${request}/answer`, { answers: { q: ['Wait'] } })).status, 409);
  assert.equal((await f.status(id)).body.ended.reason, 'owner_steered');
  assert.equal(f.answered().length, 1);
  // answers level: a reply to an idle conversation stays off
  const g2 = await f.grant(id);
  assert.deepEqual([g2.idle.may_continue, g2.idle.why], [false, 'supervised_replies_off']);
  const reply = await f.reply(id, g2, g2, 'Continue.');
  assert.deepEqual([reply.status, reply.body.code], [403, 'supervision_off']);
});

test('take-back: the owner wins, at once; what the supervisor had not delivered never arrives, and an old grant stays dead after re-delegation', async t => {
  const f = await fixture(t, 18514, 'answers');
  const { id, request } = await f.asking();
  const g = await f.grant(id);
  const took = await f.takeBack(id);
  assert.deepEqual(took.body, { ok: true, took: true, label: 'Dot', saved: true, supervision: null });
  assert.equal((await f.row(id)).supervision ?? null, null);
  assert.equal(await f.view(id), null);
  const late = await f.answer(id, request, g, { q: ['Merge it'] });
  assert.deepEqual([late.status, late.body.code, late.body.owner_in_control], [409, 'supervision_ended', true]);
  assert.deepEqual((await f.status(id)).body.ended, { reason: 'taken_back', by: 'owner', at: (await f.status(id)).body.ended.at });
  assert.equal((await f.takeBack(id)).body.took, false, 'a second tap, or the other device, finds nothing to take');
  assert.equal(f.answered().length, 0);
  assert.equal((await f.call(`/session/${id}`)).body.active, true, 'the reply that was running is still there, with Stop as usual');
  // the connector may answer the ordinary way again once the owner has it back... and a fresh delegation is a new grant
  const g2 = await f.grant(id);
  assert.notEqual(g2.delegation_id, g.delegation_id);
  assert.ok(g2.ownership_version > g.ownership_version);
  for (const fence of [g, { ...g, delegation_id: g2.delegation_id }, { ...g2, delegation_id: g.delegation_id }]) {
    const r = await f.answer(id, request, fence, { q: ['Merge it'] });
    assert.deepEqual([r.status, r.body.code], [409, 'supervision_ended']);
  }
  assert.equal(f.answered().length, 0);
  // the supervisor withdraws with its one result; that is final and repeatable
  const end = body => f.call('/voice/supervision', { action: 'end', id, delegation: g2.delegation_id, ...body }, f.as(DOT));
  assert.equal((await end({ reason: 'taken_back' })).status, 400);
  assert.deepEqual((await f.call('/voice/supervision', { action: 'end', id, delegation: g2.delegation_id, reason: 'withdrawn' }, f.as(ARI))).body, UNAVAILABLE);
  const out = await end({ reason: 'needs_owner', result: 'The agent asks which database to use; that is yours to decide.' });
  assert.deepEqual([out.status, out.body.status, out.body.ended.reason, out.body.ended.result], [200, 'ended', 'needs_owner', 'The agent asks which database to use; that is yours to decide.']);
  assert.equal((await end({ reason: 'completed', result: 'other' })).body.ended.reason, 'needs_owner');
  const after = await f.answer(id, request, g2, { q: ['Merge it'] });
  assert.equal(after.body.code, 'supervision_ended');
  assert.equal(f.answered().length, 0);
  assert.equal((await f.call('/voice/answer', { id, request, answers: { q: ['Merge it'] } }, f.as(DOT))).status, 200, 'with no grant the ordinary route works');
});

test('the owner and the supervisor answer at the same moment: the provider hears one answer, never two', async t => {
  const f = await fixture(t, 18515, 'answers');
  for (let i = 0; i < 4; i++) {
    const { id, request } = await f.asking();
    const g = await f.grant(id), n = f.answered().length;
    const pair = [f.answer(id, request, g, { q: ['Merge it'] }), f.call(`/session/${id}/questions/${request}/answer`, { answers: { q: ['Wait'] } })];
    const [s, o] = await Promise.all(i % 2 ? pair : pair.reverse()).then(r => i % 2 ? r : r.reverse());
    assert.ok(await f.until(() => f.idle(id)));
    assert.equal(f.answered().length, n + 1, `one answer (supervisor ${s.status}, owner ${o.status})`);
    assert.equal([s.status, o.status].filter(x => x === 200).length, 1, 'and exactly one of them was told it landed');
    assert.deepEqual(f.answered().at(-1).result.answers.q.answers, s.status === 200 ? ['Merge it'] : ['Wait']);
    assert.equal((await f.status(id)).body.status, 'ended', 'either way the owner has the conversation');
  }
});

test('idle replies: one permitted choice or the exact idle text, on the model the owner allowed, against the revision it read', async t => {
  const f = await fixture(t, 18516, 'replies');
  const id = await f.session('__CHOICES__');
  const asked = await f.begin(id);
  const card = (await f.call(`/session/${id}/pending-approvals`)).body.items.find(c => c.kind === 'supervision');
  assert.deepEqual(card.terms.may, ['Choose "Merge it" when the agent offers it, in a question or at the end of a reply', 'Choose "Merge and deploy" when the agent offers it, in a question or at the end of a reply', 'Send "Continue." when a reply ends with nothing to decide']);
  assert.equal(card.terms.replies, `${MODEL}, ${EFFORT} effort`);
  assert.equal((await f.call(`/session/${id}/supervision/${asked.body.delegation_id}/decision`, { decision: 'allow' })).status, 200);
  assert.equal((await f.call(`/session/${id}/pending-approvals`)).body.supervision.label, 'Dot');
  const g = (await f.status(id)).body;
  assert.deepEqual([g.decision.type, g.decision.options, g.decision.permitted, g.decision.actionable], ['choices', ['Merge and deploy', 'Not yet'], ['Merge and deploy'], true]);
  assert.equal(g.idle, null);
  const n = f.prompts().length;
  const bad = [
    [await f.reply(id, g, g, 'Not yet'), 403, 'not_delegated'],
    [await f.reply(id, g, g, 'Continue.'), 403, 'not_delegated'], // the idle text does not answer a decision card
    [await f.reply(id, g, { ...g, revision: '0'.repeat(24) }, 'Merge and deploy'), 409, 'stale'],
    [await f.reply(id, g, { ...g, decision: { decision_at: g.decision.decision_at - 1 } }, 'Merge and deploy'), 409, 'stale'],
    [await f.reply(id, { ...g, ownership_version: g.ownership_version + 1 }, g, 'Merge and deploy'), 409, 'supervision_ended'],
  ];
  for (const [r, status, code] of bad) assert.deepEqual([r.status, r.body.code], [status, code], JSON.stringify(r.body));
  const legacy = await f.call('/voice/message', { id, text: 'Merge and deploy', clientMessageId: randomUUID(), model: MODEL, effort: EFFORT }, f.as(DOT));
  assert.deepEqual([legacy.status, legacy.body.code], [409, 'supervised'], 'the unversioned route is not a way round the fence');
  assert.equal(f.prompts().length, n);
  const mid = randomUUID();
  const [a, b] = await Promise.all([f.reply(id, g, g, 'Merge and deploy', mid), f.reply(id, g, g, 'Merge and deploy', mid)]);
  assert.deepEqual([a.status, b.status], [202, 202], JSON.stringify([a.body, b.body]));
  const dup = await f.reply(id, g, g, 'Merge and deploy', randomUUID());
  assert.ok([409].includes(dup.status) && ['already_answered', 'stale', 'not_idle'].includes(dup.body.code), JSON.stringify(dup.body));
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  assert.deepEqual((await f.reply(id, g, g, 'Merge and deploy', mid)).body, a.body, 'a lost response is answered from the receipt, not sent again');
  await sleep(300);
  assert.equal(f.prompts().length, n + 1, 'one reply started');
  const sent = f.prompts().at(-1);
  assert.deepEqual([sent.model, sent.effort], [MODEL, EFFORT]);
  assert.match(JSON.stringify(sent), /Merge and deploy/);
  // the reply the supervisor started is unattended work, named for the supervisor
  const day = f.data('automation-state.json');
  assert.ok(JSON.stringify(day).includes('1'), 'counted');
  // now the conversation ended with nothing to decide: only the exact idle text continues it
  const st = (await f.status(id)).body;
  assert.equal(st.status, 'active', 'a supervised reply does not end the grant');
  assert.equal(st.decision, null);
  assert.deepEqual([st.idle.may_continue, st.idle.text, st.idle.complete], [true, 'Continue.', false]);
  assert.notEqual(st.revision, g.revision);
  assert.equal((await f.reply(id, g, st, 'Keep going, and deploy too')).body.code, 'not_delegated');
  assert.equal((await f.reply(id, g, { ...st, revision: g.revision }, 'Continue.')).body.code, 'stale', 'the revision it read before is no longer current');
  assert.equal((await f.reply(id, g, g, 'Continue.')).body.code, 'already_answered', 'and the reply it already answered is not answered again');
  const go = await f.reply(id, g, st, 'Continue.');
  assert.equal(go.status, 202, JSON.stringify(go.body));
  assert.ok(await f.until(async () => f.prompts().length === n + 2 && await f.idle(id)));
  // a reply that ends Complete is the finish line, not something to continue
  assert.equal((await f.takeBack(id)).body.took, true);
  assert.equal((await f.call(`/session/${id}/message`, { text: '__DONE__', clientMessageId: randomUUID() })).status, 202);
  assert.ok(await f.until(async () => f.prompts().length === n + 3 && await f.idle(id)));
  const g3 = await f.grant(id);
  assert.deepEqual([g3.idle.complete, g3.idle.may_continue, g3.idle.why, g3.idle.summary], [true, false, 'complete', 'Released 2.4.1; tests pass']);
  assert.equal((await f.reply(id, g3, g3, 'Continue.')).body.code, 'not_delegated');
  assert.equal(f.prompts().length, n + 3);
});

test('take-back while a supervised reply is being prepared: it starts whole or not at all', async t => {
  const f = await fixture(t, 18517, 'replies');
  const id = await f.session('__CHOICES__');
  let started = 0, refusedN = 0;
  for (let i = 0; i < 5; i++) {
    const g = await f.grant(id), n = f.prompts().length;
    const [r, took] = await Promise.all([f.reply(id, g, g, 'Merge and deploy'), (async () => { await sleep(i * 2); return f.takeBack(id); })()]);
    assert.equal(took.status, 200);
    await sleep(500);
    if (r.status === 202) { started++; assert.ok(await f.until(async () => f.prompts().length === n + 1), 'acknowledged, so it reached the provider'); }
    else { refusedN++; assert.deepEqual([r.status, r.body.code], [409, 'supervision_ended'], JSON.stringify(r.body)); assert.equal(f.prompts().length, n, 'refused, so nothing reached the provider'); }
    assert.equal((await f.status(id)).body.status, 'ended');
    assert.ok(await f.until(() => f.idle(id)));
    // set the same decision up again for the next round
    if (r.status === 202) { await f.call(`/session/${id}/message`, { text: '__CHOICES__', clientMessageId: randomUUID() }); assert.ok(await f.until(async () => f.prompts().length === n + 2 && await f.idle(id))); }
  }
  t.diagnostic(`started ${started}, refused ${refusedN}`);
});

test('an idle supervised reply never jumps ahead of running, queued or owner-only work', async t => {
  const f = await fixture(t, 18518, 'replies');
  const id = await f.session('__CHOICES__');
  // the owner starts a slow reply and queues another behind it, then delegates
  assert.equal((await f.call(`/session/${id}/message`, { text: '__SLOW__ work', clientMessageId: randomUUID() })).status, 202);
  const g = await f.grant(id);
  assert.equal(g.state.running, true);
  assert.equal(g.decision, null, 'the old card is not the current state while a reply runs');
  assert.equal(g.idle, null);
  const n = f.prompts().length;
  const r = await f.reply(id, g, { ...g, idle: { decision_at: Date.now() } }, 'Continue.');
  assert.ok([409].includes(r.status) && ['stale', 'not_idle'].includes(r.body.code), JSON.stringify(r.body));
  assert.ok(await f.until(() => f.idle(id)));
  assert.equal(f.prompts().length, n);
  // a reply waiting on a command approval: owner-only, and the supervisor has no route to it
  assert.equal((await f.takeBack(id)).body.took, true);
  assert.equal((await f.call(`/session/${id}/message`, { text: '__CMDAPPROVAL__', clientMessageId: randomUUID(), approvalMode: 'review' })).status, 202);
  let approval;
  assert.ok(await f.until(async () => { approval = (await f.call(`/session/${id}/approvals`)).body?.requests?.[0]; return Boolean(approval); }), 'approval waiting');
  const g2 = await f.grant(id);
  assert.equal(g2.flags.owner_only, true);
  assert.equal((await f.call(`/session/${id}/approvals/${approval.id}/decision`, { decision: 'allow' }, f.as(DOT))).status, 401, 'the bridge key cannot approve');
  assert.equal((await f.status(id)).body.status, 'active');
  // the owner approving a command is not steering: the grant stands
  const ok = await f.call(`/session/${id}/approvals/${approval.id}/decision`, { decision: 'deny' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await f.status(id)).body.status, 'active');
});

test('Pause all, Stop, closing the conversation and a send all end the grant; a paused Pocket starts none', async t => {
  const f = await fixture(t, 18519, 'replies');
  const a = await f.session('__CHOICES__'), b = await f.session('__CHOICES__'), c = await f.session('__CHOICES__'), d = await f.session('__CHOICES__');
  const ga = await f.grant(a), gb = await f.grant(b), gc = await f.grant(c), gd = await f.grant(d, ARI);
  assert.equal((await f.call('/supervisors')).body.supervisors.find(s => s.id === DOT).supervising, 3);
  // the owner sends a message in a
  assert.equal((await f.call(`/session/${a}/message`, { text: 'mine now', clientMessageId: randomUUID() })).status, 202);
  assert.equal((await f.status(a)).body.ended.reason, 'owner_steered');
  assert.equal((await f.reply(a, ga, ga, 'Merge and deploy')).body.code, 'supervision_ended');
  // closes b
  assert.equal((await f.call(`/session/${b}/close`, { at: gb.decision.decision_at })).status, 200);
  const closed = await f.status(b);
  assert.deepEqual([closed.body.status, closed.body.ended?.reason], ['ended', 'closed'], JSON.stringify(closed.body));
  assert.equal((await f.reply(b, gb, gb, 'Merge and deploy')).body.code, 'supervision_ended');
  // presses Stop in c (nothing is running: it is still the owner acting)
  await f.call(`/session/${c}/stop`, {});
  assert.equal((await f.status(c)).body.ended.reason, 'owner_steered');
  // Pause all ends the rest, for every supervisor
  assert.equal((await f.call('/pause', {})).status, 200);
  const paused = await f.status(d, ARI);
  assert.deepEqual([paused.body.status, paused.body.ended.reason], ['ended', 'paused']);
  assert.equal((await f.reply(d, gd, gd, 'Merge and deploy', randomUUID(), ARI)).body.code, 'supervision_ended');
  assert.equal((await f.begin(d, ARI)).body.code, 'paused');
  assert.equal((await f.call('/supervisors')).body.supervisors.reduce((n, s) => n + s.supervising, 0), 0);
  await f.until(() => f.idle(a));
  assert.equal(f.prompts().length, 5, 'four first replies and the owner\'s own message; nothing from a supervisor');
  void gc;
});

test('a restart keeps the grant, its receipts and its expiry; an expired grant writes nothing even with no poll running', async t => {
  const f = await fixture(t, 18520, 'replies');
  const id = await f.session('__CHOICES__');
  const g = await f.grant(id);
  const mid = randomUUID(), n = f.prompts().length;
  const first = await f.reply(id, g, g, 'Merge and deploy', mid);
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  await f.stop(); await f.start();
  const st = (await f.status(id)).body;
  assert.deepEqual([st.status, st.delegation_id, st.ownership_version], ['active', g.delegation_id, g.ownership_version]);
  assert.equal((await f.view(id)).label, 'Dot');
  assert.deepEqual((await f.reply(id, g, g, 'Merge and deploy', mid)).body, first.body, 'the receipt outlives the restart');
  const twice = await f.reply(id, g, g, 'Merge and deploy', randomUUID());
  assert.equal(twice.status, 409, 'the same decision is not answered twice across a restart');
  await sleep(300);
  assert.equal(f.prompts().length, n + 1);
  // the grant's time runs out while Pocket is down and nothing polls
  await f.stop();
  const file = f.dataFile('supervision.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.grants[id].expiresAt = Date.now() - 1000;
  fs.writeFileSync(file, JSON.stringify(saved));
  await f.start();
  const late = await f.reply(id, g, st, 'Continue.');
  assert.deepEqual([late.status, late.body.code, late.body.owner_in_control], [409, 'supervision_ended', true]);
  assert.deepEqual((await f.status(id)).body.ended.reason, 'expired');
  assert.equal(await f.view(id), null);
  // a write that was reserved but never answered when Pocket died: uncertain, never sent again, and the owner is told
  const g2 = await f.grant(id);
  await f.stop();
  const s2 = JSON.parse(fs.readFileSync(file, 'utf8')), key = Object.keys(s2.receipts)[0], stuck = randomUUID();
  s2.receipts[key.replace(mid, stuck)] = { ...s2.receipts[key], grant: g2.delegation_id, state: 'reserved', response: null };
  fs.writeFileSync(file, JSON.stringify(s2));
  await f.start();
  const un = (await f.status(id)).body;
  assert.deepEqual([un.status, un.ended.reason], ['ended', 'uncertain_delivery']);
  assert.equal(f.prompts().length, n + 1);
});

test('turning the level down or dropping an enrollment ends the grants; a connector that signed in again has none', async t => {
  const f = await fixture(t, 18521, 'replies');
  const a = await f.session('__CHOICES__'), b = await f.session('__CHOICES__');
  const ga = await f.grant(a), gb = await f.grant(b, ARI);
  await f.stop(); await f.start({ POCKET_VOICE_SUPERVISORS: JSON.stringify({ [DOT]: 'Dot', [STRANGER]: 'Ari' }) });
  assert.deepEqual((await f.status(b, ARI)).body, UNAVAILABLE, 'the old fingerprint is nobody now');
  assert.deepEqual((await f.status(b, STRANGER)).body, UNAVAILABLE, 'and the new one, under the same name, inherits nothing');
  assert.equal(await f.view(b), null);
  assert.equal((await f.reply(b, gb, gb, 'Merge and deploy', randomUUID(), STRANGER)).body.code, 'supervision_ended');
  assert.equal((await f.status(a)).body.status, 'active');
  // the owner's name for a supervisor is words only
  assert.equal((await f.call(`/supervisors/${DOT}/label`, { label: 'Night shift' })).body.label, 'Night shift');
  assert.equal((await f.view(a)).label, 'Night shift');
  assert.equal((await f.status(a)).body.ownership_version, ga.ownership_version);
  assert.equal((await f.call(`/supervisors/${ARI}/label`, { label: 'x' })).status, 404);
  assert.equal((await f.call(`/supervisors/${DOT}/label`, { label: 'x' }, f.as(DOT))).status, 401);
  await f.stop(); await f.start({ POCKET_VOICE_SUPERVISION: 'off' });
  assert.deepEqual((await f.status(a)).body, UNAVAILABLE);
  assert.equal(await f.view(a), null);
  assert.equal(f.data('supervision.json').past.find(x => x.id === ga.delegation_id)?.endReason ?? f.data('supervision.json').grants[a]?.endReason, 'disabled');
  assert.equal((await f.call('/voice/message', { id: a, text: 'by voice', clientMessageId: randomUUID(), model: MODEL, effort: EFFORT }, f.as(DOT))).status, 202, 'off: the ordinary route is itself again');
});

test('a new conversation is bound to supervision only by its own start receipt, and not after the owner took it', async t => {
  const f = await fixture(t, 18522, 'replies');
  const startId = randomUUID();
  const start = () => f.call('/voice/start', { workspace: 'test', provider: 'codex', model: MODEL, effort: EFFORT, text: '__CHOICES__', clientMessageId: startId }, f.as(DOT));
  const made = await start();
  assert.equal((await start()).body.id, made.body.id, 'a launch retry is the same conversation');
  const id = made.body.id;
  assert.ok(await f.until(async () => f.prompts().length === 1 && await f.idle(id)));
  const wrong = await f.begin(id, DOT, f.terms(), { startRequest: randomUUID() });
  assert.deepEqual([wrong.status, wrong.body.code, wrong.body.owner_in_control, wrong.body.link], [409, 'bind_failed', true, '/#/chat/' + encodeURIComponent(id)]);
  const other = await f.session();
  assert.equal((await f.begin(other, DOT, f.terms(), { startRequest: startId })).body.code, 'bind_failed', 'the receipt names one conversation');
  const bound = await f.begin(id, DOT, f.terms(), { startRequest: startId });
  assert.equal(bound.status, 202, JSON.stringify(bound.body));
  assert.equal((await f.call(`/session/${id}/supervision/${bound.body.delegation_id}/decision`, { decision: 'deny' })).status, 200);
  assert.equal((await f.status(id)).body.ended.reason, 'denied');
  // the owner has acted in it since: the connector gets the link back, with the owner in control
  assert.equal((await f.call(`/session/${id}/message`, { text: 'mine', clientMessageId: randomUUID() })).status, 202);
  const late = await f.begin(id, DOT, f.terms(), { startRequest: startId });
  assert.deepEqual([late.status, late.body.code, late.body.owner_in_control, late.body.id], [409, 'owner_in_control', true, id]);
  assert.equal(f.prompts().length <= 3, true, 'one start, one other conversation, the owner\'s message');
});

test('supervisor-started replies count as unattended work and stop at the daily limit', async t => {
  const f = await fixture(t, 18523, 'replies');
  const id = await f.session('first');
  assert.equal((await f.call('/automation/settings', { group: 'limits', values: { dailyReplies: 1 } })).status, 200);
  const g = await f.grant(id), n = f.prompts().length;
  assert.equal(g.idle.may_continue, true);
  const one = await f.reply(id, g, g, 'Continue.');
  assert.equal(one.status, 202, JSON.stringify(one.body));
  assert.ok(await f.until(async () => f.prompts().length === n + 1 && await f.idle(id)));
  const st = (await f.status(id)).body;
  const two = await f.reply(id, g, st, 'Continue.');
  assert.deepEqual([two.status, two.body.code], [429, 'daily_limit'], JSON.stringify(two.body));
  await sleep(300);
  assert.equal(f.prompts().length, n + 1);
  assert.equal((await f.status(id)).body.status, 'active', 'held by a limit is not an uncertain delivery');
  // the limit does not hold the owner
  assert.equal((await f.call(`/session/${id}/message`, { text: 'mine', clientMessageId: randomUUID() })).status, 202);
});

test('Claude conversations: the same fence around an exact answer, an idle reply and take-back', async t => {
  const f = await fixture(t, 18524, 'replies');
  const offer = (await f.call('/voice/options', undefined, f.as(DOT))).body.claude[0], model = offer.id, effort = offer.efforts[0];
  const prompts = () => f.lines('calls'), heard = () => f.lines('calls.responses');
  const made = await f.call('/voice/start', { workspace: 'test', provider: 'claude', model, effort, text: '__QUESTION__', clientMessageId: randomUUID() }, f.as(DOT));
  assert.equal(made.status, 202, JSON.stringify(made.body));
  const id = made.body.id;
  let asked;
  assert.ok(await f.until(async () => { asked = (await f.call('/cli/session/' + id)).body?.questions?.[0]; return Boolean(asked); }), 'question waiting');
  const q = asked.questions[0].id, terms = f.terms({ decisions: ['Blue', 'Merge and deploy'], model, effort });
  const g = await f.grant(id, DOT, terms);
  assert.deepEqual(g.question_requests[0].questions[0].permitted, ['Blue']);
  assert.equal((await f.answer(id, asked.id, g, { [q]: ['Red'] })).body.code, 'not_delegated');
  assert.equal((await f.answer(id, randomUUID(), g, { [q]: ['Blue'] })).body.code, 'stale');
  assert.equal(heard().length, 0);
  const action = randomUUID();
  const ok = await f.answer(id, asked.id, g, { [q]: ['Blue'] }, action);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual((await f.answer(id, asked.id, g, { [q]: ['Blue'] }, action)).body, ok.body);
  assert.equal((await f.answer(id, asked.id, g, { [q]: ['Blue'] })).body.code, 'already_answered');
  assert.ok(await f.until(() => f.idle(id)));
  assert.equal(heard().length, 1, 'Claude heard one answer');
  assert.equal((await f.status(id)).body.status, 'active');
  // the owner asks for a decision (which takes the conversation back), then delegates again
  assert.equal((await f.call(`/session/${id}/message`, { text: '__CHOICES__', clientMessageId: randomUUID() })).status, 202);
  assert.equal((await f.status(id)).body.ended.reason, 'owner_steered');
  assert.ok(await f.until(async () => prompts().length === 2 && await f.idle(id)));
  const g2 = await f.grant(id, DOT, terms);
  assert.deepEqual([g2.decision.options, g2.decision.permitted, g2.decision.actionable], [['Merge and deploy', 'Don\'t merge yet'], ['Merge and deploy'], true]);
  assert.equal((await f.reply(id, g2, g2, 'Don\'t merge yet')).body.code, 'not_delegated');
  assert.equal((await f.reply(id, g, g2, 'Merge and deploy')).body.code, 'supervision_ended', 'the first grant is over');
  const sent = await f.call('/voice/message', { id, text: 'Merge and deploy', clientMessageId: randomUUID(), model, effort, supervision: f.fence(g2, { revision: g2.revision, decisionAt: g2.decision.decision_at }) }, f.as(DOT));
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  assert.ok(await f.until(async () => prompts().length === 3 && await f.idle(id)));
  assert.match(prompts().at(-1).text, /Merge and deploy/);
  assert.equal(prompts().at(-1).model, model);
  // taken back: the next supervised reply never reaches Claude
  const st = (await f.status(id)).body;
  assert.equal(st.idle.may_continue, true, JSON.stringify(st.idle));
  assert.equal((await f.takeBack(id)).body.took, true);
  const late = await f.call('/voice/message', { id, text: 'Continue.', clientMessageId: randomUUID(), model, effort, supervision: f.fence(g2, { revision: st.revision, decisionAt: st.idle.decision_at }) }, f.as(DOT));
  assert.deepEqual([late.status, late.body.code], [409, 'supervision_ended']);
  await sleep(400);
  assert.equal(prompts().length, 3);
});
