// limits (1.183): what an agent starts runs under a shared CPU and memory ceiling, and a failure to set one never stops it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { limitPlan, managerEnv, SessionLimits, limitInstructions, limitProcess } from '../limits.mjs';

const GB = 1024 ** 3;
const on = { POCKET_LIMITS: '1' };
const plan = { cpus: 12, memory: 24 * GB, sessionMemory: 16 * GB };
const wait = ms => new Promise(r => setTimeout(r, ms));
// A stand-in manager: records the commands and moves pids between two groups.
function fake({ fail = () => null, kids = [], env = on, platform = 'linux', moves = true } = {}) {
  const calls = [], logs = [], dead = new Set(), group = new Map(), start = new Map([[100, '7']]);
  const limits = new SessionLimits({
    env, platform, plan, sweeps: [5], tries: 2, log: m => logs.push(m), started: p => start.get(p) ?? null,
    descendants: () => new Set(kids), cgroup: p => group.get(p) ?? '0::/system.slice/pm2.service',
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      const e = fail(cmd, args); if (e) throw new Error(e);
      const at = args.indexOf('au');
      if (moves && args.includes('StartTransientUnit')) for (const p of args.slice(at + 2, at + 2 + Number(args[at + 1]))) group.set(Number(p), '0::/user.slice/pocketcode.slice/x.scope');
      if (args.includes('AttachProcessesToUnit')) for (const p of args.slice(args.indexOf('ssau') + 4).map(Number)) { if (dead.has(p)) throw new Error('No such process'); }
      if (args.includes('AttachProcessesToUnit')) for (const p of args.slice(args.indexOf('ssau') + 4).map(Number)) group.set(p, '0::/user.slice/pocketcode.slice/x.scope');
      return '';
    },
  });
  return { limits, calls, logs, group, start, kids, dead };
}

