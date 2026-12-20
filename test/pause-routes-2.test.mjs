// 1.117: Pause all and Settings → Unattended work on the real server.mjs, continued from test/pause-routes.test.mjs
// (one file until the GitHub checks ran its tests on two runners; see the note at the top of that file).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, boot, tmpDir, bootWithPush, RETRIED } from './pause-fixture.mjs';

test('Plan ceilings that hold owner work: a queue drain and a retry wait, with one notice each, and the retry shows its next try', { timeout: 120_000 }, async t => {
  const dir = tmpDir(), data = path.join(dir, 'data'), now = Date.now(), reset = now + 3 * 86400_000;
  fs.mkdirSync(data, { recursive: true });
  // Claude's last reading: the weekly window at 93%, over a 90% ceiling, until it resets in 3 days
  fs.writeFileSync(path.join(data, 'usage-state.json'), JSON.stringify({ account: { status: 'allowed', windows: { seven_day: { utilization: 0.93, resetsAt: reset }, five_hour: { utilization: 0.2, resetsAt: now + 3600_000 } }, overage: {}, observedAt: now }, sessions: {} }));
  // Codex's 5-hour window reads 12% (the fake), over a 10% ceiling
  const s = await boot(t, 18950, { dir, env: { POCKET_AUTOMATION_CEILINGS_HOLD_OWNER_WORK: 'on', POCKET_AUTOMATION_CLAUDE_WEEKLY_CEILING: '90', POCKET_AUTOMATION_CODEX_FIVE_HOUR_CEILING: '10', POCKET_AUTOMATION_TICK_MS: '2000' } });
  for (const engine of ['claude', 'codex']) {
    const id = await s.start(engine, `ceiling host ${engine} __SLOW__`);
    assert.equal((await s.call(`/session/${s.e(id)}/message`, { text: `ceiling drain ${engine}`, mode: 'queue', approvalMode: 'full' })).status, 202);
    await s.idle(id); await sleep(1000);
    assert.ok(s.prompts(engine).includes(`ceiling host ${engine} __SLOW__`), `${engine}: the owner's own message is not held`);
    assert.ok(!s.prompts(engine).includes(`ceiling drain ${engine}`), `${engine}: the drain is held`);
    assert.equal((await s.session(id)).state.label, 'Queue paused');
  }
  const lim = await s.start('claude', 'ceiling limit __LIMIT__');
  await s.until(async () => (await s.session(lim))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');
  await s.until(() => s.logs().includes(`auto-resume re-armed (plan_ceiling) session=${lim}`), 15000, 'the retry to meet the ceiling');
  assert.ok(!s.prompts('claude').some(x => RETRIED.test(x)), 'the retry did not run');
  const st = (await s.session(lim)).state;
  assert.deepEqual([st.label, st.retryAt], ['Waiting for usage reset', reset], 'the conversation shows the re-armed time (the window\'s reset)');
  const a = (await s.call('/automation')).body;
  assert.deepEqual(a.notices.map(x => [x.reason, x.engine]).sort(), [['plan_ceiling', 'claude'], ['plan_ceiling', 'codex']], 'one notice for each window, however many starts it held');
  assert.match(a.notices.find(x => x.engine === 'claude').text, /weekly window is at 93%, over the 90% ceiling/);
  assert.equal(s.audit().filter(x => x.action === 'limit').length, 2);
});

test('Side chats: Pause all stops one that is answering, and Blocked refuses a new message', { timeout: 60_000 }, async t => {
  const s = await boot(t, 18951);
  const c = await s.start('claude', 'side parent'); await s.idle(c);
  const side = await s.call(`/session/${s.e(c)}/side`, { text: 'side question __SIDEHANG__' });
  assert.equal(side.status, 202, JSON.stringify(side.body));
  const chat = () => s.call(`/session/${s.e(c)}/side`).then(r => r.body.chat);
  await s.until(async () => (await chat())?.busy, 5000, 'the side chat to answer');
  assert.deepEqual((await s.call('/pause')).body.would.replies, { claude: 1, codex: 0, openrouter: 0 }, 'counted with Claude\'s replies');
  const p = await s.call('/pause', {});
  assert.deepEqual(p.body.stopped.replies, { claude: 1, codex: 0, openrouter: 0 });
  await s.until(async () => !(await chat())?.busy, 5000, 'the side chat to stop');
  assert.match(s.logs(), /side chat stop requested \(Pause all\) session=/);
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { ownMessages: 'blocked' } })).status, 200);
  const refused = await s.call(`/session/${s.e(c)}/side`, { text: 'side while blocked', side: side.body.side });
  assert.deepEqual([refused.status, refused.body], [409, { error: 'Pocket is paused. Resume to send.', paused: true }]);
  assert.equal((await s.call('/resume', {})).status, 200);
  assert.equal((await s.call(`/session/${s.e(c)}/side`, { text: 'side after resume', side: side.body.side })).status, 202);
});

