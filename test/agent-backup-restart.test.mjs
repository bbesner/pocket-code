// An agent's backup run when Pocket stops at any point (docs/plans/agent-backup-model.md, 4.5): an event gets at most one main
// run and one backup run. The server dies at an exact step (POCKET_TEST_BACKUP_STOP names a file that names the step) and
// starts again on the same folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PREFACE } from '../agent-backup.mjs';
import { boot, repo } from './agent-backup-fixture.mjs';

const pair = list => [list.find(r => !r.backupOf), list.find(r => r.backupOf)];
const pushesOf = (s, main) => s.agentPushes().filter(p => p.tag === 'specialist:' + main.run);
// A server that dies at `step` during `go`, then the one started after it.
async function dieAt(s, step, go) {
  const file = path.join(s.dir, 'stop-at');
  fs.writeFileSync(file, step);
  await go();
  let dead = false; s.exited.then(() => { dead = true; });
  await s.until(() => dead, `the server to reach "${step}"`);
  fs.unlinkSync(file);
  return JSON.parse(fs.readFileSync(path.join(s.data, 'job-keys.json'), 'utf8')).runs;
}
// Nothing more starts, whatever the ticks do.
async function onlyTwo(s, a) {
  await s.ticks(10);
  const list = s.runsOf(a.id);
  assert.equal(list.length, 2); assert.equal(list.filter(r => r.backupOf).length, 1);
  assert.ok(s.callsOf(a.id).filter(c => c.engine === 'codex').length <= 1, 'the backup was sent to its engine once at most');
}

test('T31. Pocket stops right after the failed run is saved: one backup starts after the restart', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19244);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  const left = await dieAt(s, 'pending', () => s.hook(a));
  assert.deepEqual([left.length, left[0].status, left[0].backup.state, typeof left[0].brief], [1, 'failed', 'pending', 'string']);
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.run, backup.status], [backup.run, 'done']);
  assert.equal(s.callsOf(a.id).find(c => c.engine === 'codex').text, s.callsOf(a.id).find(c => c.engine === 'claude').text);
  await onlyTwo(s, a);
  assert.equal(pushesOf(s, main).length, 1);
});

test('T32. Pocket stops after the backup is reserved, before it may start: one backup starts, and no extra row stays', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19245);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  const left = await dieAt(s, 'reserved', () => s.hook(a));
  assert.deepEqual(left.map(r => [r.status, r.backup?.state, r.specialistPhase]), [['failed', 'pending', 'launching'], ['starting', undefined, 'reserved']]);
  s = await s.restart();
  const [, backup] = pair(await s.settled(a.id, 2));
  assert.equal(backup.status, 'done');
  await onlyTwo(s, a);
  assert.equal(s.codexCalls().length, 1);
});

test('T33. Pocket stops once the backup may start and no reply of it is found: it is never started again, and the event ends failed', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19246);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__' });
  const after = await s.assign(agent, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'failed' });
  const left = await dieAt(s, 'started', () => s.hook(a));
  assert.deepEqual(left.map(r => [r.status, r.backup?.state, r.specialistPhase]), [['failed', 'started', 'launching'], ['starting', undefined, 'launching']]);
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([backup.status, backup.outcome, backup.failReason], ['failed', 'not_started', 'unconfirmed']);
  await s.until(() => pushesOf(s, main).length, 'the push');
  assert.match(pushesOf(s, main)[0].body, /^Not finished\. .+: the model returned an error\. Backup .+: the start could not be confirmed\.$/);
  await s.until(() => s.runsOf(after.id).length, 'the follow-up');
  await onlyTwo(s, a);
  assert.equal(s.callsOf(a.id).filter(c => c.engine === 'codex').length, 0);
  assert.equal((await s.view(agent, a.id)).paused, false, 'the main run had started');
});

