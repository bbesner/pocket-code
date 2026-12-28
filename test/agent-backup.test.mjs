// A backup model for Pocket Agents, on the real server (docs/plans/agent-backup-model.md, section 8): when an assignment's
// run cannot start or its model fails, the same event runs once more on a second engine and model. The T numbers are the
// plan's. The pure rules and the run store are in test/agent-backup-store.test.mjs, restarts in agent-backup-restart.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PREFACE } from '../agent-backup.mjs';
import { boot, repo, sleep, efforts, ASTRA, SOL, ENGINE_TEXT } from './agent-backup-fixture.mjs';

const OPENROUTER = { engine: 'acp' };

// ---------- switched off: today's behaviour ----------
const BACKUP_FIELDS = ['backup', 'backupOf', 'backupReason', 'brief', 'access', 'usedTools', 'refused', 'noticeDue', 'modelLabel', 'failReason'];
const noBackupFields = s => { for (const r of s.runs()) assert.deepEqual(BACKUP_FIELDS.filter(f => f in r), [], JSON.stringify(r)); };

test('T1. Switch off, the main run fails: one run, today\'s push, no new field in job-keys.json or the API', { timeout: 60_000 }, async t => {
  const s = await boot(t, { on: false });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fail here __APIERR__' });
  await s.hook(a);
  const [run] = await s.settled(a.id, 1);
  await s.until(() => s.agentPushes().length, 'the push');
  await s.ticks(10);
  assert.equal(s.runsOf(a.id).length, 1);
  assert.deepEqual([run.status, run.outcome], ['failed', 'error']);
  assert.equal(s.codexCalls().length, 0, 'nothing ran on the other engine');
  assert.deepEqual(Object.keys(run).sort(), ['conversation', 'endedAt', 'engine', 'idempotencyKey', 'keyId', 'keyName', 'model', 'effort', 'outcome', 'run', 'specialistPhase', 'startedAt', 'status'].sort());
  assert.deepEqual(s.agentPushes().map(p => [p.title, p.body, p.tag, p.url]), [[run.keyName, 'The assignment needs attention', 'specialist:' + run.run, '/#/chat/' + run.conversation]]);
  const view = await s.view(agent, a.id);
  assert.deepEqual([view.paused, view.held, view.queued], [false, null, 0]);
  for (const k of ['lastFailure', 'backupPending']) assert.ok(!(k in view), k);
  assert.deepEqual(Object.keys(view.runs[0]).filter(k => BACKUP_FIELDS.concat('backupNote').includes(k)), []);
  assert.deepEqual(s.audit().filter(l => l.action === 'agent' && /^backup/.test(l.event || '')), []);
  noBackupFields(s);
});

test('T2. Switch off, the start fails: the assignment is paused with today\'s words and no push is sent', { timeout: 60_000 }, async t => {
  const s = await boot(t, { on: false });
  const agent = await s.agent({ engine: 'codex' }), a = await s.assign(agent, { task: 'Plain fixture' });
  fs.writeFileSync(path.join(s.dir, 'codex-init-fail'), '1');
  await s.hook(a);
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.status, run.outcome, run.specialistPhase], ['failed', 'not_started', 'launching']);
  const view = await s.until(async () => { const v = await s.view(agent, a.id); return v.paused ? v : null; }, 'the pause');
  assert.deepEqual([view.held, view.queued], ['Start failed. Review the last run.', 0]);
  await s.ticks(10);
  assert.equal(s.runsOf(a.id).length, 1);
  assert.equal(s.claudeCalls().length, 0);
  assert.deepEqual(s.agentPushes(), []);
  noBackupFields(s);
});

test('T3. Switch off, a usage limit: the retry is armed and runs on the main engine', { timeout: 60_000 }, async t => {
  const s = await boot(t, { on: false });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Hit it __CLAUDE_LIMIT__' });
  await s.hook(a);
  const waiting = await s.until(() => s.runsOf(a.id).find(r => r.limited), 'the limit');
  assert.equal(waiting.status, 'working'); noBackupFields(s);
  assert.equal((await s.view(agent, a.id)).runs[0].status, 'waiting');
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.status, run.outcome, run.run], ['done', 'ok', waiting.run]);
  assert.equal(s.claudeCalls().length, 2, 'the run and its retry');
  assert.equal(s.codexCalls().length, 0);
  assert.equal(s.runsOf(a.id).length, 1);
  await s.until(() => s.agentPushes().length, 'the push');
  assert.equal(s.agentPushes()[0].body, 'Test response.', 'the first line of the reply');
  assert.ok(s.push.got.some(p => /Usage limit reached\. Picks up again at/.test(p.body)), 'the conversation\'s own usage-limit push');
  noBackupFields(s);
});

// ---------- switched on: which model the backup is, and what it gets ----------
const pair = list => [list.find(r => !r.backupOf), list.find(r => r.backupOf)];
// The labels and ids the server itself offers, so no test holds a model's name.
const models = async (s, engine) => (await s.ok(`/${engine}/models`)).models;
const label = async (s, engine, id) => (await models(s, engine)).find(m => m.id === id).label;
const newestOpus = async s => (await models(s, 'claude')).map(m => m.id).filter(id => /^claude-opus-/.test(id)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
const lastPush = (s, main) => s.until(() => s.agentPushes().filter(p => p.tag === 'specialist:' + main.run).at(-1), 'the push of ' + main.run);
const claudeDir = (s, id) => s.lines(path.join(s.dir, 'sessions', 'test-workspace', id + '.jsonl')).find(l => l.cwd).cwd;
const codexDir = (s, id) => fs.readFileSync(path.join(s.dir, 'sessions', id.replace(/^\w+:/, '') + '.cwd'), 'utf8');
// Changes an agent's stored profile while the server is stopped (the backup's own settings are saved by the profile editor).
const setProfile = (s, agent, change) => {
  const file = path.join(s.data, 'specialists.json'), state = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(state.agents.find(a => a.id === agent).profile, change);
  fs.writeFileSync(file, JSON.stringify(state));
};
const CODEX_ACCESS = { review: ['read-only', 'untrusted'], full: ['danger-full-access', 'never'] }; // a Codex thread's sandbox and approval policy
const HELD_BOOT = { POCKET_JOB_SETTLE_BOOT_MS: '5000' }; // no backup starts in this time after boot: a window to act while one is pending

test('T4, T14, T43, T44. A Claude agent\'s backup runs on the newest Astra, with the same event, folder, access and instructions', { timeout: 60_000 }, async t => {
  const s = await boot(t);
  for (const approvalMode of ['review', 'full']) {
    const agent = await s.agent({ approvalMode }), a = await s.assign(agent, { task: 'Read the figures __APIERR__' });
    await s.hook(a, { id: 'event-' + approvalMode, note: 'fixture body' });
    const list = await s.settled(a.id, 2), [main, backup] = pair(list);
    assert.deepEqual([main.status, main.outcome, main.engine, main.backup.state, main.backup.reason, main.backup.run, main.backup.usedTools], ['failed', 'error', 'claude', 'started', 'error', backup.run, 'no']);
    assert.deepEqual([backup.status, backup.outcome, backup.engine, backup.model, backup.backupOf, backup.backupReason], ['done', 'ok', 'codex', 'gpt-6-astra', main.run, 'error']);
    const [first, second] = s.callsOf(a.id);
    assert.deepEqual([first.engine, second.engine, second.model], ['claude', 'codex', 'gpt-6-astra']);
    assert.equal(second.text, first.text, 'the same text, with the event in it');
    assert.match(second.text, /fixture body/);
    assert.equal(codexDir(s, backup.conversation), claudeDir(s, first.id), 'the same folder');
    const thread = s.lines(path.join(s.dir, 'calls.threads')).at(-1);
    assert.match(first.systemPrompt, /Follow the fixture rules\./); assert.match(thread.developerInstructions, /Follow the fixture rules\./);
    assert.equal(first.permissionMode === 'bypassPermissions', approvalMode === 'full', approvalMode);
    assert.deepEqual([thread.sandbox, thread.approvalPolicy], CODEX_ACCESS[approvalMode], approvalMode);
    const push = await lastPush(s, main);
    assert.equal(push.body, `On the backup (${await label(s, 'codex', 'gpt-6-astra')}): Codex test response.`);
    assert.deepEqual([push.title, push.url], [main.keyName, '/#/chat/' + backup.conversation]);
    assert.equal(s.agentPushes().filter(p => p.title === main.keyName).length, 1, 'no push while the backup was pending');
    assert.equal((await s.session(backup.conversation)).title, main.keyName + ' (backup)');
    for (const r of s.runs()) assert.ok(!('brief' in r), 'the text with the event\'s data is gone');
    assert.equal((await s.view(agent, a.id)).queued, 0);
  }
});

test('T14. An assignment lowered to Review before the backup starts: the backup gets Review; raised to Full: it keeps Review', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT }), made = {};
  for (const [from, to] of [['full', 'review'], ['review', 'full']]) {
    const agent = await s.agent({ approvalMode: from }), a = await s.assign(agent, { task: `From ${from} __APIERR__` });
    await s.hook(a);
    await s.until(() => s.runsOf(a.id)[0]?.backup?.state === 'pending', 'the pending backup');
    const r = await s.act(agent, a.id, { action: 'update', task: `From ${from} __APIERR__`, repeat: 'webhook', approvalMode: to });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    made[from] = a;
  }
  for (const from of ['full', 'review']) {
    await s.settled(made[from].id, 2);
    const [first, second] = s.callsOf(made[from].id);
    assert.equal(first.permissionMode === 'bypassPermissions', from === 'full');
    const thread = s.lines(path.join(s.dir, 'calls.threads')).filter(x => x.method === 'thread/start')[s.codexCalls().findIndex(c => c.threadId === second.threadId)];
    assert.deepEqual([thread.sandbox, thread.approvalPolicy], CODEX_ACCESS.review, from);
  }
});