test('A message the owner sent while background jobs held the earlier Claude login starts while paused, unless own messages are Blocked', { timeout: 120_000 }, async t => {
  const dir = tmpDir(); fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  const s = await boot(t, 18952, { dir, env: { POCKET_AFTER_JOBS_GRACE_MS: '50', CLAUDE_CONFIG_DIR: path.join(dir, 'config') } });
  const a = await s.start('claude', 'jobs a __BG_LONG__'); await s.idle(a);
  const b = await s.start('claude', 'jobs b __BG_LONG__'); await s.idle(b);
  // a sign-in to another account: both processes keep the earlier login while their jobs run
  const login = (await s.call('/claude/login/start', {})).body; assert.ok(login.id, JSON.stringify(login));
  await s.until(async () => (await s.call('/claude/login')).body.status === 'waiting', 5000, 'the sign-in to wait for its code');
  assert.equal((await s.call('/claude/login/code', { id: login.id, code: 'test-code#test-state' })).status, 200);
  await s.until(async () => (await s.call('/claude/login')).body.status === 'success', 5000, 'the sign-in');
  for (const [id, text] of [[a, 'after jobs a'], [a, 'after jobs a2'], [b, 'after jobs b']]) {
    const r = await s.call(`/session/${s.e(id)}/message`, { text, approvalMode: 'full' });
    assert.equal(r.status, 202); assert.equal(r.body.afterJobs, true, 'held for the jobs');
  }
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { backgroundJobs: false } })).status, 200);
  assert.equal((await s.call('/pause', {})).status, 200);
  // a job ends (the CLI says so in its output): the message held for it starts, paused or not, as the owner's own; the
  // second one held for the same jobs starts when the first one's reply ends (finalizeTurn), as the owner's own too
  const jobEnds = id => { const d = path.join(s.data, 'turnlogs'); fs.appendFileSync(path.join(d, fs.readdirSync(d).find(f => f.startsWith(id) && f.endsWith('.out.ndjson'))), JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }) + '\n'); };
  jobEnds(a);
  await s.until(() => s.prompts('claude').includes('after jobs a'), 15000, 'the held message to start while paused');
  await s.until(() => s.prompts('claude').includes('after jobs a2'), 15000, 'the second held message to start after the first, while paused');
  await s.idle(a); await sleep(300);
  assert.deepEqual((await s.queue(a)).items, []);
  assert.ok(!s.smeta()[a]?.lastOrigin, 'started as the owner\'s, not the queue\'s');
  // Blocked: it stays held, and Resume starts it (its jobs have ended)
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { ownMessages: 'blocked' } })).status, 200);
  jobEnds(b); await sleep(1500);
  assert.ok(!s.prompts('claude').includes('after jobs b'), 'Blocked: it does not start');
  assert.deepEqual((await s.queue(b)).items.map(i => [i.text, i.status]), [['after jobs b', 'pending']]);
  assert.equal((await s.call('/resume', {})).status, 200);
  await s.until(() => s.prompts('claude').includes('after jobs b'), 10000, 'the message kept while Blocked to start on Resume');
  await s.idle(b); await sleep(300);
  assert.deepEqual((await s.queue(b)).items, []);
  assert.equal(s.prompts('claude').filter(x => x === 'after jobs b').length, 1, 'once');
});

