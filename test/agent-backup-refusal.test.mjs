// An agent's backup model on the real server: what must stop a backup (the owner's Deny on a card, Stop), what must not (a
// check-back in the failed conversation), and what must leave it pending or tell it the truth when a start goes wrong (Pause
// all, a full disk, a start that throws once its reply exists). The rest is in test/agent-backup.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PREFACE } from '../agent-backup.mjs';
import { boot } from './agent-backup-fixture.mjs';

const HELD_BOOT = { POCKET_JOB_SETTLE_BOOT_MS: '5000' }; // no backup starts in this time after boot
const pair = list => [list.find(r => !r.backupOf), list.find(r => r.backupOf)];
const lastPush = (s, main) => s.until(() => s.agentPushes().filter(p => p.tag === 'specialist:' + main.run).at(-1), 'the push of ' + main.run);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Changes one of the server's files while it is stopped.
const editFile = (s, name, change) => { const f = path.join(s.data, name), d = JSON.parse(fs.readFileSync(f, 'utf8')); change(d); fs.writeFileSync(f, JSON.stringify(d)); };
// A write of this file fails while its temporary name is taken by a folder, as on a full disk.
const blockWrites = (s, name) => { const d = path.join(s.data, name + '.tmp'); fs.mkdirSync(d); return () => fs.rmdirSync(d); };
const pendingMain = (s, a) => s.until(() => s.runsOf(a.id).find(r => r.backup?.state === 'pending'), 'the pending backup');

// ---------- the owner's Deny ----------
// A run of Mira's that hangs, and the change to its agent it proposed.
async function proposed(s) {
  const agent = await s.agent({ name: 'Mira ' + s.port, engine: 'codex' }), a = await s.assign(agent, { task: 'Hangs __HANG__' });
  await s.hook(a);
  const call = await s.until(() => s.codexCalls()[0], 'the run'), run = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'its conversation');
  const { proposal } = await s.ok('/specialists/agent/propose-change', { id: agent, duty: 'Checks example.test every hour' }, { ...s.bearer(), 'x-pocket-runner': call.runnerToken });
  assert.equal(proposal.session, run.conversation);
  return { a, call, id: proposal.id };
}

test('Finding 2: the owner denies an agent change the run proposed, and the run then fails: no backup, and the push says why', { timeout: 60_000 }, async t => {
  const s = await boot(t), { a, call, id } = await proposed(s);
  assert.equal((await s.ok(`/specialists/changes/${id}/answer`, { decision: 'deny' })).status, 'denied');
  process.kill(call.pid, 'SIGKILL');
  const [main] = await s.settled(a.id, 1);
  assert.deepEqual([main.status, main.refused, main.backup.state, main.backup.why], ['failed', true, 'none', 'refused']);
  assert.ok((await lastPush(s, main)).body.endsWith('No backup ran: an approval was refused in this run.'));
  await s.ticks(4);
  assert.deepEqual([s.runsOf(a.id).length, s.claudeCalls().length], [1, 0]);
});

test('Finding 2: an agent change that expired is no refusal, also when the owner then answers it: the backup runs', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const { a, call, id } = await proposed(s);
  await s.stop();
  editFile(s, 'specialists.json', d => { d.changeProposals.find(p => p.id === id).expiresAt = new Date(Date.now() - 1000).toISOString(); });
  s = await s.restart();
  const r = await s.call(`/specialists/changes/${id}/answer`, { decision: 'deny' });
  assert.deepEqual([r.status, r.body.code], [409, 'expired']);
  assert.equal(s.runsOf(a.id)[0].status, 'working', 'the run goes on after the restart');
  process.kill(call.pid, 'SIGKILL');
  await s.until(() => s.claudeCalls().length, 'the backup'); // it gets the same task, so it hangs too
  const [main, backup] = pair(s.runsOf(a.id));
  assert.deepEqual(['refused' in main, main.status, main.backup.state, main.backup.run], [false, 'failed', 'started', backup.run]);
});