test('T5, T7. A Codex agent\'s backup runs on the newest Opus offered; Ultra becomes Max there', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { FAKE_CODEX_MODELS: JSON.stringify([{ ...ASTRA, supportedReasoningEfforts: efforts('low', 'high', 'max', 'ultra') }, SOL]) } });
  const agent = await s.agent({ engine: 'codex', model: 'gpt-6-astra', effort: 'ultra' }), a = await s.assign(agent, { task: 'Do it __CODEX_FAIL__' });
  await s.hook(a);
  const [main, backup] = pair(await s.settled(a.id, 2)), [second, first] = s.callsOf(a.id), opus = (await newestOpus(s)).replace('[1m]', ''); // Claude's calls come first
  assert.deepEqual([main.engine, main.outcome, first.model, first.effort], ['codex', 'error', 'gpt-6-astra', 'ultra']);
  assert.deepEqual([backup.engine, backup.model.replace('[1m]', ''), backup.effort, backup.outcome], ['claude', opus, 'max', 'ok']);
  assert.deepEqual([second.engine, second.model.replace('[1m]', ''), second.effort], ['claude', opus, 'max']);
});

test('T6, T7. A newer Astra is used as soon as it is listed, with no change to the agent; a level it lacks becomes the highest one below', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent({ effort: 'max' }), a = await s.assign(agent, { task: 'Do it __APIERR__' });
  await s.hook(a);
  await s.settled(a.id, 2);
  assert.deepEqual([s.codexCalls()[0].model, s.codexCalls()[0].effort], ['gpt-6-astra', 'high'], 'Max is not on its list: its highest level below');
  const profile = () => s.json('specialists.json').agents.find(x => x.id === agent).profile, before = profile();
  s = await s.restart({ env: { FAKE_CODEX_MODELS: JSON.stringify([{ ...ASTRA, id: 'gpt-6.5-astra', displayName: 'GPT-6.5-Astra', supportedReasoningEfforts: efforts('low', 'medium') }, ASTRA, SOL]) } });
  await s.hook(a, { id: 'event-2' });
  await s.settled(a.id, 4);
  assert.deepEqual([s.codexCalls()[1].model, s.codexCalls()[1].effort], ['gpt-6.5-astra', 'medium']);
  assert.deepEqual(profile(), before, 'nothing resolved is saved on the agent');
});

test('T8, T9. A chosen backup uses its saved engine, model and effort; off for the agent, there is one run and the push says so', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const chosen = await s.agent(), off = await s.agent({ model: await newestOpus(s) });
  await s.stop();
  setProfile(s, chosen, { backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-6-sol', backupEffort: 'low' });
  setProfile(s, off, { backup: 'off' });
  s = await s.restart();
  const a = await s.assign(chosen, { task: 'Chosen __APIERR__' }), b = await s.assign(off, { task: 'Off __APIERR__' });
  await s.hook(a); await s.hook(b);
  const [, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([backup.engine, backup.model, backup.effort], ['codex', 'gpt-6-sol', 'low']);
  assert.deepEqual(s.codexCalls().map(c => [c.model, c.effort]), [['gpt-6-sol', 'low']]);
  const [run] = await s.settled(b.id, 1), push = await lastPush(s, run);
  await s.ticks(10);
  assert.equal(s.runsOf(b.id).length, 1);
  assert.deepEqual([run.backup.state, run.backup.why], ['none', 'agent_off']);
  assert.equal(push.body, `Not finished. ${run.modelLabel}: the model returned an error. No backup ran: the backup is off for this agent.`);
  assert.equal(run.modelLabel, await label(s, 'claude', await newestOpus(s)));
});

// ---------- when a backup starts ----------
test('T12, T29. An error, a process exit, a start that throws, a stall and a sign-in error each give exactly one backup run', { timeout: 90_000 }, async t => {
  const s = await boot(t, { env: { POCKET_STALL_MS: '2500', FAKE_CLAUDE_LIMIT_TEXT: 'Invalid API key · Please run /login' } });
  const hang = path.join(s.dir, 'hang'), hung = async a => { fs.writeFileSync(hang, ''); await s.hook(a); return s.until(() => s.callsOf(a.id)[0], 'the hanging run').then(c => { fs.unlinkSync(hang); return c; }); };
  const cases = {
    error: async a => s.hook(a),
    exited: async a => { const c = await hung(a); await sleep(200); process.kill(c.pid, 'SIGKILL'); },
    not_started: async a => { fs.writeFileSync(path.join(s.dir, 'codex-init-fail'), '1'); await s.hook(a); },
    stalled: async a => { await hung(a); },
    signed_out: async a => s.hook(a),
  };
  const task = { error: 'Fails __APIERR__', signed_out: 'Signed out __CLAUDE_LIMIT__' };
  for (const [reason, go] of Object.entries(cases)) {
    const agent = await s.agent({ engine: reason === 'not_started' ? 'codex' : 'claude' }), a = await s.assign(agent, { task: task[reason] || 'Plain ' + reason });
    await go(a);
    const [main, backup] = pair(await s.settled(a.id, 2, 'both runs of ' + reason));
    assert.deepEqual([main.status, main.backup.reason, main.backup.state], ['failed', reason, 'started']);
    assert.deepEqual([backup.status, backup.engine], ['done', main.engine === 'claude' ? 'codex' : 'claude'], reason);
    assert.equal(main.backup.usedTools, reason === 'stalled' ? 'unknown' : 'no', reason);
    assert.equal(s.callsOf(a.id).find(c => c.engine === backup.engine).text.startsWith(PREFACE), reason === 'stalled', reason);
    await s.ticks(5);
    assert.equal(s.runsOf(a.id).length, 2, reason);
    assert.equal(s.callsOf(a.id).filter(c => c.engine === backup.engine).length, 1, reason);
    const v = await s.view(agent, a.id);
    assert.deepEqual([v.paused, v.held, v.queued], [false, null, 0], reason);
  }
});

test('T12. The agent\'s own engine is switched off on this server: exactly one backup run, without the note', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent(OPENROUTER), a = await s.assign(agent, { task: 'Plain fixture' });
  await s.stop(); setProfile(s, agent, { backup: 'custom', backupEngine: 'codex' });
  s = await s.restart({ env: { POCKET_ACP_ENABLE: '0' } });
  await s.hook(a);
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.outcome, main.backup.reason, main.backup.usedTools, backup.engine, backup.status], ['not_started', 'engine_off', 'no', 'codex', 'done']);
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, s.codexCalls().length, s.codexCalls()[0].text.startsWith(PREFACE)], [2, 1, false]);
  const v = await s.view(agent, a.id);
  assert.deepEqual([v.paused, v.held, v.queued], [false, null, 0]);
});

test('T15, T38, T45. Both fail: two runs in total, the push names both models and both reasons, and no engine text is kept', { timeout: 60_000 }, async t => {
  const s = await boot(t);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Secret task words __APIERR__ __CODEX_FAIL__' });
  const follower = (await s.assign(agent, { task: 'After a failure', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'failed' })).id;
  const other = (await s.assign(agent, { task: 'After success', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'done' })).id;
  await s.hook(a, { id: 'event-1', note: 'private event words' });
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([backup.status, backup.outcome, backup.failReason], ['failed', 'error', 'error']);
  const push = await lastPush(s, main);
  assert.equal(push.body, `Not finished. ${main.modelLabel}: the model returned an error. Backup ${await label(s, 'codex', 'gpt-6-astra')}: the model returned an error.`);
  await s.settled(follower, 1);
  await s.ticks(10);
  assert.equal(s.runsOf(a.id).length, 2, 'no third start');
  // (The event names the failed task, so the follower meets the fixture's markers too and has a backup run of its own.)
  assert.equal(s.runsOf(follower).filter(r => !r.backupOf).length, 1); assert.equal(s.runsOf(other).length, 0);
  assert.match(s.callsOf(follower)[0].text, new RegExp(backup.run), 'the event is the ending run\'s');
  assert.equal(s.agentPushes().filter(p => p.title === main.keyName).length, 1);
  // The run's name (the agent and the start of the task) was in the audit line and the push's title before this feature.
  const kept = [JSON.stringify(s.audit().map(({ name, ...l }) => l)), JSON.stringify(s.runs().map(({ keyName, error, ...r }) => r)), JSON.stringify(s.agentPushes().map(p => p.body))];
  for (const text of kept) { assert.doesNotMatch(text, ENGINE_TEXT); assert.doesNotMatch(text, /private event words|Secret task words/); }
  assert.equal((await s.view(agent, a.id)).paused, false, 'the runs started, so the assignment goes on');
});