const outFile = (s, id) => { const d = path.join(s.data, 'turnlogs'); return path.join(d, fs.readdirSync(d).find(f => f.startsWith(id) && f.endsWith('.out.ndjson'))); };

test('Paused: a background agent\'s permission request that turns into a reply the agent started is stopped, with no push', { timeout: 60_000 }, async t => {
  const { s, push } = await bootWithPush(t, 18953);
  assert.equal((await s.call('/pause', {})).status, 200);
  const id = await s.start('claude', 'stand-in __BG_ASK__', { approvalMode: 'review' }); // the owner's own message runs while paused
  await s.until(() => s.logs().includes(`turn start (a background job asked for permission) session=${id}`), 10000, 'the stand-in turn');
  await s.until(() => push.for(id).length, 5000, 'the request\'s push');
  const before = push.for(id);
  assert.deepEqual(before, ['Open Pocket Code to review the pending action.']);
  // the agent itself starts replying while the request waits (another job of its finished, say)
  fs.appendFileSync(outFile(s, id), [{ type: 'system', subtype: 'init', session_id: id },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Another job finished; carrying on.' }] } },
    { type: 'result', subtype: 'success', result: 'done', duration_ms: 10 }].map(o => JSON.stringify(o) + '\n').join(''));
  await s.until(() => s.logs().includes(`stop requested (paused; the agent started a reply) session=${id}`), 8000, 'the reply to be stopped');
  await s.idle(id); await sleep(800);
  assert.deepEqual(push.for(id), before, 'no push for the stopped reply');
  assert.ok(!s.smeta()[id]?.lastOrigin);
  assert.equal(s.audit().filter(x => x.action === 'reply').length, 0, 'the agent\'s reply is not counted as a finished unattended reply');
});

// 1.124.2 (turns-04): a message the owner types while a background agent's request holds a stand-in turn is steered into
// it; the reply the CLI then gives is the owner's. It was stopped as one the agent started (while paused, with the
// process and the background agent), and unpaused, answering the request first left it to run as one the agent started.
test('The owner\'s message steered into a background agent\'s stand-in turn is the owner\'s reply: not stopped while paused, not counted as the agent\'s', { timeout: 60_000 }, async t => {
  const s = await boot(t, 18967, { env: { POCKET_TEST_BG_MS: '4000' } });
  const runnerPid = id => { const d = path.join(s.data, 'turnlogs'); return JSON.parse(fs.readFileSync(path.join(d, fs.readdirSync(d).find(f => f.startsWith(id) && f.endsWith('.runner.json'))), 'utf8')).pid; };
  const standIn = async text => {
    const id = await s.start('claude', text, { approvalMode: 'review' });
    await s.until(() => s.logs().includes(`turn start (a background job asked for permission) session=${id}`), 10000, 'the stand-in turn');
    return id;
  };
  assert.equal((await s.call('/pause', {})).status, 200);
  const id = await standIn('stand-in paused __BG_ASK__');
  const pid = runnerPid(id);
  const m = await s.call(`/session/${s.e(id)}/message`, { text: 'owner while paused', approvalMode: 'review' });
  assert.deepEqual([m.status, m.body.steered], [202, true], JSON.stringify(m.body));
  await s.until(() => (s.logs().match(new RegExp(`turn done session=${id}`, 'g')) || []).length === 2, 8000, 'the owner\'s reply to end');
  assert.ok(!s.logs().includes(`stop requested (paused; the agent started a reply) session=${id}`), 'the owner\'s reply was not stopped');
  assert.equal((await s.session(id)).messages.at(-1).role, 'assistant');
  process.kill(pid, 0); // the process, and the background agent in it, still run
  assert.equal((await s.call(`/session/${s.e(id)}/approvals`)).body.requests.length, 1, 'the agent\'s request still waits for an answer');
  assert.equal((await s.call('/resume', {})).status, 200);

  // unpaused: the request answered before the CLI answers the message, so the stand-in has nothing left to wait for
  const u = await standIn('stand-in running __BG_ASK__');
  assert.equal((await s.call(`/session/${s.e(u)}/message`, { text: 'owner while running', approvalMode: 'review' })).body.steered, true);
  const req = (await s.call(`/session/${s.e(u)}/approvals`)).body.requests[0];
  assert.equal((await s.call(`/session/${s.e(u)}/approvals/${req.id}/decision`, { decision: 'allow' })).status, 200);
  await s.until(() => (s.logs().match(new RegExp(`turn done session=${u}`, 'g')) || []).length === 2, 8000, 'the owner\'s reply to end');
  assert.ok(!s.logs().includes(`turn start (started by the agent) session=${u}`), 'the owner\'s reply did not become one the agent started');
  assert.ok(!s.logs().includes(`turn done (background job's request answered) session=${u}`), 'the stand-in was not closed under it');
});