test('Finding 2: the owner denies a job key proposed in the run\'s conversation, and the run then fails: no backup', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  await s.settings('jobs', { jobs: true });
  const agent = await s.agent({ name: 'Odo ' + s.port }), a = await s.assign(agent, { task: 'Hangs __HANG__' });
  await s.hook(a);
  const call = await s.until(() => s.claudeCalls()[0], 'the run'), run = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'its conversation');
  // Today a run may not propose one itself; the proposal is put into the store, so the answer's own path is what is tested.
  const fields = { name: 'disk-check', workspace: s.cwd, engine: 'claude', access: 'ask', instruction: 'Look at the disk.' };
  assert.equal((await s.call('/jobs/agent/propose', fields, { ...s.bearer(), 'x-pocket-runner': call.runnerToken })).status, 403);
  await s.stop();
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  editFile(s, 'job-keys.json', d => { d.proposals = [{ id: 'jp-0a1b2c3d', session: run.conversation, sessionTitle: '', proposedAt: iso(now), expiresAt: iso(now + 3600_000), fields, status: 'pending', answeredAt: null }]; });
  s = await s.restart();
  assert.equal((await s.ok('/jobs/requests/jp-0a1b2c3d/answer', { answer: 'deny' })).status, 'denied');
  process.kill(call.pid, 'SIGKILL');
  const [main] = await s.settled(a.id, 1);
  assert.deepEqual([main.status, main.refused, main.backup.state, main.backup.why], ['failed', true, 'none', 'refused']);
  await s.ticks(4);
  assert.deepEqual([s.runsOf(a.id).length, s.codexCalls().length], [1, 0]);
});

// ---------- a backup's start that does not go through ----------
test('Finding 5: Pause all while the backup\'s engine is opening: no failure and no push, the backup is pending again and runs after Resume', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), hold = path.join(s.dir, 'hold-start');
  fs.writeFileSync(hold, '');
  await s.hook(a);
  await s.until(() => s.runsOf(a.id).find(r => r.backup?.state === 'started') && fs.existsSync(hold + '.held'), 'the backup to be starting');
  const [, first] = pair(s.runsOf(a.id));
  assert.deepEqual([first.status, first.specialistPhase], ['starting', 'launching']);
  await s.ok('/pause', {});
  fs.unlinkSync(hold);
  const main = await pendingMain(s, a);
  assert.deepEqual([s.runsOf(a.id).length, 'run' in main.backup], [1, false], 'its row went in the same write');
  await s.ticks(6);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(a.id)[0].backup.state, s.codexCalls().length, s.agentPushes().length], [1, 'pending', 0, 0], 'still paused');
  assert.equal((await s.view(agent, a.id)).paused, false);
  await s.ok('/resume', {});
  const [ended, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([ended.backup.state, ended.backup.run, backup.status, s.codexCalls().length], ['started', backup.run, 'done', 1]);
  assert.match((await lastPush(s, ended)).body, /^On the backup/);
  assert.equal(s.agentPushes().length, 1);
});

test('Finding 6: a reserved backup row that cannot be removed (a full disk) is removed by a later pass, and the backup runs', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), hold = path.join(s.dir, 'hold-limits');
  fs.writeFileSync(hold, '1'); // the backup waits at the gate while this exists
  await s.hook(a);
  await s.until(() => s.runsOf(a.id).find(r => r.backupOf) && s.lines(path.join(s.dir, 'calls.limit-reads')).length, 'the backup to wait at the gate');
  await s.ok('/pause', {});
  const free = blockWrites(s, 'job-keys.json');
  fs.unlinkSync(hold);
  await s.until(() => s.logs().includes('agent backup pending run='), 'the write to fail');
  assert.equal(s.runsOf(a.id).length, 2, 'the row is still there');
  free();
  await s.until(() => s.runsOf(a.id).length === 1, 'the row to go');
  await s.ok('/resume', {});
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.state, backup.status, s.codexCalls().length], ['started', 'done', 1]);
});