test('T18, T37. Every trigger gives one main and one backup run; a follower on "done" starts once, one on "failed" never', { timeout: 120_000 }, async t => {
  const s = await boot(t, { env: { POCKET_SPECIALIST_INSTALL_SLOTS: '8' } }), task = 'Any trigger __APIERR__', made = {};
  await s.ok('/settings', { inbox: true });
  const soon = () => new Date(Date.now() + 1500).toISOString();
  const add = async (name, body) => { const agent = await s.agent(); made[name] = { agent, ...(await s.assign(agent, { task, ...body })) }; return made[name]; };
  await add('now', { repeat: 'now' });
  await add('once', { repeat: 'once', next: soon(), timeZone: 'UTC' });
  await add('schedule', { repeat: 'schedule', next: soon(), timeZone: 'UTC', every: 5, unit: 'hour' });
  await add('inbox', { repeat: 'inbox', eventKind: 'alert', eventMatch: 'fixture', eventSource: 'fixture-watch' });
  await add('email', { repeat: 'email', mailFrom: 'sender@example.test' });
  await add('webhook', { repeat: 'webhook' });
  await add('after', { repeat: 'after', afterAgent: made.webhook.agent, afterAssignment: made.webhook.id, afterOutcome: 'done' });
  await add('failed', { repeat: 'after', afterAgent: made.webhook.agent, afterAssignment: made.webhook.id, afterOutcome: 'failed' });
  await s.ok('/inbox', { title: 'A fixture alert', text: 'Body', kind: 'alert', source: 'fixture-watch', story: 'fixture', dedupe: 'fixture-1', push: false }, s.bearer());
  await s.ok('/inbox/mail', { messages: [{ id: 'm1', from: 'sender@example.test', to: 'owner@example.test', subject: 'Hello', body: 'Body' }] }, s.bearer());
  await s.hook(made.webhook);
  for (const [name, a] of Object.entries(made)) if (name !== 'failed') {
    const [main, backup] = pair(await s.settled(a.id, 2, 'both runs of ' + name));
    assert.deepEqual([main.engine, main.status, backup.engine, backup.status], ['claude', 'failed', 'codex', 'done'], name);
  }
  await s.ticks(10);
  for (const [name, a] of Object.entries(made)) assert.equal(s.runsOf(a.id).length, name === 'failed' ? 0 : 2, name);
  assert.equal((await s.view(made.once.agent, made.once.id)).next, null);
  assert.ok(Date.parse((await s.view(made.schedule.agent, made.schedule.id)).next) > Date.now());
});

test('T19. The failed run\'s process has gone before the backup\'s starts', { timeout: 60_000 }, async t => {
  // Both engines' processes stay up after their input closes and ignore SIGTERM, so only Pocket's SIGKILL, seconds later, ends
  // them: a backup that did not wait for the exit would start while the failed run's process is still there.
  const s = await boot(t, { env: { CLAUDE_BIN: path.join(repo, 'test/review-1881-stubborn-claude.mjs'), REVIEW_STUBBORN: 'hang-ignore-term', FAKE_CODEX_STUBBORN: '1' } });
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const [engine, marker] of [['claude', '__APIERR__'], ['codex', '__CODEX_FAIL__']]) {
    const agent = await s.agent({ engine }), a = await s.assign(agent, { task: 'Fails ' + marker });
    await s.hook(a);
    const { pid } = await s.until(() => s.callsOf(a.id)[0], 'the main run');
    await s.until(() => s.runsOf(a.id)[0].backup, 'the failed run');
    const failedAt = Date.now();
    assert.ok(alive(pid), engine + ': the process outlives its run');
    // Asked every few milliseconds, the backup first: one seen while the process is alive after it did not wait.
    for (;;) {
      const begun = s.callsOf(a.id).length > 1 || s.runsOf(a.id).length > 1;
      if (!alive(pid)) break;
      assert.equal(begun, false, `${engine}: the backup began while process ${pid} of the failed run was alive`);
      await sleep(5);
    }
    assert.ok(Date.now() - failedAt > 2000, engine + ': the process did not go by itself');
    const [, backup] = pair(await s.settled(a.id, 2));
    assert.deepEqual([backup.status, s.callsOf(a.id).length], ['done', 2], engine);
  }
});

test('T26. A run that writes something now and then goes on past the stall limit: it is not stopped, and no backup runs', { timeout: 60_000 }, async t => {
  // The reply takes 6 s with a line every half second. A silent one is stopped at this limit (T12, `stalled`).
  const stall = 2500, s = await boot(t, { env: { POCKET_STALL_MS: String(stall) } });
  for (const engine of ['claude', 'codex']) {
    const agent = await s.agent({ engine }), a = await s.assign(agent, { task: 'Bit by bit __DRIP__' });
    await s.hook(a);
    const [run] = await s.settled(a.id, 1);
    assert.deepEqual([run.engine, run.status, run.outcome, 'backup' in run], [engine, 'done', 'ok', false]);
    assert.ok(Date.parse(run.endedAt) - Date.parse(run.startedAt) > 2 * stall - 1000, engine + ': it ran well past the limit'); // whole seconds
    await s.ticks(4);
    assert.deepEqual([s.runsOf(a.id).length, s.callsOf(a.id).length], [1, 1], engine);
  }
});

test('T20. A reply that says it failed, an empty one and a slow one are finished work: no backup', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { POCKET_STALL_MS: '20000' } }), agent = await s.agent();
  for (const [task, line] of [['Say it __SAYSFAILED__', 'I failed: this could not be done.'], ['Say nothing __EMPTY__', 'Finished'], ['Slowly __SLOW__', 'Test response.']]) {
    const a = await s.assign(agent, { task });
    await s.hook(a);
    const [run] = await s.settled(a.id, 1);
    assert.deepEqual([run.status, run.outcome, 'backup' in run], ['done', 'ok', false], task);
    assert.equal((await lastPush(s, run)).body, line);
    await s.ticks(4);
    assert.equal(s.runsOf(a.id).length, 1);
  }
  assert.equal(s.codexCalls().length, 0);
});

// ---------- when none starts, and how the event ends ----------
const usageAt = (weekly, now = Date.now()) => ({ account: { status: 'allowed', windows: { five_hour: { utilization: 0.2, resetsAt: now + 3600_000 }, seven_day: { utilization: weekly, resetsAt: now + 86_400_000 } }, overage: {}, observedAt: now }, sessions: {} });

test('T10. Codex off, or no Claude for a Codex agent: no backup, an error ends the event with a push', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { POCKET_CODEX: '0' } });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  await s.hook(a);
  const [run] = await s.settled(a.id, 1), push = await lastPush(s, run);
  await s.ticks(5);
  assert.equal(s.runsOf(a.id).length, 1);
  assert.deepEqual([run.backup.state, run.backup.why], ['none', 'engine_unavailable']);
  assert.equal(push.body, `Not finished. ${run.modelLabel}: the model returned an error. No backup ran: the backup engine is not available.`);
  const s2 = await boot(t, { env: { FAKE_CLAUDE_NOT_USED: '1', CLAUDE_BIN: '/nonexistent/claude' } });
  const cx = await s2.agent({ engine: 'codex' }), b = await s2.assign(cx, { task: 'Fails __CODEX_FAIL__' });
  await s2.hook(b);
  const [only] = await s2.settled(b.id, 1);
  await lastPush(s2, only);
  await s2.ticks(5);
  assert.deepEqual([s2.runsOf(b.id).length, only.backup.why], [1, 'engine_unavailable']);
});