test('Paused after the gate passed on Claude: a queued message stays pending and a retry is held; each runs once after Resume', { timeout: 120_000 }, async t => {
  const gap = path.join(tmpDir(), 'start-gap');
  const s = await boot(t, 18954, { env: { POCKET_TEST_START_GAP: gap } }); // while `gap` exists, a queue or retry start waits 1.5 s after its gate
  const gatePassed = (origin, id) => !s.logs().includes(`unattended start held (paused) origin=${origin} session=${id}`);

  // a queued message: the gate passes as the reply before it ends, Pause all lands before startTurn
  const q = await s.start('claude', 'gap host __SLOW__');
  assert.equal((await s.call(`/session/${s.e(q)}/message`, { text: 'gap queued', mode: 'queue', approvalMode: 'full' })).status, 202);
  fs.writeFileSync(gap, '');
  await s.until(() => s.logs().includes(`test start gap session=${q}`), 15000, 'the queued message to pass its gate');
  assert.equal((await s.call('/pause', {})).status, 200);
  await sleep(2500);
  assert.ok(gatePassed('queue', q), 'Pause all landed after the gate');
  assert.ok(!s.prompts('claude').includes('gap queued'), 'the queued message did not start');
  assert.deepEqual((await s.queue(q)).items.map(i => [i.text, i.status]), [['gap queued', 'pending']]);
  assert.equal((await s.session(q)).state.label, 'Queue paused');
  assert.match(s.logs(), new RegExp(`queue start held \\(paused\\) session=${q}`));
  fs.unlinkSync(gap);
  assert.equal((await s.call('/resume', {})).status, 200);
  const item = (await s.queue(q)).items[0];
  assert.equal((await s.call(`/session/${s.e(q)}/queue/start`, { itemId: item.id })).status, 200);
  await s.until(() => s.prompts('claude').includes('gap queued'), 10000, 'the row started after Resume');
  await s.idle(q); await sleep(500);
  assert.equal(s.prompts('claude').filter(x => x === 'gap queued').length, 1, 'once');
  assert.deepEqual((await s.queue(q)).items, []);

  // a usage-limit retry: its timer and marker are gone by then, so the refusal must hold it again
  const lim = await s.start('claude', 'gap limit __LIMIT__');
  await s.until(async () => (await s.session(lim))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');
  fs.writeFileSync(gap, '');
  await s.until(() => s.logs().includes(`test start gap session=${lim}`), 20000, 'the retry to pass its gate');
  assert.equal((await s.call('/pause', {})).status, 200);
  await sleep(2500);
  assert.ok(gatePassed('retry', lim), 'Pause all landed after the gate');
  assert.ok(!s.prompts('claude').some(x => RETRIED.test(x)), 'the retry did not start');
  const st = (await s.session(lim)).state;
  assert.deepEqual([st.label, st.held], ['Retry held', true]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'turnlogs', `${lim}.retry.json`), 'utf8')).held, true, 'its marker is back, held');
  assert.deepEqual((await s.call('/pause')).body.held, { retries: 1, checkbacks: 0 });
  fs.unlinkSync(gap);
  assert.equal((await s.call('/resume', {})).body.rearmed, 1);
  await s.until(() => s.prompts('claude').some(x => RETRIED.test(x)), 15000, 'the retry after Resume');
  await s.idle(lim); await sleep(500);
  assert.equal(s.prompts('claude').filter(x => RETRIED.test(x)).length, 1, 'once');
});

