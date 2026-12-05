// 1.156.1: an ACP reply (OpenCode, Antigravity) has no time limit, and the stall watchdog counts CPU use by the programs
// a reply started, as Claude's and Codex's do. Until 1.156.0 every session/prompt was dropped after one hour while the
// agent kept working, and what it asked for after that was refused as if by the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AcpClient, acpTurns, stalledAcpTurns } from '../acp.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const FAKE = path.join(import.meta.dirname, 'fake-acp.mjs');
const mkStore = () => fs.mkdtempSync(path.join(os.tmpdir(), 'acp-limit-store-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function promptLimitWith(value) {
  const env = { ...process.env };
  delete env.POCKET_ACP_TURN_TIMEOUT_MS;
  if (value !== undefined) env.POCKET_ACP_TURN_TIMEOUT_MS = value;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./acp.mjs'); console.log(m.PROMPT_TIMEOUT_MS); process.exit(0);"], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return Number(r.stdout.trim().split('\n').at(-1));
}

test('a reply has no time limit unless the install sets one', () => {
  assert.equal(promptLimitWith(undefined), 0, 'no limit by default (was one hour)');
  assert.equal(promptLimitWith('5000'), 5000, 'POCKET_ACP_TURN_TIMEOUT_MS still sets one');
  assert.equal(promptLimitWith('-5'), 0, 'a negative value is no limit');
  assert.equal(promptLimitWith('soon'), 0, 'a value that is not a number is no limit');
});

test('a request with timeout 0 waits for its answer; a positive timeout still ends the wait', async () => {
  const store = mkStore();
  const c = new AcpClient({ cmd: process.execPath, args: [FAKE], env: { ...process.env, POCKET_ACP_STORE: store, FAKE_ACP_LIST_HANG: '{}' } });
  try {
    await c.initialize();
    const timed = c.request('session/list', {}, 150);
    await assert.rejects(timed, /session\/list timed out/);
    let settled = false;
    const open = c.request('session/list', {}, 0).then(() => { settled = true; }, e => { settled = e; });
    await sleep(400);
    assert.equal(settled, false, 'still waiting after 400 ms: no timer was armed');
    assert.ok([...c.pending.values()].every(p => p.timer === null), 'no timer on the open request');
    c.close();
    await open;
    assert.match(String(settled?.message), /acp client closed/, 'closing the process ends the wait');
  } finally { c.close(); }
});

// Fake turns in the live map: what the watchdog reads is lastActivityAt, client.pid, baseline and the two inboxes.
function fakeTurn(id, { pid = 4242, quietFor = 60_000, baseline = [], approvals = 0 } = {}) {
  const t = { sessionId: id, fullId: 'agy:' + id, done: false, lastActivityAt: Date.now() - quietFor, client: pid ? { pid } : null,
    baseline: new Set(baseline), approvals: { list: () => Array(approvals).fill({}) }, questions: { list: () => [] } };
  acpTurns.set(id, t);
  return t;
}
const cpuOf = map => () => ({ pids: new Set(Object.keys(map).map(Number)), cpu: new Map(Object.entries(map).map(([k, v]) => [Number(k), v])) });

test('stall watchdog: off at 0, CPU by the reply\'s programs keeps it alive, quiet and idle stops it', async t => {
  t.after(() => acpTurns.clear());
  acpTurns.clear();

  fakeTurn('quiet-no-pid', { pid: null });
  assert.deepEqual(stalledAcpTurns(0), [], 'POCKET_STALL_MS=0 stops nothing (it used to stop every reply)');
  assert.deepEqual(stalledAcpTurns(1000, { cpu: cpuOf({}) }).map(x => x.sessionId), ['quiet-no-pid'], 'quiet with no process to read: stalled');
  acpTurns.clear();

  // A test run printing nothing: its CPU climbs between checks, so the reply is working.
  const busy = fakeTurn('busy');
  let ticks = 0;
  const climbing = () => cpuOf({ 900: (ticks += 500) })();
  assert.deepEqual(stalledAcpTurns(1000, { cpu: climbing }), [], 'first look: counted as busy');
  assert.deepEqual(stalledAcpTurns(1000, { cpu: climbing }), [], 'CPU still climbing: busy');
  assert.ok(busy.cpuBusyAt > busy.lastActivityAt);

  // The same reply once its program sits idle: stalled after the quiet period.
  const flat = cpuOf({ 900: ticks });
  assert.deepEqual(stalledAcpTurns(100, { cpu: flat }), [], 'just went idle');
  await sleep(160);
  assert.deepEqual(stalledAcpTurns(100, { cpu: flat }).map(x => x.sessionId), ['busy'], 'idle and quiet past the limit: stalled');
  acpTurns.clear();

  // CPU of programs that were already running when the reply started is not the reply's work.
  fakeTurn('baseline', { baseline: [700] });
  let old = 0;
  const oldOnly = () => cpuOf({ 700: (old += 1000) })();
  stalledAcpTurns(100, { cpu: oldOnly });
  await sleep(160);
  assert.deepEqual(stalledAcpTurns(100, { cpu: oldOnly }).map(x => x.sessionId), ['baseline'], 'only an older program is busy: stalled');
  acpTurns.clear();

  // Waiting on the owner is never a stall.
  fakeTurn('asking', { approvals: 1 });
  assert.deepEqual(stalledAcpTurns(100, { cpu: cpuOf({}) }), [], 'an approval is waiting');
});