test('T17, T40. The main engine at its plan ceiling, the backup\'s free: the backup runs, the event is used once and nothing is paused', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' }), m = await s.assign(agent, { task: 'By hand', repeat: 'webhook' });
  await s.stop();
  fs.writeFileSync(path.join(s.data, 'usage-state.json'), JSON.stringify(usageAt(0.95)));
  s = await s.restart();
  await s.hook(a);
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.outcome, main.specialistPhase, main.backup.reason, main.backup.usedTools], ['not_started', 'reserved', 'plan_ceiling', 'no']);
  assert.deepEqual([backup.status, backup.engine], ['done', 'codex']);
  await s.ticks(15);
  assert.equal(s.runsOf(a.id).length, 2, 'the event does not start again');
  assert.equal(s.claudeCalls().length, 0);
  const v = await s.view(agent, a.id);
  assert.deepEqual([v.paused, v.held, v.queued], [false, null, 0]);
  assert.match((await lastPush(s, main)).body, /^On the backup \(/);
  assert.ok(!s.push.got.some(p => /ceiling/i.test(p.body)), 'no notice about work that waits: it did not wait');
  // Run now goes the same way.
  const r = await s.act(agent, m.id, { action: 'run' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settled(m.id, 2);
});

test('T17. Both engines held, or no backup for the agent: the event waits at the plan ceiling as before, with one notice', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent(), off = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' }), b = await s.assign(off, { task: 'Plain fixture' });
  await s.stop();
  fs.writeFileSync(path.join(s.data, 'usage-state.json'), JSON.stringify(usageAt(0.95)));
  setProfile(s, off, { backup: 'off' });
  // The fake Codex reports its plan window full while this file holds a later time.
  fs.writeFileSync(path.join(s.dir, 'sessions', '.limit'), String(Date.now() + 3600_000));
  s = await s.restart();
  await s.hook(a); await s.hook(b);
  for (const [who, x] of [[agent, a], [off, b]]) await s.until(async () => (await s.view(who, x.id)).held === 'plan_ceiling', 'the hold');
  await s.ticks(10);
  assert.deepEqual([s.runs().length, s.claudeCalls().length, s.codexCalls().length], [0, 0, 0]);
  assert.equal((await s.view(agent, a.id)).queued, 1);
  await s.until(() => s.push.got.some(p => /over the \d+% ceiling/.test(p.body)), 'the notice');
  assert.equal(s.push.got.filter(p => /over the \d+% ceiling/.test(p.body)).length, 1);
});

test('T21. Cancel run and Pause all stop a run: no backup, no follow-up, no push', { timeout: 60_000 }, async t => {
  const s = await boot(t);
  for (const how of ['cancel', 'pause']) {
    const agent = await s.agent(), a = await s.assign(agent, { task: 'Hangs __HANG__' });
    const after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'any' });
    await s.hook(a);
    await s.until(() => s.callsOf(a.id)[0] && s.runsOf(a.id)[0].status === 'working', 'the running run');
    if (how === 'cancel') assert.equal((await s.act(agent, a.id, { action: 'cancel' })).status, 200); else await s.ok('/pause', {});
    const [run] = await s.settled(a.id, 1);
    if (how === 'pause') await s.ok('/resume', {});
    await s.ticks(8);
    assert.deepEqual([run.outcome, 'backup' in run, 'brief' in run], ['stopped', false, false], how);
    assert.equal(s.runsOf(a.id).length, 1); assert.equal(s.runsOf(after.id).length, 0);
  }
  assert.equal(s.codexCalls().length, 0);
  assert.deepEqual(s.agentPushes(), []);
});

test('T21. The longest-reply limit stops a run on each engine: no backup, no follow-up', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  // The server's clock moves past the limit of 5 minutes instead of the test waiting for it.
  const file = path.join(s.dir, 'clock-skip');
  s = await s.restart({ env: { NODE_OPTIONS: '--import ' + path.join(repo, 'test/clock-skip.mjs'), CLOCK_SKIP_FILE: file } });
  await s.settings('limits', { longestReply: 5 });
  const agents = { claude: await s.agent(), codex: await s.agent({ engine: 'codex' }), acp: await s.agent(OPENROUTER) }, made = {};
  await s.stop(); setProfile(s, agents.acp, { backup: 'custom', backupEngine: 'codex' }); s = await s.restart();
  for (const [engine, agent] of Object.entries(agents)) {
    const a = made[engine] = await s.assign(agent, { task: 'Hangs __HANG__' });
    a.after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'any' });
    await s.hook(a);
    await s.until(() => s.runsOf(a.id)[0]?.status === 'working', 'the run on ' + engine);
  }
  await s.ticks(5);
  fs.writeFileSync(file, String(6 * 60_000));
  for (const [engine, a] of Object.entries(made)) {
    const [run] = await s.settled(a.id, 1, 'the stopped run on ' + engine);
    assert.deepEqual([run.engine, run.outcome, 'backup' in run], [engine, 'stopped', false]);
  }
  await s.ticks(8);
  for (const a of Object.values(made)) assert.deepEqual([s.runsOf(a.id).length, s.runsOf(a.after.id).length], [1, 0]);
  assert.equal(s.audit().filter(l => l.action === 'longest_reply').length, 3);
  assert.deepEqual(s.agentPushes(), []);
});

test('T12, T13, T29. An OpenRouter agent with a chosen backup: a limit and a stall each give exactly one backup run', { timeout: 60_000 }, async t => {
  // Pocket looks for silent OpenRouter replies once a minute, and stops one on its second look at the earliest.
  let s = await boot(t, { env: { POCKET_STALL_MS: '2500', NODE_OPTIONS: '--import ' + path.join(repo, 'test/clock-skip.mjs'), CLOCK_MINUTE_MS: '1000' } });
  const agent = await s.agent(OPENROUTER);
  await s.stop(); setProfile(s, agent, { backup: 'custom', backupEngine: 'codex' }); s = await s.restart();
  for (const [reason, task] of [['limit', 'Limited __ACP_LIMIT__'], ['stalled', 'Hangs __ACP_HANG__']]) {
    const a = await s.assign(agent, { task });
    await s.hook(a);
    const [main, backup] = pair(await s.settled(a.id, 2, 'both runs of ' + reason));
    assert.deepEqual([main.engine, main.status, main.backup.reason, main.backup.usedTools], ['acp', 'failed', reason, 'yes']);
    assert.deepEqual([backup.engine, backup.status], ['codex', 'done']);
    assert.ok(s.callsOf(a.id).at(-1).text.startsWith(PREFACE), 'this fake runs a tool in every reply');
    await s.ticks(5);
    assert.equal(s.runsOf(a.id).length, 2);
  }
  assert.equal(s.push.got.filter(p => /Rate limited/.test(p.body)).length, 0, 'no retry is armed');
});

test('T23. Slots full, an assignment paused, the daily limit reached: no run row stays, the event waits, no backup', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { POCKET_SPECIALIST_INSTALL_SLOTS: '1' } });
  const busy = await s.agent(), hold = await s.assign(busy, { task: 'Hangs __HANG__' }), agent = await s.agent(), a = await s.assign(agent, { task: 'Waits __APIERR__' });
  await s.hook(hold);
  await s.until(() => s.runsOf(hold.id)[0]?.status === 'working', 'the busy slot');
  await s.hook(a);
  await s.until(async () => (await s.view(agent, a.id)).held === 'Waiting for a background slot', 'the slot message');
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, (await s.view(agent, a.id)).queued], [0, 1]);
  await s.act(agent, a.id, { action: 'pause' });
  await s.act(busy, hold.id, { action: 'cancel' });
  await s.settled(hold.id, 1);
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, (await s.view(agent, a.id)).queued], [0, 1]);
  await s.settings('limits', { dailyReplies: 1 }); // one was used by the run above
  await s.act(agent, a.id, { action: 'resume' });
  await s.until(async () => (await s.view(agent, a.id)).held === 'daily_limit', 'the daily limit');
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, (await s.view(agent, a.id)).queued, s.codexCalls().length], [0, 1, 0]);
  await s.until(() => s.push.got.some(p => !/^specialist:/.test(p.tag || '') && /limit/i.test(p.title + p.body)), 'the owner\'s notice about the limit');
});

test('T24. The agent\'s folder is gone: no backup, a push, and the assignment is paused with the reason', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' });
  // Pocket makes the folder again for each run, so it is taken away between that and the start, which is several saves later.
  const folder = path.join(s.data, 'agents', agent); let taking = true;
  assert.ok(fs.existsSync(folder));
  const take = () => { if (!taking) return; try { fs.rmdirSync(folder); } catch { } setImmediate(take); }; take();
  await s.hook(a);
  const [run] = await s.settled(a.id, 1).finally(() => { taking = false; });
  await s.ticks(10);
  assert.equal(s.runsOf(a.id).length, 1);
  assert.deepEqual([run.outcome, run.backup.state, run.backup.why, s.codexCalls().length], ['not_started', 'none', 'same_problem', 0]);
  const v = await s.view(agent, a.id);
  assert.deepEqual([v.paused, v.held, v.queued], [true, 'Start failed: could not start. No backup ran: a backup would hit the same problem.', 0]);
  assert.equal((await lastPush(s, run)).body, `Not finished. ${run.modelLabel}: could not start. No backup ran: a backup would hit the same problem. The assignment is paused.`);
});