test('the ceilings follow the computer unless they are set, and one conversation never gets more than all of them', () => {
  assert.deepEqual(limitPlan({}, { cpus: 16, memory: 60 * GB }), { cpus: 12, memory: 24 * GB, sessionMemory: 16 * GB });
  assert.deepEqual(limitPlan({ POCKET_LIMIT_CPUS: '6', POCKET_LIMIT_MEMORY_GB: '10', POCKET_LIMIT_SESSION_MEMORY_GB: '4' }, { cpus: 16, memory: 60 * GB }), { cpus: 6, memory: 10 * GB, sessionMemory: 4 * GB });
  assert.equal(limitPlan({ POCKET_LIMIT_MEMORY_GB: '10', POCKET_LIMIT_SESSION_MEMORY_GB: '40' }, { cpus: 16, memory: 60 * GB }).sessionMemory, 10 * GB);
  assert.deepEqual(limitPlan({ POCKET_LIMIT_CPUS: '99', POCKET_LIMIT_MEMORY_GB: '999' }, { cpus: 4, memory: 8 * GB }), { cpus: 4, memory: 8 * GB, sessionMemory: Math.round(8 * GB * 2 / 3) });
  for (const bad of ['0', '-3', 'lots', '']) assert.equal(limitPlan({ POCKET_LIMIT_CPUS: bad }, { cpus: 16, memory: 60 * GB }).cpus, 12, `"${bad}" is not a limit`);
  assert.equal(limitPlan({}, { cpus: 1, memory: 2 * GB }).cpus, 1, 'never under one CPU');
});
test('nothing happens unless it is turned on, or away from Linux', async () => {
  for (const f of [fake({ env: {} }), fake({ env: { POCKET_LIMITS: '0' } }), fake({ platform: 'darwin' })]) {
    assert.equal(await f.limits.attach(100, 'claude'), false); assert.deepEqual(f.calls, []); assert.deepEqual(f.logs, []);
  }
  assert.doesNotThrow(() => limitProcess(process.pid, 'claude'), 'a module used without a server');
});
test('the shared ceiling is set first, then the process moves into its own scope, and what it already started follows', async () => {
  const f = fake({ kids: [101, 102] });
  assert.equal(await f.limits.attach(100, 'claude'), true);
  assert.deepEqual(f.calls[0], ['systemctl', '--user', 'set-property', '--runtime', 'pocketcode.slice', 'CPUQuota=1200%', 'CPUWeight=20', `MemoryMax=${24 * GB}`, 'MemorySwapMax=0']);
  const c = f.calls[1];
  assert.ok(c.includes('pocketcode-claude-100-7.scope'));
  assert.deepEqual(c.slice(c.indexOf('PIDs'), c.indexOf('Slice')), ['PIDs', 'au', '1', '100']);
  assert.deepEqual(c.slice(c.indexOf('Delegate'), c.indexOf('Delegate') + 3), ['Delegate', 'b', 'true'], 'without it systemd refuses to add a program later');
  assert.deepEqual(f.calls[2].slice(-6), ['ssau', 'pocketcode-claude-100-7.scope', '', '2', '101', '102']);
  assert.deepEqual(c.slice(c.indexOf('MemoryMax'), c.indexOf('MemoryMax') + 3), ['MemoryMax', 't', String(16 * GB)]);
  assert.deepEqual(c.slice(c.indexOf('OOMPolicy'), c.indexOf('OOMPolicy') + 3), ['OOMPolicy', 's', 'continue'], 'one stopped command must not end the conversation');
  assert.equal(await f.limits.attach(100, 'claude'), true); assert.equal(f.calls.length, 3, 'already inside after a Pocket restart');
});
test('a program that ends during the move does not keep the others out', async () => {
  const f = fake({ kids: [101, 102, 103] }); f.dead.add(102);
  assert.equal(await f.limits.attach(100, 'claude'), true);
  assert.deepEqual([101, 102, 103].map(p => f.limits.inside(p)), [true, false, true]);
});
test('a program started just before the move is moved a moment later', async () => {
  const f = fake(); await f.limits.attach(100, 'codex'); f.kids.push(140); await wait(40);
  assert.deepEqual(f.calls.at(-1).slice(-5), ['ssau', 'pocketcode-codex-100-7.scope', '', '1', '140']);
});
test('a reused pid is never moved, and a sweep stops when the process has ended', async () => {
  const f = fake(); const moving = f.limits.attach(100, 'claude'); f.start.set(100, '9');
  assert.equal(await moving, false); assert.equal(f.calls.length, 1);
  const g = fake(); await g.limits.attach(100, 'claude'); g.kids.push(140); g.start.delete(100); await wait(40); assert.equal(g.calls.length, 2);
});
test('no user manager, or a refused move: one line in the log and the conversation carries on', async () => {
  const f = fake({ fail: cmd => cmd === 'systemctl' ? 'Failed to connect to bus' : null });
  assert.equal(await f.limits.attach(100, 'claude'), false); assert.equal(f.limits.active, false); assert.match(f.logs.join('\n'), /limits are off: Failed to connect to bus/);
  const g = fake({ fail: (_c, a) => a.includes('StartTransientUnit') ? 'Access denied' : null });
  assert.equal(await g.limits.attach(100, 'claude'), false); assert.match(g.logs.at(-1), /not applied to claude pid=100: Access denied/);
  const h = fake({ moves: false });
  assert.equal(await h.limits.attach(100, 'claude'), false); assert.match(h.logs.at(-1), /accepted but did not happen/);
});
test('Pocket caught inside the limits itself says so', async () => {
  const f = fake(); f.group.set(process.pid, '/pocketcode.slice/x.scope'); await f.limits.ready;
  assert.match(f.logs.at(-1), /WARNING: Pocket itself is running inside/);
  const g = fake(); await g.limits.ready; assert.doesNotMatch(g.logs.join('\n'), /WARNING/);
});
test('the manager is found when the daemon has no session, and gets none of the daemon\'s settings', () => {
  assert.deepEqual(managerEnv({ PATH: '/bin', POCKET_SECRET: 'x' }, 1000), { PATH: '/bin', XDG_RUNTIME_DIR: '/run/user/1000' });
});
test('agents are told the limits in plain numbers', () => { assert.match(limitInstructions(plan), /12 CPUs and 24 GB .* 16 GB for this one.*exit 137/); });