test('T34. Pocket restarts while the backup works: its reply is taken up again and the run ends once', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19247);
  const agent = await s.agent({ engine: 'codex' }), a = await s.assign(agent, { task: 'Fails __CODEX_FAIL__ __SLOW__' });
  await s.hook(a);
  await s.until(() => s.claudeCalls().length === 1 && pair(s.runsOf(a.id))[1]?.status === 'working', 'the working backup');
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([backup.status, backup.outcome], ['done', 'ok']);
  await s.until(() => pushesOf(s, main).length, 'the push');
  await s.ticks(10);
  assert.deepEqual([s.runsOf(a.id).length, s.claudeCalls().length, s.codexCalls().length, pushesOf(s, main).length], [2, 1, 1, 1]);
  assert.match(pushesOf(s, main)[0].body, /^On the backup \(/);
  assert.equal(s.audit().filter(l => l.event === 'finished' && l.run === backup.run).length, 1);
});

test('T34. Pocket restarts and the working backup is lost: the event ends failed, with no third run', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19248);
  const agent = await s.agent({ engine: 'codex' }), a = await s.assign(agent, { task: 'Fails __CODEX_FAIL__ __HANG__' });
  // Codex's fake hangs on the same mark, so its process ends to make the main run fail.
  await s.hook(a);
  const first = await s.until(() => s.runsOf(a.id)[0]?.status === 'working' && s.codexCalls()[0], 'the main run');
  process.kill(first.pid, 'SIGKILL');
  const call = await s.until(() => s.claudeCalls()[0], 'the backup');
  await s.until(() => pair(s.runsOf(a.id))[1]?.status === 'working', 'the working backup');
  await s.stop(); process.kill(call.pid, 'SIGKILL');
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.equal(backup.status, 'failed'); assert.ok(['interrupted', 'exited'].includes(backup.failReason), backup.failReason);
  await s.until(() => pushesOf(s, main).length, 'the push');
  await s.ticks(10);
  assert.deepEqual([s.runsOf(a.id).length, s.claudeCalls().length, s.codexCalls().length], [2, 1, 1]);
});

test('T35. Pocket stops during the closing steps: the follower still gets one event, and the push comes under the same tag', { timeout: 90_000 }, async t => {
  let s = await boot(t, 19249), n = 0;
  for (const step of ['closing', 'pushed']) {
    const agent = await s.agent(), other = await s.agent(), a = await s.assign(agent, { task: 'Fails __APIERR__ __CODEX_FAIL__' });
    const after = await s.assign(other, { task: 'After it', repeat: 'after', afterAgent: agent, afterAssignment: a.id, afterOutcome: 'failed' });
    const left = await dieAt(s, step, () => s.hook(a)), mine = left.filter(r => r.keyId.endsWith(a.id));
    assert.deepEqual([mine.length, pair(mine)[1].noticeDue], [2, true]);
    s = await s.restart();
    const [main] = pair(await s.settled(a.id, 2));
    await s.until(() => pushesOf(s, main).length === (step === 'pushed' ? 2 : 1), 'the push');
    await s.settled(after.id, 1);
    await s.ticks(10);
    assert.equal(s.runsOf(after.id).filter(r => !r.backupOf).length, 1, 'one event for the follower');
    const bodies = new Set(pushesOf(s, main).map(p => p.body));
    assert.equal(bodies.size, 1); assert.match([...bodies][0], /^Not finished\. .+ Backup /);
    assert.equal(s.runsOf(a.id).length, 2, String(++n));
  }
});

test('T36, T29. Pocket stops as the main run starts, and no reply of it is found: one backup with the note, and no pause', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19250);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' });
  const left = await dieAt(s, 'launching', () => s.hook(a));
  assert.deepEqual(left.map(r => [r.status, r.specialistPhase]), [['starting', 'launching']]);
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.outcome, main.backup.reason, main.backup.usedTools, backup.status], ['not_started', 'unconfirmed', 'unknown', 'done']);
  assert.ok(s.codexCalls()[0].text.startsWith(PREFACE + '\n\nAssignment ' + a.id));
  await onlyTwo(s, a);
  const v = await s.view(agent, a.id);
  assert.deepEqual([v.paused, v.held, v.queued, s.claudeCalls().length], [false, null, 0, 0]);
});