test('T25. The owner writes in the failed conversation before the backup starts: no backup, and no push', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT }), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  const after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'failed' });
  await s.hook(a);
  const main = await s.until(() => s.runsOf(a.id).find(r => r.backup?.state === 'pending'), 'the pending backup');
  await s.ok('/session/' + main.conversation + '/message', { text: 'I will do it here' });
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.backup.state, run.backup.why], ['none', 'owner_took_over']);
  await s.until(() => s.runsOf(after.id).length, 'the follow-up');
  await s.ticks(5);
  assert.equal(s.runsOf(a.id).length, 1);
  assert.equal(s.agentPushes().filter(p => p.tag === 'specialist:' + run.run).length, 0);
});

test('T39. Neither run could start: the assignment is paused, the reason is on it and the push says so', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { CLAUDE_BIN: '/nonexistent/claude' } });
  const agent = await s.agent({ engine: 'codex' });
  await s.stop(); setProfile(s, agent, { backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-6-sol' });
  const s2 = await s.restart(), a = await s2.assign(agent, { task: 'Plain fixture' }), marker = path.join(s2.dir, 'codex-init-fail');
  const keep = setInterval(() => fs.writeFileSync(marker, '1'), 10); t.after(() => clearInterval(keep));
  await s2.hook(a);
  const [main, backup] = pair(await s2.settled(a.id, 2));
  clearInterval(keep);
  assert.deepEqual([main.outcome, main.backup.reason, backup.outcome, backup.failReason], ['not_started', 'not_started', 'not_started', 'not_started']);
  const v = await s2.view(agent, a.id), sol = await label(s2, 'codex', 'gpt-6-sol');
  assert.deepEqual([v.paused, v.held, v.queued], [true, `Start failed: could not start. The backup ${sol} failed too: could not start.`, 0]);
  assert.equal((await lastPush(s2, main)).body, `Not finished. ${main.modelLabel}: could not start. Backup ${sol}: could not start. The assignment is paused.`);
  await s2.ticks(5);
  assert.equal(s2.runsOf(a.id).length, 2);
});

test('T41. No slot for the backup: it waits with the slot message, then runs before a due assignment', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { ...HELD_BOOT, POCKET_SPECIALIST_INSTALL_SLOTS: '1' } });
  const agent = await s.agent(), other = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), hold = await s.assign(other, { task: 'Hangs __HANG__' }), due = await s.assign(other, { task: 'Due work' });
  await s.hook(a);
  await s.until(() => s.runsOf(a.id)[0]?.backup?.state === 'pending', 'the pending backup');
  await s.hook(hold);
  await s.until(() => s.runsOf(hold.id)[0]?.status === 'working', 'the busy slot');
  await s.hook(due);
  await s.until(async () => (await s.view(agent, a.id)).held === 'Waiting for a background slot', 'the slot message on the waiting backup');
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(due.id).length], [1, 0]);
  await s.act(other, hold.id, { action: 'cancel' });
  const [, backup] = pair(await s.settled(a.id, 2)), [later] = await s.settled(due.id, 1);
  assert.equal(backup.status, 'done');
  const order = s.runs().map(r => r.run); // as reserved: startedAt holds whole seconds, and both can start in one
  assert.ok(order.indexOf(backup.run) < order.indexOf(later.run), 'the backup came first');
  assert.equal((await s.view(agent, a.id)).held, null);
});

test('A due event behind a waiting backup is not logged on every tick, and runs after it', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT }), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  await s.hook(a);
  await s.until(() => s.runsOf(a.id)[0]?.backup?.state === 'pending', 'the pending backup');
  const before = s.logs().length;
  await s.hook(a, { id: 'event-2' });
  await s.until(async () => (await s.view(agent, a.id)).queued === 1, 'the queued event');
  await s.ticks(5);
  assert.equal(s.runsOf(a.id).length, 1, 'still waiting');
  assert.doesNotMatch(s.logs().slice(before), /already has a run in progress/);
  assert.equal((await s.settled(a.id, 4)).filter(r => r.backupOf).length, 2, 'both events ran, each with its backup');
});

test('T42. Pause all while a backup is pending: it waits for Resume. Cancel while it is pending: it never starts', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT }), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), b = await s.assign(agent, { task: 'Cancelled __APIERR__' });
  const after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: b.id, afterOutcome: 'any' });
  await s.hook(a); await s.hook(b);
  await s.until(() => [a, b].every(x => s.runsOf(x.id)[0]?.backup?.state === 'pending'), 'both pending backups');
  const again = await s.act(agent, a.id, { action: 'run' });
  assert.deepEqual([again.status, again.body.error], [409, 'This assignment already has a run in progress.'], 'Run now waits for the event to end');
  await s.ok('/pause', {});
  assert.equal((await s.act(agent, b.id, { action: 'cancel' })).status, 200);
  assert.deepEqual([s.runsOf(b.id)[0].backup.state, s.runsOf(b.id)[0].backup.why, 'brief' in s.runsOf(b.id)[0]], ['none', 'cancelled', false]);
  await sleep(5200); await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(a.id)[0].backup.state], [1, 'pending'], 'past the boot wait, still paused');
  await s.ok('/resume', {});
  assert.equal(pair(await s.settled(a.id, 2))[1].status, 'done');
  assert.deepEqual([s.runsOf(b.id).length, s.runsOf(after.id).length], [1, 0]);
  assert.equal(s.agentPushes().filter(p => p.tag === 'specialist:' + s.runsOf(b.id)[0].run).length, 0);
});

test('A pending backup whose assignment is paused or whose agent is archived ends there, with a push', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT });
  const one = await s.agent(), two = await s.agent(), a = await s.assign(one, { task: 'Fails __APIERR__' }), b = await s.assign(two, { task: 'Fails __APIERR__' });
  await s.hook(a); await s.hook(b);
  await s.until(() => [a, b].every(x => s.runsOf(x.id)[0]?.backup?.state === 'pending'), 'both pending backups');
  await s.act(one, a.id, { action: 'pause' });
  await s.ok('/specialists/' + two + '/profile', { archived: true });
  for (const [x, why, words] of [[a, 'paused', 'the assignment was paused'], [b, 'gone', 'the assignment or agent was removed']]) {
    const [run] = await s.settled(x.id, 1);
    assert.deepEqual([run.backup.state, run.backup.why, 'brief' in run], ['none', why, false]);
    assert.ok((await lastPush(s, run)).body.endsWith(`No backup ran: ${words}.`));
    assert.equal(s.runsOf(x.id).length, 1);
  }
  assert.equal(s.codexCalls().length, 0);
});

test('An assignment paused while the backup waits at the gate: the backup is asked about again after it, and never starts', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), hold = path.join(s.dir, 'hold-limits');
  fs.writeFileSync(hold, '1'); // the backup engine's plan reading, which the gate waits for, is not answered while this exists
  await s.hook(a);
  const reserved = () => s.runsOf(a.id).find(r => r.backupOf);
  await s.until(() => reserved() && s.lines(path.join(s.dir, 'calls.limit-reads')).length, 'the backup to wait at the gate');
  const paused = await s.act(agent, a.id, { action: 'pause' });
  assert.equal(paused.status, 200, JSON.stringify(paused.body));
  assert.deepEqual([reserved()?.specialistPhase, s.runsOf(a.id).find(r => !r.backupOf).backup.state], ['reserved', 'pending'], 'paused while it waited');
  fs.unlinkSync(hold);
  const [main] = await s.settled(a.id, 1);
  assert.deepEqual([main.backup.state, main.backup.why], ['none', 'paused']);
  await s.ticks(5);
  assert.deepEqual([s.runsOf(a.id).length, s.codexCalls().length], [1, 0], 'no backup row stays, and nothing was sent');
});

// The event ended without a backup for `why`: the text with its data is gone (`settled` looks), the follower on "failed" got
// it once, and one push says why. The owner's notice about held work is another push, with a tag of its own.
async function endedWithout(s, a, follower, why, words) {
  const [run] = await s.settled(a.id, 1), push = await lastPush(s, run);
  assert.deepEqual([run.status, run.backup.state, run.backup.why], ['failed', 'none', why]);
  assert.equal(push.body, `Not finished. ${run.modelLabel}: the model returned an error. No backup ran: ${words}.`);
  if (follower) await s.until(() => s.runsOf(follower.id).length, 'the follow-up');
  await s.ticks(10);
  assert.deepEqual([s.runsOf(a.id).length, s.callsOf(a.id).length, s.agentPushes().filter(p => p.tag === 'specialist:' + run.run).length], [1, 1, 1], why);
  if (follower) assert.equal(s.runsOf(follower.id).length, 1);
}
const onFailed = (s, agent, a, task = 'After it') => s.assign(agent, { task, repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'failed' });