// ---------- a start that throws once its reply exists ----------
test('Finding 7: a start that throws after the engine got the task: its process is closed first, and the backup is told that steps may be done', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: HELD_BOOT });
  const agent = await s.agent({ engine: 'acp', backup: 'custom', backupEngine: 'codex' }), a = await s.assign(agent, { task: 'Hangs __ACP_HANG__' });
  const free = blockWrites(s, 'session-meta.json'); // what is written about the conversation right after the start
  await s.hook(a);
  const main = await pendingMain(s, a);
  free();
  assert.deepEqual([main.outcome, main.backup.reason, main.backup.usedTools], ['not_started', 'not_started', 'unknown']);
  assert.match(main.conversation, /ses_/);
  const store = path.join(s.dir, 'acp-store'), live = await s.until(() => fs.readdirSync(store).map(f => { try { return JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')); } catch { return {}; } }).find(x => x.lastPrompt?.includes('Assignment ' + a.id)), 'the prompt to arrive');
  assert.equal(alive(live.pid), true, 'the reply goes on until the backup is about to start');
  await s.until(() => s.codexCalls().length, 'the backup');
  assert.equal(alive(live.pid), false, 'never beside a live reply');
  assert.ok(s.codexCalls()[0].text.startsWith(PREFACE + '\n\n'));
  const [ended, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([ended.status, backup.status], ['failed', 'done']);
  await s.ticks(3);
  assert.deepEqual(s.push.got.map(p => p.tag), ['specialist:' + main.run], 'only the backup\'s own push');
});

test('Finding 7: a Codex reply that meets its usage limit before its start is answered with an error: the backup is told too', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent({ engine: 'codex' }), a = await s.assign(agent, { task: 'Limit __CODEX_LIMIT_NOSTART__' });
  await s.stop(); fs.writeFileSync(path.join(s.dir, 'hold-models'), ''); s = await s.restart(); // the limit waits for the model list, up to 4 s: the error comes first
  await s.hook(a);
  const main = await pendingMain(s, a);
  assert.deepEqual([main.outcome, main.backup.usedTools], ['not_started', 'unknown']);
  assert.equal(main.conversation, 'cx:' + s.codexCalls()[0].threadId);
  fs.unlinkSync(path.join(s.dir, 'hold-models'));
  await s.settled(a.id, 2);
  assert.ok(s.claudeCalls()[0].text.startsWith(PREFACE + '\n\n'));
});

test('Finding 7: the backup\'s own start throws after its engine got the task: the event ends failed, and that process is closed', { timeout: 60_000 }, async t => {
  const s = await boot(t), agent = await s.agent({ backup: 'custom', backupEngine: 'acp', backupModel: 'openrouter/deepseek/deepseek-v4.1-flash-1017' });
  const a = await s.assign(agent, { task: 'Fails __APIERR__ __ACP_HANG__' }), free = blockWrites(s, 'session-meta.json');
  await s.hook(a);
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.state, backup.outcome], ['started', 'not_started']);
  assert.match(backup.conversation, /ses_/);
  free();
  await s.until(() => !s.logs().includes('process not closed') && !acpProcesses(s).length, 'its process to go');
});
// The fake OpenRouter programs of this server that hold a conversation (its store is in their environment).
function acpProcesses(s) {
  return fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)).filter(p => {
    try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('fake-acp.mjs') && fs.readFileSync(`/proc/${p}/environ`, 'utf8').includes(path.join(s.dir, 'acp-store')) && fs.readFileSync(`/proc/${p}/environ`, 'utf8').includes('POCKET_RUNNER_TOKEN='); } catch { return false; }
  });
}