test('Paused after the gate passed on OpenRouter (a retry reopening its conversation after a restart): held, and runs once after Resume', { timeout: 120_000 }, async t => {
  const dir = tmpDir(), slow = path.join(tmpDir(), 'slow-load'), env = { FAKE_ACP_SLOW_LOAD: slow };
  let s = await boot(t, 18955, { dir, env });
  const lim = await s.start('acp', 'acp gap limit __LIMIT__');
  await s.until(async () => (await s.session(lim))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');
  // a restart closes the OpenCode process, so the retry reopens it; while `slow` exists the reopen answers 1.5 s late
  await s.stop();
  fs.writeFileSync(slow, '');
  s = await boot(t, 18956, { dir, env });
  const loads = () => { try { return fs.readFileSync(slow + '.loads', 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  await s.until(() => loads().length, 20000, 'the retry to reopen the conversation');
  assert.equal((await s.call('/pause', {})).status, 200);
  await sleep(2500);
  assert.ok(!s.logs().includes(`unattended start held (paused) origin=retry session=${lim}`), 'Pause all landed after the gate');
  assert.ok(!s.prompts('acp').some(x => RETRIED.test(x)), 'the retry did not start');
  assert.match(s.logs(), new RegExp(`auto-resume held \\(paused\\) session=${lim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  const st = (await s.session(lim)).state;
  assert.deepEqual([st.label, st.held], ['Retry held', true]);
  fs.unlinkSync(slow);
  assert.equal((await s.call('/resume', {})).body.rearmed, 1);
  await s.until(() => s.prompts('acp').some(x => RETRIED.test(x)), 15000, 'the retry after Resume');
  await s.idle(lim); await sleep(500);
  assert.equal(s.prompts('acp').filter(x => RETRIED.test(x)).length, 1, 'once');
});

// 1.124.1 (unattended-01): Pause all is the emergency stop, so it must work when Pocket cannot write its settings (a full
// disk, a read-only data folder). Here pocket-settings.json.tmp is a directory, so every settings save throws. The pause
// still stops and holds everything, holds in memory, and says it was not saved; a later save or press saves it.
const settingsWriteFails = s => fs.mkdirSync(path.join(s.data, 'pocket-settings.json.tmp'));
const settingsWriteWorks = s => fs.rmdirSync(path.join(s.data, 'pocket-settings.json.tmp'));
const savedSettings = s => JSON.parse(fs.readFileSync(path.join(s.data, 'pocket-settings.json'), 'utf8'));
const armedRetry = async (s, text) => {
  const id = await s.start('claude', text);
  await s.until(async () => (await s.session(id))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');
  return id;
};
const retried = (s, id) => s.claudeCalls().some(c => c.id === id && /interrupted by an API rate limit/.test(c.text || ''));
test('Pause all when the settings cannot be saved: everything stops and is held, the answer and the banner say it was not saved, and a later save keeps it', { timeout: 120_000 }, async t => {
  const s = await boot(t, 18958);
  assert.equal((await s.call('/automation/settings', { group: 'checkbacks', values: { checkbacks: true, spacingSec: 0 } })).status, 200);
  const id = await s.start('claude', 'unsaved runaway __HANG__');
  await s.running(id);
  const token = await s.until(() => s.claudeCalls().filter(c => c.id === id).at(-1)?.runnerToken, 15000, 'the runner token');
  const added = await s.call('/checkbacks/agent/add', { at: '+15m', note: 'Look again' }, { ...s.bearer(), 'x-pocket-runner': token });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const limited = await armedRetry(s, 'unsaved limit __LIMIT__');

  settingsWriteFails(s);
  const p = await s.call('/pause', {});
  await s.idle(id); // the running reply stopped
  assert.equal(p.status, 200, `the pause happens: ${JSON.stringify(p.body)}`);
  assert.equal(p.body.paused.unsaved, true, 'and the answer says it was not saved');
  assert.deepEqual([p.body.stopped.replies, p.body.stopped.retries, p.body.stopped.checkbacks], [{ claude: 1, codex: 0, openrouter: 0 }, 1, 1]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'turnlogs', `${limited}.retry.json`), 'utf8')).held, true, 'the retry is held');
  assert.equal((await s.call('/checkbacks')).body.checkbacks.find(c => c.id === added.body.checkback.id).status, 'held', 'the check-back is held');
  assert.equal(s.audit().filter(x => x.action === 'pause').length, 1, 'the pause is in the audit');
  assert.match(s.logs(), /Pause all: the pause could not be saved/);
  assert.equal(savedSettings(s).paused, undefined, 'the saved file does not have it');
  assert.equal((await s.call('/me')).body.paused.at, p.body.paused.at);
  assert.equal((await s.call('/pause')).body.paused.unsaved, true, 'the confirmation and the banner read it too');
  assert.equal((await s.call('/sessions')).body.pause.paused.unsaved, true);

  // a second press while it still cannot be saved: no ordinary success
  const again = await s.call('/pause', {});
  assert.equal(again.status, 200);
  assert.deepEqual([again.body.paused.at, again.body.paused.unsaved], [p.body.paused.at, true], 'still paused, still not saved');
  assert.deepEqual(again.body.stopped.replies, { claude: 0, codex: 0, openrouter: 0 });
  assert.equal(s.audit().filter(x => x.action === 'pause').length, 1, 'one audit line for one pause');
  await sleep(6000); // past the retry's time: held, it does not run
  assert.ok(!retried(s, limited), 'the held retry did not run');

  // the write works again: the next settings change saves the pause with it, and the answer no longer warns
  settingsWriteWorks(s);
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { confirm: false } })).status, 200);
  assert.equal(savedSettings(s).paused.at, p.body.paused.at, 'saved now, so a restart keeps it');
  assert.equal((await s.call('/pause')).body.paused.unsaved, undefined);
  const third = await s.call('/pause', {});
  assert.deepEqual([third.status, third.body.paused.at, third.body.paused.unsaved], [200, p.body.paused.at, undefined]);
  const r = await s.call('/resume', {});
  assert.deepEqual(r.body, { ok: true, paused: null, rearmed: 1, inboxWatch: null, checkbacks: { run: 0, missed: 0 } });
  assert.equal(savedSettings(s).paused, undefined);
  await s.until(() => retried(s, limited), 15000, 'the retry to run after Resume');
  assert.equal((await s.call('/checkbacks')).body.checkbacks.find(c => c.id === added.body.checkback.id).status, 'pending', 'the check-back is let go');
});

test('Resume when the settings cannot be saved: a saved pause stays paused and held, and says so; a pause that was never saved resumes', { timeout: 120_000 }, async t => {
  const s = await boot(t, 18959);
  // a pause that was never saved: the saved file already says running, so Resume goes ahead
  const first = await armedRetry(s, 'resume unsaved limit __LIMIT__');
  settingsWriteFails(s);
  assert.equal((await s.call('/pause', {})).body.paused.unsaved, true);
  const r1 = await s.call('/resume', {});
  assert.deepEqual([r1.status, r1.body.paused, r1.body.rearmed], [200, null, 1], JSON.stringify(r1.body));
  assert.equal((await s.call('/me')).body.paused, null);
  await s.until(() => retried(s, first), 15000, 'the retry to run after Resume');
  await s.idle(first);

  // a saved pause, then the write fails: Resume refuses, and Pocket stays paused with everything held
  settingsWriteWorks(s);
  const limited = await armedRetry(s, 'resume saved limit __LIMIT__');
  const p = await s.call('/pause', {});
  assert.deepEqual([p.status, p.body.paused.unsaved, p.body.stopped.retries], [200, undefined, 1]);
  assert.equal(savedSettings(s).paused.at, p.body.paused.at);
  settingsWriteFails(s);
  const r = await s.call('/resume', {});
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.match(r.body.error, /could not save/i); assert.match(r.body.error, /still paused/i);
  assert.equal(r.body.paused.at, p.body.paused.at);
  assert.equal((await s.call('/me')).body.paused.at, p.body.paused.at, 'still paused');
  assert.deepEqual((await s.call('/pause')).body.held, { retries: 1, checkbacks: 0 }, 'the retry is still held, and the banner shows it with Resume');
  assert.ok(!s.audit().some(x => x.action === 'resume' && Date.parse(x.at) >= Date.parse(p.body.paused.at)), 'no resume in the audit');
  // a settings change that cannot be saved is not kept either
  const before = (await s.call('/automation')).body.groups[0].settings.find(x => x.key === 'confirm').value;
  const change = await s.call('/automation/settings', { group: 'pause', values: { confirm: !before } });
  assert.equal(change.status, 503, JSON.stringify(change.body)); assert.match(change.body.error, /could not save/i);
  assert.equal((await s.call('/automation')).body.groups[0].settings.find(x => x.key === 'confirm').value, before, 'nothing changed');
  await sleep(6000);
  assert.ok(!retried(s, limited), 'the held retry did not run');
  const again = await s.call('/resume', {});
  assert.equal(again.status, 503, 'a second Resume still sees the pause');

  settingsWriteWorks(s);
  const ok = await s.call('/resume', {});
  assert.deepEqual(ok.body, { ok: true, paused: null, rearmed: 1, inboxWatch: null, checkbacks: { run: 0, missed: 0 } });
  assert.equal(savedSettings(s).paused, undefined);
  await s.until(() => retried(s, limited), 15000, 'the retry to run after Resume');
});

test('Pause all when the check-backs cannot be saved: the rest is still stopped and held, and the pause is recorded', { timeout: 60_000 }, async t => {
  const s = await boot(t, 18960);
  assert.equal((await s.call('/automation/settings', { group: 'checkbacks', values: { checkbacks: true, spacingSec: 0 } })).status, 200);
  const id = await s.start('claude', 'cb store runaway __HANG__');
  await s.running(id);
  const token = await s.until(() => s.claudeCalls().filter(c => c.id === id).at(-1)?.runnerToken, 15000, 'the runner token');
  for (const at of ['+15m', '+30m']) assert.equal((await s.call('/checkbacks/agent/add', { at, note: 'Look again' }, { ...s.bearer(), 'x-pocket-runner': token })).status, 201);
  const limited = await armedRetry(s, 'cb store limit __LIMIT__');
  fs.mkdirSync(path.join(s.data, 'checkbacks.json.tmp')); // the check-back store's write fails
  const p = await s.call('/pause', {});
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual([p.body.stopped.replies.claude, p.body.stopped.retries, p.body.paused.unsaved], [1, 1, undefined]);
  await s.idle(id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'turnlogs', `${limited}.retry.json`), 'utf8')).held, true);
  assert.equal(s.audit().filter(x => x.action === 'pause').length, 1, 'the pause is in the audit');
  assert.equal((s.logs().match(/pause: check-back not held/g) || []).length, 2, 'each check-back it could not hold is logged');
  fs.rmdirSync(path.join(s.data, 'checkbacks.json.tmp'));
  assert.equal((await s.call('/resume', {})).body.rearmed, 1);
});

// 1.124.3 (turns-08): the queue's Start lost a race to another start (a message sent in the moment between the press and the
// reply). startTurn refused it as busy before writing anything, but the row was marked "Start was not confirmed" and held up
// the queue until the owner reviewed it. Nothing was dispatched, so the row goes back to pending and runs after that reply.
test('a queued start that finds a reply already running goes back to pending and runs after it', { timeout: 60_000 }, async t => {
  const gap = path.join(tmpDir(), 'start-gap');
  const s = await boot(t, 18987, { env: { POCKET_TEST_START_GAP: gap } }); // while `gap` exists, a queue start waits 1.5 s after its gate
  const id = await s.start('claude', 'race host');
  await s.idle(id);
  assert.equal((await s.call(`/session/${s.e(id)}/message`, { text: 'race queued', mode: 'queue', approvalMode: 'full' })).status, 202);
  const item = (await s.queue(id)).items[0];
  fs.writeFileSync(gap, '');
  const pressed = s.call(`/session/${s.e(id)}/queue/start`, { itemId: item.id }); // the queue's Start
  await s.until(() => s.logs().includes(`test start gap session=${id}`), 15000, 'the Start to be on its way');
  fs.unlinkSync(gap);
  assert.equal((await s.call(`/session/${s.e(id)}/message`, { text: 'race sent __SLOW__', approvalMode: 'full' })).status, 202); // another tab sends
  const r = await pressed;
  assert.deepEqual((await s.queue(id)).items.map(i => [i.text, i.status, i.error]), [['race queued', 'pending', undefined]], 'not "Start was not confirmed"');
  assert.equal(r.status, 409, JSON.stringify(r.body)); // busy, not "Queue could not be saved"
  await s.until(() => s.prompts('claude').includes('race queued'), 15000, 'the row to run after the reply that took its place');
  await s.idle(id); await sleep(300);
  assert.equal(s.prompts('claude').filter(x => x === 'race queued').length, 1, 'once');
  assert.deepEqual((await s.queue(id)).items, []);
});

// 1.124.4: when automation-state.json cannot be written (here a directory sits where its temporary file goes, so only
// this file fails), today's counts are kept in memory and the Automation page says a restart may lower them; the log
// has one line for it, however often the page is opened.
test('Today\'s counts that cannot be saved: Settings → Unattended work warns, and the log says it once', { timeout: 60_000 }, async t => {
  const dir = tmpDir(), data = path.join(dir, 'data');
  fs.mkdirSync(path.join(data, 'automation-state.json.tmp'), { recursive: true });
  fs.writeFileSync(path.join(data, 'automation-state.json'), JSON.stringify({ today: { day: '2020-01-01', startedRoot: 3, replies: 3 }, days: [] })); // an earlier day: opening the page rolls it over and saves
  const s = await boot(t, 18988, { dir });
  const view = (await s.call('/automation')).body;
  assert.ok(view.warnings.some(w => /^Today's counts of unattended replies and OpenRouter spend could not be saved, so after a restart they may be lower/.test(w)), JSON.stringify(view.warnings));
  assert.equal((await s.call('/automation')).body.warnings.length, view.warnings.length);
  assert.equal(s.logs().match(/automation-state\.json could not be saved \(EISDIR\)/g)?.length, 1, s.logs().slice(-1500));
});

// 1.124.4: an audit line that cannot be written (here a directory sits where automation-audit.jsonl goes) does not stop
// the change it records, and the log says so once, without the line itself.
test('Automation audit lines that cannot be written: the settings change still saves, and the log says so once', { timeout: 60_000 }, async t => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'data', 'automation-audit.jsonl'), { recursive: true });
  const s = await boot(t, 18989, { dir });
  for (const n of [3, 4]) assert.equal((await s.call('/automation/settings', { group: 'limits', values: { dailyReplies: n } })).status, 200);
  assert.equal(savedSettings(s).automation.limits.dailyReplies, 4);
  const notes = s.logs().match(/automation-audit\.jsonl could not be written: 1 audit line lost since the last note/g) || [];
  assert.equal(notes.length, 1, s.logs().slice(-1500));
  assert.ok(!/dailyReplies/.test(s.logs()), 'nothing of the line itself');
});