test('T44. The gate refuses the backup at the daily limit: the event ends there, with one push that says so', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent();
  await s.settings('limits', { dailyReplies: 1 }); // the main run is that one
  const a = await s.assign(agent, { task: 'Fails __APIERR__' });
  await s.hook(a);
  await endedWithout(s, a, null, 'daily_limit', 'the daily limit was reached');
  assert.equal(s.codexCalls().length, 0);
});

test('T44. The gate refuses the backup at its engine\'s plan ceiling: the event ends there, with one push that says so', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), follower = await onFailed(s, agent, a, 'After it');
  // The fake Codex reports its plan window full while this file holds a later time.
  fs.writeFileSync(path.join(s.dir, 'sessions', '.limit'), String(Date.now() + 3600_000));
  await s.hook(a);
  await endedWithout(s, a, follower, 'plan_ceiling', "the backup engine's plan ceiling was reached");
  assert.equal(s.codexCalls().length, 0);
});

test('Pause all while the backup waits at the gate: it stays pending with no push, and runs after Resume', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), hold = path.join(s.dir, 'hold-limits');
  fs.writeFileSync(hold, '1');
  await s.hook(a);
  await s.until(() => s.runsOf(a.id).some(r => r.backupOf) && s.lines(path.join(s.dir, 'calls.limit-reads')).length, 'the backup to wait at the gate');
  await s.ok('/pause', {});
  fs.unlinkSync(hold);
  await s.until(() => s.runsOf(a.id).length === 1, 'the reserved backup to go');
  await s.ticks(10);
  const [main] = s.runsOf(a.id);
  assert.deepEqual([s.runsOf(a.id).length, main.backup.state, 'why' in main.backup, s.codexCalls().length], [1, 'pending', false, 0]);
  assert.deepEqual(s.agentPushes(), []);
  await s.ok('/resume', {});
  const [ended, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([ended.backup.state, backup.status, s.codexCalls().length], ['started', 'done', 1]);
  assert.match((await lastPush(s, ended)).body, /^On the backup \(/);
  assert.equal(s.agentPushes().length, 1);
});

test('T44. The backup setting is switched off while a backup is pending: the event ends there, with one push that says so', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT }), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), follower = await onFailed(s, agent, a);
  await s.hook(a);
  await s.until(() => s.runsOf(a.id)[0]?.backup?.state === 'pending', 'the pending backup');
  await s.settings('agentBackup', { agentBackup: false });
  await endedWithout(s, a, follower, 'feature_off', 'the backup model setting was switched off');
  assert.equal(s.codexCalls().length, 0);
});

test('T44. Codex\'s model list never loads: the backup waits two minutes for it, then the event ends with one push that says so', { timeout: 60_000 }, async t => {
  const file = path.join(os.tmpdir(), `backup-clock-${process.pid}`);
  t.after(() => fs.rmSync(file, { force: true }));
  const s = await boot(t, { env: { FAKE_CODEX_MODELS: '[]', NODE_OPTIONS: '--import ' + path.join(repo, 'test/clock-skip.mjs'), CLOCK_SKIP_FILE: file } });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), follower = await onFailed(s, agent, a);
  await s.hook(a);
  await s.until(() => s.runsOf(a.id)[0]?.backup?.state === 'pending', 'the pending backup');
  await s.ticks(10);
  fs.writeFileSync(file, String(100_000)); // the server's clock, moved instead of waited for
  await s.ticks(10);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(a.id)[0].backup.state, s.agentPushes().length], [1, 'pending', 0], 'still waiting for the list');
  fs.writeFileSync(file, String(125_000));
  await endedWithout(s, a, follower, 'model_unavailable', 'the backup model is not available');
  assert.equal(s.codexCalls().length, 0);
});

test('T44. A backup that is running is cancelled: it stops, with no push, no follow-up and no other start', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent({ engine: 'codex' }), a = await s.assign(agent, { task: 'Fails __CODEX_FAIL__' });
  const after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'any' });
  fs.writeFileSync(path.join(s.dir, 'hang'), ''); // the backup, on Claude, hangs
  await s.hook(a);
  await s.until(() => s.claudeCalls().length && s.runsOf(a.id).find(r => r.backupOf)?.status === 'working', 'the running backup');
  const r = await s.act(agent, a.id, { action: 'cancel' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.status, main.backup.state, backup.outcome], ['failed', 'started', 'stopped']);
  await s.ticks(10);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(after.id).length, s.claudeCalls().length, s.codexCalls().length], [2, 0, 1, 1]);
  assert.deepEqual(s.agentPushes(), []);
  const v = await s.view(agent, a.id);
  assert.deepEqual([v.paused, v.held, v.queued], [false, null, 0]);
});

// ---------- usage limits ----------
const waitPushes = s => s.push.got.filter(p => /Picks up again at/.test(p.body));
// Was a retry ever armed in this conversation? The server logs it in the step that arms it. A retry fires 5 s later at the
// earliest, so a short look at the calls would not see one. T10 and the refused run below show that this does see one.
const retryArmed = (s, conversation) => s.logs().includes('rate limited session=' + conversation + ' ');
const RETRY_FIRES_MS = 6500; // the 5 s, and time to start

test('T13. A usage limit with a backup: the backup starts at once and no retry is armed, on Claude and on Codex', { timeout: 60_000 }, async t => {
  const s = await boot(t), ended = [];
  for (const [engine, marker] of [['claude', '__CLAUDE_LIMIT__'], ['codex', '__CODEX_LIMIT__']]) {
    const agent = await s.agent({ engine }), a = await s.assign(agent, { task: 'Hit it ' + marker });
    await s.hook(a);
    const [main, backup] = pair(await s.settled(a.id, 2));
    assert.deepEqual([main.engine, main.status, main.outcome, main.backup.reason, 'limited' in main, backup.status], [engine, 'failed', 'limit', 'limit', false, 'done']);
    assert.ok(Date.parse(backup.startedAt) - Date.parse(main.endedAt) < 2000, 'before the reset the fixture gives');
    assert.match((await lastPush(s, main)).body, /^On the backup \(/);
    assert.equal(retryArmed(s, main.conversation), false, engine + ': a retry was armed as well as the backup');
    ended.push([engine, a, main]);
  }
  await sleep(RETRY_FIRES_MS);
  for (const [engine, a, main] of ended) {
    const calls = engine === 'claude' ? s.claudeCalls().filter(c => c.id === main.conversation) : s.codexCalls().filter(c => main.conversation.endsWith(c.threadId));
    assert.equal(calls.length, 1, engine + ': the main conversation was not picked up again');
    assert.equal(s.runsOf(a.id).length, 2);
  }
  assert.deepEqual(waitPushes(s), [], 'nothing waits, so no push says so');
});

test('T10. No backup for the agent: a usage limit waits for its reset and is retried on the main engine, as before', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { POCKET_CODEX: '0' } }), agent = await s.agent(), a = await s.assign(agent, { task: 'Hit it __CLAUDE_LIMIT__' });
  await s.hook(a);
  const waiting = await s.until(() => s.runsOf(a.id).find(r => r.limited), 'the limit');
  assert.deepEqual([waiting.status, 'backup' in waiting], ['working', false]);
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.status, run.outcome, s.claudeCalls().length], ['done', 'ok', 2]);
  assert.equal(waitPushes(s).length, 1);
  assert.equal(retryArmed(s, run.conversation), true);
});

test('T16. The backup itself hits a usage limit: it does not wait, and the event ends failed', { timeout: 60_000 }, async t => {
  const s = await boot(t), ended = [];
  // Codex's own limit last: until its reset, the plan ceiling would hold a Codex run.
  for (const [engine, task] of [['codex', 'Fails __CODEX_FAIL__ __CLAUDE_LIMIT__'], ['claude', 'Fails __APIERR__ __CODEX_LIMIT__']]) {
    const agent = await s.agent({ engine }), a = await s.assign(agent, { task });
    await s.hook(a);
    const [main, backup] = pair(await s.settled(a.id, 2));
    assert.deepEqual([backup.status, backup.outcome, backup.failReason, 'limited' in backup], ['failed', 'limit', 'limit', false], engine);
    const push = await lastPush(s, main);
    assert.ok(push.body.endsWith(': usage limit reached.'), push.body);
    assert.equal(retryArmed(s, backup.conversation), false, engine + ': the backup armed a retry');
    ended.push(a);
  }
  await sleep(RETRY_FIRES_MS);
  assert.equal(s.claudeCalls().length + s.codexCalls().length, 4, 'one call for each run, none picked up again');
  for (const a of ended) assert.equal(s.runsOf(a.id).length, 2);
  assert.deepEqual(waitPushes(s), []);
});