test('T29. A main run cut off by a restart: one backup, with the note', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19251);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' }), hang = path.join(s.dir, 'hang');
  fs.writeFileSync(hang, '');
  await s.hook(a);
  const call = await s.until(() => s.runsOf(a.id)[0]?.status === 'working' && s.claudeCalls()[0], 'the main run');
  await s.stop(); process.kill(call.pid, 'SIGKILL'); fs.unlinkSync(hang);
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.ok(['interrupted', 'exited'].includes(main.backup.reason), main.backup.reason);
  assert.deepEqual([main.backup.usedTools, backup.status], ['unknown', 'done']);
  assert.ok(s.codexCalls()[0].text.startsWith(PREFACE));
  await onlyTwo(s, a);
});

test('T17. Pocket stops between handing an event to the backup at the plan ceiling and using the event up: it does not run again', { timeout: 60_000 }, async t => {
  let s = await boot(t, 19252);
  const agent = await s.agent(), a = await s.assign(agent, { task: 'Plain fixture' }), now = Date.now();
  await s.stop();
  fs.writeFileSync(path.join(s.data, 'usage-state.json'), JSON.stringify({ account: { status: 'allowed', windows: { seven_day: { utilization: 0.95, resetsAt: now + 86_400_000 } }, overage: {}, observedAt: now }, sessions: {} }));
  s = await s.restart();
  await dieAt(s, 'handed over', () => s.hook(a));
  assert.equal(s.json('specialists.json').agents.find(x => x.id === agent).assignments[0].pendingEvents.length, 1, 'the event is still queued');
  s = await s.restart();
  const [main, backup] = pair(await s.settled(a.id, 2));
  assert.deepEqual([main.backup.reason, backup.status], ['plan_ceiling', 'done']);
  await s.until(async () => (await s.view(agent, a.id)).queued === 0, 'the event used up');
  await onlyTwo(s, a);
  assert.deepEqual([(await s.view(agent, a.id)).paused, s.claudeCalls().length], [false, 0]);
});

// With the switch off this event pauses its assignment (test/job-routes.test.mjs, "A failed scheduled launch stays paused").
for (const [when, port, restart] of [['once the disk has room again', 19260, false], ['after a restart', 19261, true]]) {
  test(`T12, T36. A failed start that could not be saved (disk full) starts one backup ${when}`, { timeout: 60_000 }, async t => {
    let s = await boot(t, port); const file = path.join(s.dir, 'store-fault');
    s = await s.restart({ env: { NODE_OPTIONS: '--import ' + path.join(repo, 'test/store-fault.mjs'), STORE_FAULT_FILE: file } });
    const agent = await s.agent({ engine: 'codex' });
    fs.writeFileSync(path.join(s.dir, 'codex-init-fail'), '1');
    fs.writeFileSync(file, JSON.stringify({ store: 'job-keys.json', nth: 4, times: 0 })); // the run's end is its fourth write
    const a = await s.assign(agent, { repeat: 'now' });
    await s.until(() => s.logs().includes('ENOSPC'), 'the write that failed');
    assert.deepEqual(s.runsOf(a.id).map(r => [r.status, r.specialistPhase]), [['starting', 'launching']]);
    if (restart) await s.stop();
    fs.unlinkSync(file);
    if (restart) s = await s.restart();
    const [main, backup] = pair(await s.settled(a.id, 2));
    assert.deepEqual([main.outcome, main.backup.reason, backup.engine, backup.status], ['not_started', restart ? 'unconfirmed' : 'not_started', 'claude', 'done']);
    const v = await s.until(async () => { const x = await s.view(agent, a.id); return x.next === null && x; }, 'the event used up');
    await s.ticks(10);
    assert.deepEqual([v.paused, s.runsOf(a.id).length, s.callsOf(a.id).length], [false, 2, 1]);
  });
}