// The real thing, where a systemd user manager answers (not in most CI containers).
const manager = (() => { try { execFileSync('systemctl', ['--user', 'show', '-p', 'Version'], { env: managerEnv(), stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } })();
test('live: systemd takes the conversation and its programs even when one of them has ended', { skip: !manager && 'needs a systemd user manager' }, async () => {
  const slice = `pocketcodetestended${process.pid}.slice`, gone = spawn('true'); await once(gone, 'exit');
  const [main, kid] = [spawn('sleep', ['30']), spawn('sleep', ['30'])], group = p => fs.readFileSync(`/proc/${p}/cgroup`, 'utf8').trim(), logs = [];
  const limits = new SessionLimits({ env: { ...on, POCKET_LIMIT_SLICE: slice }, plan: { cpus: 1, memory: 512 * 1024 ** 2, sessionMemory: 256 * 1024 ** 2 }, sweeps: [], log: m => logs.push(m),
    descendants: () => new Set([gone.pid, kid.pid]), cgroup: p => p === gone.pid ? '0::/elsewhere' : group(p) });
  try {
    assert.equal(await limits.attach(main.pid, 'test'), true);
    for (let i = 0; i < 50 && !limits.inside(kid.pid); i++) await wait(20);
    assert.deepEqual([limits.inside(main.pid), limits.inside(kid.pid)], [true, true], logs.join('\n'));
  } finally {
    for (const p of [main, kid]) { p.kill('SIGKILL'); await once(p, 'exit'); }
    for (const args of [['stop', slice], ['revert', slice]]) try { execFileSync('systemctl', ['--user', ...args], { env: managerEnv(), stdio: 'ignore', timeout: 5000 }); } catch { }
  }
});
test('live: a command over the limit is stopped, its conversation is not', { skip: !manager && 'needs a systemd user manager' }, async () => {
  const slice = `pocketcodetest${process.pid}.slice`;
  const limits = new SessionLimits({ env: { ...on, POCKET_LIMIT_SLICE: slice }, plan: { cpus: 1, memory: 512 * 1024 ** 2, sessionMemory: 256 * 1024 ** 2 } });
  const child = spawn('bash', ['-c', `sleep 1; "${process.execPath}" -e 'const a=[];for(let i=0;i<100;i++)a.push(Buffer.alloc(16<<20,1))' 2>/dev/null; echo "command $?"; echo still here; read _`], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  try {
    let out = ''; child.stdout.on('data', d => { out += d; });
    assert.equal(await limits.attach(child.pid, 'test'), true);
    assert.ok(limits.inside(child.pid));
    const dir = '/sys/fs/cgroup' + fs.readFileSync(`/proc/${child.pid}/cgroup`, 'utf8').trim().split('::')[1];
    assert.equal(fs.readFileSync(dir + '/memory.max', 'utf8').trim(), String(256 * 1024 ** 2));
    assert.equal(fs.readFileSync(dir + '/../cpu.max', 'utf8').trim(), '100000 100000');
    for (let i = 0; i < 100 && !out.includes('still here'); i++) await wait(100);
    assert.match(out, /command 137\nstill here/);
    assert.equal(child.exitCode, null, 'the conversation outlives the stopped command');
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { }
    if (child.exitCode === null && !child.signalCode) await once(child, 'exit');
    for (const args of [['stop', slice], ['revert', slice]]) try { execFileSync('systemctl', ['--user', ...args], { env: managerEnv(), stdio: 'ignore', timeout: 5000 }); } catch { }
  }
});