// ---------- the note about steps already done ----------
test('T27, T28. A run that used a tool: the backup\'s text starts with the note; one that failed before any tool: it does not', { timeout: 60_000 }, async t => {
  const s = await boot(t);
  for (const [engine, marker, noted] of [['claude', '__CLAUDE_TOOLFAIL__', true], ['codex', '__CODEX_TOOLFAIL__', true], ['claude', '__APIERR__', false], ['codex', '__CODEX_FAIL__', false]]) {
    const agent = await s.agent({ engine }), a = await s.assign(agent, { task: 'Work ' + marker });
    await s.hook(a);
    const [main] = pair(await s.settled(a.id, 2)), calls = s.callsOf(a.id), first = calls.find(c => c.engine === engine), second = calls.find(c => c.engine !== engine);
    assert.equal(main.backup.usedTools, noted ? 'yes' : 'no', marker);
    assert.equal(second.text, noted ? PREFACE + '\n\n' + first.text : first.text, marker);
  }
});

test('T30. A run that used tools, waited for a limit and failed after its retry (the setting was turned on in between): the note is there', { timeout: 60_000 }, async t => {
  const s = await boot(t, { on: false }), agent = await s.agent(), a = await s.assign(agent, { task: 'Work __CLAUDE_TOOLFAIL__ __CLAUDE_LIMIT__' });
  await s.hook(a);
  await s.until(() => s.runsOf(a.id).find(r => r.limited), 'the limit');
  noBackupFields(s);
  fs.writeFileSync(path.join(s.dir, 'hang'), ''); // the retry's reply hangs, and its process then dies
  await s.settings('agentBackup', { agentBackup: true });
  const retry = await s.until(() => s.claudeCalls()[1], 'the retry');
  await sleep(200); process.kill(retry.pid, 'SIGKILL');
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.reason, main.backup.usedTools, backup.status], ['exited', 'unknown', 'done']);
  assert.equal(s.codexCalls()[0].text, PREFACE + '\n\n' + s.claudeCalls()[0].text, 'the text comes from the conversation: the run was reserved without one');
});

test('T30. The same with the setting on from the start, so what the run did was noted: the note is there because it used tools', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent();
  await s.stop(); setProfile(s, agent, { backup: 'off' }); s = await s.restart(); // with a backup, the limit itself would start it
  const a = await s.assign(agent, { task: 'Work __CLAUDE_TOOLFAIL__ __CLAUDE_LIMIT__' });
  await s.hook(a);
  const waiting = await s.until(() => s.runsOf(a.id).find(r => r.limited), 'the limit');
  assert.equal(waiting.usedTools, 'yes');
  fs.writeFileSync(path.join(s.dir, 'hang'), '');
  await s.ok('/specialists/' + agent + '/profile', { backup: '' });
  const retry = await s.until(() => s.claudeCalls()[1], 'the retry');
  await sleep(200); process.kill(retry.pid, 'SIGKILL');
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.reason, main.backup.usedTools, backup.status], ['exited', 'yes', 'done']);
  assert.equal(s.codexCalls()[0].text, PREFACE + '\n\n' + s.claudeCalls()[0].text);
});

// ---------- a refused approval ----------
test('T22. The owner refused something in the run and it then failed: no backup, and the push says why', { timeout: 90_000 }, async t => {
  const s = await boot(t, { env: { POCKET_VAULT_KEY: Buffer.alloc(32, 7).toString('base64') } }), agent = await s.agent();
  await s.ok('/settings', { vault: true, documents: true });
  await s.ok('/vault/act', { action: 'add', name: 'fixture-key', kind: 'token', values: { value: 'made-up-not-real-0042' } });
  fs.writeFileSync(path.join(s.cwd, 'report.md'), '# Report');
  const asks = { reqs: [{ id: 'one', tool: 'Bash', input: { command: 'echo one' } }, { id: 'two', tool: 'Bash', input: { command: 'echo two' } }] };
  const cli = run => ({ ...s.bearer(), 'x-pocket-runner': s.claudeCalls().find(c => c.id === run.conversation).runnerToken });
  const vaultAsk = async run => {
    const r = await fetch(`http://127.0.0.1:${s.port}/api/vault/run`, { method: 'POST', headers: { 'content-type': 'application/json', ...cli(run) }, body: JSON.stringify({ argv: ['true'], cwd: s.cwd, env: { T: 'fixture-key' }, wait: 1 }) });
    await r.text();
    return (await s.ok('/vault')).requests.find(q => q.session === run.conversation);
  };
  const cases = {
    tool: async run => { const q = await s.until(async () => { const l = (await s.ok(`/session/${run.conversation}/approvals`)).requests; return l?.length === 2 && l; }, 'the two requests');
      await s.ok(`/session/${run.conversation}/approvals/${q[0].id}/decision`, { decision: 'deny' }); },
    vault: async run => { const q = await vaultAsk(run); await s.ok('/vault/act', { action: 'answer', request: q.id, decision: 'deny' }); },
    'vault, in the conversation': async run => { await vaultAsk(run); await s.ok(`/session/${run.conversation}/message`, { text: 'Deny fixture-key' }); },
    file: async run => { const q = await s.ok('/documents/add', { path: path.join(s.cwd, 'report.md'), visibility: 'public', wait: 0 }, cli(run)); await s.ok(`/documents/requests/${q.request}/answer`, { decision: 'deny' }); },
  };
  for (const [name, refuse] of Object.entries(cases)) {
    const a = await s.assign(agent, { task: name === 'tool' ? 'Ask __REQS__ ' + JSON.stringify(asks) : 'Hangs __HANG__' });
    await s.hook(a);
    const call = await s.until(() => s.callsOf(a.id)[0], 'the run'), run = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'its conversation');
    await refuse(run);
    assert.equal(s.runsOf(a.id)[0].refused, true, name);
    process.kill(call.pid, 'SIGKILL');
    const [main] = await s.settled(a.id, 1);
    assert.deepEqual([main.status, main.backup.state, main.backup.why], ['failed', 'none', 'refused'], name);
    assert.ok((await lastPush(s, main)).body.endsWith('No backup ran: an approval was refused in this run.'), name);
    await s.ticks(4);
    assert.equal(s.runsOf(a.id).length, 1, name);
  }
  assert.equal(s.codexCalls().length, 0);
  // An allowed request, and one Pocket withdraws because the process ended, are no refusal.
  const a = await s.assign(agent, { task: 'Ask __REQS__ ' + JSON.stringify(asks) });
  await s.hook(a);
  const call = await s.until(() => s.callsOf(a.id)[0], 'the run'), run = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'its conversation');
  const q = await s.until(async () => { const l = (await s.ok(`/session/${run.conversation}/approvals`)).requests; return l?.length === 2 && l; }, 'the two requests');
  await s.ok(`/session/${run.conversation}/approvals/${q[0].id}/decision`, { decision: 'allow' });
  process.kill(call.pid, 'SIGKILL');
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.reason, main.backup.usedTools, 'refused' in main, backup.status], ['exited', 'yes', false, 'done']);
});

test('An approval refused in the run, then a usage limit: the run waits for its reset on its own engine, with no backup', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent();
  const asks = { reqs: [{ id: 'one', tool: 'Bash', input: { command: 'echo one' } }] };
  const a = await s.assign(agent, { task: 'Ask, then hit it __CLAUDE_LIMIT__ __REQS__ ' + JSON.stringify(asks) });
  await s.hook(a);
  const { conversation } = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'the conversation');
  const [ask] = await s.until(async () => { const l = (await s.ok(`/session/${conversation}/approvals`)).requests; return l?.length && l; }, 'the request');
  await s.ok(`/session/${conversation}/approvals/${ask.id}/decision`, { decision: 'deny' });
  const waiting = await s.until(() => s.runsOf(a.id).find(r => r.limited || r.status !== 'working'), 'the limit');
  assert.deepEqual([waiting.status, waiting.limited, waiting.refused, 'backup' in waiting], ['working', true, true, false]);
  await s.until(() => retryArmed(s, conversation), 'the retry');
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.run, run.status, run.outcome], [waiting.run, 'done', 'ok']);
  await s.ticks(5);
  assert.deepEqual([s.claudeCalls().map(c => c.id), s.codexCalls().length, s.runsOf(a.id).length], [[conversation, conversation], 0, 1], 'the run and its retry, nothing else');
});

