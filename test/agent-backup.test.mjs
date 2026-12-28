// A backup model for Pocket Agents, on the real server (docs/plans/agent-backup-model.md, section 8): when an assignment's
// run cannot start or its model fails, the same event runs once more on a second engine and model. The T numbers are the
// plan's. The pure rules and the run store are in test/agent-backup-store.test.mjs, restarts in agent-backup-restart.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot, sleep } from './agent-backup-fixture.mjs';

// ---------- switched off: today's behaviour ----------
const BACKUP_FIELDS = ['backup', 'backupOf', 'backupReason', 'brief', 'access', 'usedTools', 'refused', 'noticeDue', 'modelLabel', 'failReason'];
const noBackupFields = s => { for (const r of s.runs()) assert.deepEqual(BACKUP_FIELDS.filter(f => f in r), [], JSON.stringify(r)); };

test('T1. Switch off, the main run fails: one run, today\'s push, no new field in job-keys.json or the API', { timeout: 60_000 }, async t => {
  const s = await boot(t, 19200, { on: false });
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
  const s = await boot(t, 19201, { on: false });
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
  const s = await boot(t, 19202, { on: false });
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