// ---------- who is the owner ----------
test('Finding 9: a check-back or a coordination wake in the failed conversation is not the owner taking over: the backup waits for its end, then runs', { timeout: 90_000 }, async t => {
  const env = { ...HELD_BOOT, POCKET_CHECKBACK_TICK_MS: '100' };
  let s = await boot(t, { env });
  await s.settings('checkbacks', { checkbacks: true });
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' }), b = await s.assign(agent, { task: 'Fails too __APIERR__' });
  await s.hook(a); await s.hook(b);
  const main = await pendingMain(s, a), woken = await pendingMain(s, b), calls = s.claudeCalls().length;
  await s.stop();
  const at = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(path.join(s.data, 'checkbacks.json'), JSON.stringify({ version: 1, checkbacks: [{ id: 'cb-0a1b2c3d', sessionId: main.conversation, engine: 'claude', note: 'Look at example.test', dueAt: at, createdAt: at, createdByTurn: null, chainDepth: 0, run: { approvalMode: 'review' }, status: 'pending', heldReasons: [] }] }));
  // What a finished coordination wake leaves behind: a reply that carries no job or check-back on, and not the owner's.
  editFile(s, 'session-meta.json', d => { const m = (d.sessions || d)[woken.conversation]; assert.equal(m.jobRan, true); delete m.lastRoot; m.lastOrigin = 'coordination'; });
  fs.writeFileSync(path.join(s.dir, 'hang'), ''); // the check-back's reply runs until it is stopped
  s = await s.restart();
  const reply = await s.until(() => s.claudeCalls()[calls], 'the check-back\'s reply');
  assert.equal(reply.id, main.conversation);
  await s.settled(b.id, 2);
  await s.ticks(6);
  assert.deepEqual([s.runsOf(a.id).length, s.runsOf(a.id)[0].backup.state, alive(reply.pid)], [1, 'pending', true], 'the check-back\'s reply is left alone');
  await s.ok(`/session/${main.conversation}/stop`, {});
  const [ended, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([ended.backup.state, backup.status], ['started', 'done']);
});

test('With the setting off, a start that throws after the engine got the task is recorded as before: no conversation on the run', { timeout: 60_000 }, async t => {
  const s = await boot(t, { on: false }), agent = await s.agent({ engine: 'acp' }), a = await s.assign(agent, { task: 'Hangs __ACP_HANG__' });
  const free = blockWrites(s, 'session-meta.json');
  await s.hook(a);
  const [run] = await s.settled(a.id, 1);
  await s.until(() => acpProcesses(s).length, 'its reply'); // the engine has the task, so there was a conversation to find
  free();
  await s.ticks(3);
  assert.deepEqual([run.status, run.outcome, s.runsOf(a.id).length], ['failed', 'not_started', 1]);
  assert.equal(s.runsOf(a.id)[0].conversation, null, 'as it was reserved');
  assert.deepEqual(Object.keys(s.runsOf(a.id)[0]).sort(), ['conversation', 'effort', 'endedAt', 'engine', 'error', 'idempotencyKey', 'keyId', 'keyName', 'model', 'outcome', 'run', 'specialistPhase', 'startedAt', 'status']);
  assert.deepEqual([s.agentPushes(), s.claudeCalls().length, s.codexCalls().length], [[], 0, 0]);
});

// ---------- Stop ----------
// A Codex or OpenRouter reply has left its engine's list by the time its usage limit waits for the model list.
for (const [name, profile, task, stop] of [
  ['Codex', { engine: 'codex' }, '__CODEX_LIMIT__', (s, agent, a) => s.act(agent, a.id, { action: 'cancel' })],
  ['OpenRouter', { engine: 'acp', backup: 'custom', backupEngine: 'codex' }, '__ACP_LIMIT__', (s, agent, a, id) => s.call(`/session/${encodeURIComponent(id)}/stop`, {})],
]) for (const backup of [true, false]) test(`Finding 12 on ${name}: ${name === 'Codex' ? 'Cancel' : 'Stop'} while a usage limit waits for the model list: the run is stopped, with no ${backup ? 'backup' : 'retry (an agent without a backup)'}`, { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent({ ...profile, ...(!backup && { backup: 'off' }) }), a = await s.assign(agent, { task: 'Limit ' + task });
  await s.stop(); fs.writeFileSync(path.join(s.dir, 'hold-models'), ''); s = await s.restart();
  await s.hook(a);
  const { conversation } = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'the conversation');
  await s.until(async () => (await s.session(conversation))?.active === false, 'the reply\'s end'); // the wait begins in the same step
  assert.equal(s.runsOf(a.id)[0].status, 'working', 'its end still waits');
  assert.equal((await stop(s, agent, a, conversation)).status, 200);
  assert.equal(s.runsOf(a.id)[0].status, 'working', 'stopped during the wait');
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.outcome, 'backup' in run, 'limited' in run], ['stopped', false, false]);
  assert.equal(s.logs().includes('rate limited session=' + conversation + ' '), false, 'no retry was armed');
  await s.ticks(4);
  assert.deepEqual([s.runsOf(a.id).length, s.claudeCalls().length, s.codexCalls().length], [1, 0, name === 'Codex' ? 1 : 0]);
  assert.deepEqual(s.push.got, [], 'a stopped run sends nothing');
});

test('Finding 12: Cancel while a usage limit waits for the model list: the run is stopped, with no retry and no backup', { timeout: 60_000 }, async t => {
  let s = await boot(t);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Limit __CLAUDE_LIMIT__' });
  await s.stop(); fs.writeFileSync(path.join(s.dir, 'hold-models'), ''); s = await s.restart(); // the model list is not answered: a wait of 4 s
  await s.hook(a);
  const { conversation } = await s.until(() => s.runsOf(a.id).find(r => r.conversation), 'the conversation');
  await s.until(() => s.logs().includes('turn done session=' + conversation + ' '), 'the limit'); // logged just before the wait
  assert.equal((await s.act(agent, a.id, { action: 'cancel' })).status, 200);
  assert.equal(s.runsOf(a.id)[0].status, 'working', 'its end still waits');
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.outcome, 'backup' in run, 'limited' in run], ['stopped', false, false]);
  assert.equal(s.logs().includes('rate limited session=' + conversation + ' '), false, 'no retry was armed');
  await s.ticks(4);
  assert.deepEqual([s.runsOf(a.id).length, s.claudeCalls().length, s.codexCalls().length], [1, 1, 0]);
});