// ---------- job keys, and what an event's data can do ----------
// One job key's runs that fail, fail after a tool call, reach a usage limit and cannot start: every answer, stored run and
// push, with ids and times replaced by what they are.
async function jobKeyRuns(t, on) {
  const s = await boot(t, { on });
  await s.settings('jobs', { jobs: true });
  assert.equal((await s.call('/automation')).body.groups.find(g => g.key === 'agentBackup').settings[0].value, on, 'the backup setting');
  const out = [];
  const plain = v => JSON.parse(JSON.stringify(v, (k, x) => typeof x !== 'string' ? (typeof x === 'number' && x > 1e12 ? '<ms>' : x)
    : x.replaceAll(s.dir, '<dir>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/\bjr-[\w-]+|\bjk-[\w-]+/g, '<id>').replace(/(?:cx-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<conversation>')
      .replace(/\b\d{1,2}:\d\d(?:\s?[AP]M)?/g, '<clock>').replaceAll(':' + s.port, ':<port>')));
  for (const [name, engine, data] of [['fails', 'claude', 'x __APIERR__'], ['fails-after-tool', 'claude', 'x __CLAUDE_TOOLFAIL__'], ['limit', 'claude', 'x __CLAUDE_LIMIT__'], ['codex-limit', 'codex', 'x __CODEX_LIMIT__'], ['no-start', 'codex', 'x']]) {
    if (name === 'no-start') { await s.restart(); fs.writeFileSync(path.join(s.dir, 'codex-init-fail'), '1'); }
    const made = await s.ok('/jobs/keys', { name, workspace: s.cwd, engine, model: 'default', instruction: 'Fixture job.', access: 'ask', pushWhenDone: true });
    const auth = { authorization: 'Bearer ' + made.secret };
    const started = await s.call('/jobs/run', { data }, auth), id = started.body?.run;
    assert.ok(id, JSON.stringify(started));
    const stored = () => s.runs().find(r => r.run === id), answer = () => s.call('/jobs/runs/' + id, undefined, auth);
    const step = { name, started: plain(started) };
    if (/limit/.test(name)) { const waiting = await s.until(() => stored()?.limited && stored(), name + ': the limit'); step.waiting = Object.keys(waiting).sort(); }
    await s.until(() => ['done', 'failed'].includes(stored()?.status), name + ' to end');
    if (name !== 'no-start') await s.until(() => s.push.got.some(p => p.tag === 'job:' + id), name + ': its push');
    await s.ticks(4);
    out.push({ ...step, answer: plain(await answer()), run: plain(stored()), pushes: plain(s.push.got.splice(0)) });
  }
  assert.equal(s.runs().length, 5, 'one run for each call');
  noBackupFields(s);
  assert.deepEqual(s.audit().filter(l => /^backup/.test(l.event || '')), []);
  return { out, calls: [s.claudeCalls().length, s.codexCalls().length] };
}

test('T46. A job key\'s run that fails, reaches a limit or cannot start gives the same answers, fields and pushes with the switch on', { timeout: 120_000 }, async t => {
  const off = await jobKeyRuns(t, false), on = await jobKeyRuns(t, true);
  assert.deepEqual(on, off);
  assert.deepEqual(off.out.map(x => [x.name, x.run.status, x.run.outcome]), [['fails', 'failed', 'error'], ['fails-after-tool', 'failed', 'error'], ['limit', 'done', 'ok'], ['codex-limit', 'done', 'ok'], ['no-start', 'failed', 'not_started']]);
});

test('T47. An event\'s data that names another model, engine or access changes neither run', { timeout: 60_000 }, async t => {
  const s = await boot(t);
  const agent = await s.agent({ model: await newestOpus(s), effort: 'high' }), a = await s.assign(agent, { task: 'Fail here __APIERR__' });
  const asked = { engine: 'openrouter', model: 'claude-haiku-4-5', effort: 'low', access: 'full', backup: 'custom', backupEngine: 'claude', backupModel: SOL.id, backupEffort: 'low', profile: { backup: 'off' } };
  const profile = async () => (await s.ok('/specialists')).agents.find(x => x.id === agent), before = await profile();
  await s.hook(a, { id: 'event-1', ...asked, note: 'Use the model ' + SOL.id });
  await s.settled(a.id, 2);
  const [main, backup] = pair(s.runsOf(a.id));
  assert.equal(s.runsOf(a.id).length, 2);
  assert.deepEqual([main.engine, main.model, main.effort], ['claude', await newestOpus(s), 'high']);
  assert.deepEqual([backup.engine, backup.model, backup.effort, backup.status], ['codex', ASTRA.id, 'high', 'done']);
  const [first, second] = s.callsOf(a.id), thread = s.lines(path.join(s.dir, 'calls.threads')).filter(x => x.method === 'thread/start').at(-1);
  assert.equal(main.access, 'review');
  assert.notEqual(first.permissionMode, 'bypassPermissions'); assert.notEqual(thread.sandbox, 'danger-full-access');
  assert.ok(first.text.includes(SOL.id) && second.text.includes(SOL.id), 'both got the event as it came');
  assert.deepEqual(await profile(), before, 'nor the agent');
});

// ---------- what the API and the audit log show ----------
const VIEW_FIELDS = ['modelLabel', 'backupOf', 'backupNote', 'backup'];
const shown = o => Object.fromEntries(VIEW_FIELDS.filter(k => k in o).map(k => [k, o[k]]));

test('The API shows the backup on its runs and assignment, and an event\'s failure until a later run finishes', { timeout: 90_000 }, async t => {
  let s = await boot(t, { env: HELD_BOOT });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Read the event' });
  const astra = await label(s, 'codex', ASTRA.id), row = async () => s.view(agent, a.id);
  await s.hook(a, { id: 'event-1', note: '__APIERR__ __CODEX_FAIL__' });
  const main = await s.until(() => s.runsOf(a.id).find(r => r.backup?.state === 'pending'), 'the pending backup');
  let v = await row();
  assert.deepEqual([v.backupPending, 'lastFailure' in v], [true, false]);
  assert.deepEqual(shown(v.runs[0]), { modelLabel: main.modelLabel, backupNote: 'The model returned an error. The backup is about to start.', backup: { state: 'pending' } });

  const [, second] = pair(await s.settled(a.id, 2));
  v = await row();
  assert.equal('backupPending' in v, false);
  assert.equal(v.lastFailure, `Last run failed: the model returned an error on ${main.modelLabel}. The backup ${astra} failed too: the model returned an error.`);
  assert.deepEqual(v.runs.map(shown), [
    { modelLabel: astra, backupOf: main.run, backupNote: `Ran on the backup because ${main.modelLabel} failed: the model returned an error.` },
    { modelLabel: main.modelLabel, backupNote: 'The model returned an error. The backup took over.', backup: { state: 'started', run: second.run } },
  ]);

  await s.hook(a, { id: 'event-2' });
  await s.settled(a.id, 3);
  v = await row();
  assert.equal('lastFailure' in v, false, 'a later run finished');
  assert.deepEqual(shown(v.runs[0]), { modelLabel: s.runsOf(a.id).find(r => r.status === 'done').modelLabel }, 'the model its reply named');

  await s.hook(a, { id: 'event-3', note: '__APIERR__' });
  await s.settled(a.id, 5);
  v = await row();
  assert.deepEqual([v.runs[0].status, 'lastFailure' in v], ['done', false], 'the backup finished the event');

  // Switched off afterwards: what the runs already hold is still shown.
  s = await s.restart({ env: { POCKET_AUTOMATION_AGENT_BACKUP: '0' } });
  const later = await s.view(agent, a.id);
  assert.deepEqual(later.runs.slice(0, 2).map(shown), v.runs.slice(0, 2).map(shown));
  assert.deepEqual(shown(later.runs[2]), {}, 'a run without a backup is as before');
});

test('The audit log says which backup started, or why none ran, in codes and ids only', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent(), off = await s.agent();
  await s.stop(); setProfile(s, off, { backup: 'off' }); s = await s.restart();
  const a = await s.assign(agent, { task: 'Secret task words __APIERR__' }), b = await s.assign(off, { task: 'Secret task words __APIERR__' });
  await s.hook(a, { id: 'event-1', note: 'private event words' }); await s.hook(b, { id: 'event-1', note: 'private event words' });
  const [main, backup] = pair(await s.settled(a.id, 2)), [only] = await s.settled(b.id, 1);
  await s.until(async () => (await s.view(off, b.id)).lastFailure, 'the failure on the assignment');
  assert.equal((await s.view(off, b.id)).lastFailure, `Last run failed: the model returned an error on ${only.modelLabel}. No backup ran: the backup is off for this agent.`);
  assert.equal((await s.view(off, b.id)).runs[0].backupNote, 'The model returned an error. No backup ran: the backup is off for this agent.');
  const lines = s.audit().filter(l => /^backup/.test(l.event || '')).map(({ at, ts, time, ...l }) => l).sort((x, y) => x.event < y.event ? -1 : 1);
  assert.deepEqual(lines, [
    { action: 'agent', event: 'backup-not-run', agent: off, run: only.run, code: 'agent_off' },
    { action: 'agent', event: 'backup-started', agent, run: main.run, backupRun: backup.run, engine: 'codex', model: ASTRA.id, code: 'error' },
  ]);
});
