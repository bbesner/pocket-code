// limits.mjs (1.183): keep the work conversations start from taking the whole computer.
//
// Everything an agent runs (a render, a build, a test suite) used to share one control group with Pocket itself, with no
// ceiling: on 2026-12-25 one script took 34 GB and froze the server, Pocket included. With POCKET_LIMITS=1 each agent
// process is moved, right after it starts, into its own systemd scope inside one slice:
//   - the slice holds all conversations together under a CPU quota and a memory ceiling, without swap;
//   - each scope has a memory ceiling of its own.
// At a memory ceiling the kernel stops a process inside that group only, normally the biggest. OOMPolicy=continue keeps
// systemd from ending the rest of the conversation with it (its default for a scope is to stop the whole unit).
//
// The process is moved, not wrapped, so its pid, command line and pipes are what the rest of Pocket already expects, and a
// failure here never stops a conversation: it is logged and the conversation runs without limits. Linux with a systemd
// user manager only; anywhere else this does nothing.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { descendantCpu, startTime } from './proctree.mjs';

const GB = 1024 ** 3;
const MANAGER = ['--user', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager'];
const SWEEPS_MS = [150, 1000];

const positive = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
// Unset values follow the computer: three quarters of the CPUs, 40% of the memory for all conversations together and two
// thirds of that for one. One conversation is never allowed more than all of them.
export function limitPlan(env = process.env, { cpus = os.availableParallelism(), memory = os.totalmem() } = {}) {
  const cpu = Math.min(positive(env.POCKET_LIMIT_CPUS) ?? Math.max(1, cpus * 0.75), cpus);
  const all = Math.min(positive(env.POCKET_LIMIT_MEMORY_GB) ?? memory * 0.4 / GB, memory / GB);
  const one = Math.min(positive(env.POCKET_LIMIT_SESSION_MEMORY_GB) ?? all * 2 / 3, all);
  return { cpus: Math.round(cpu * 100) / 100, memory: Math.round(all * GB), sessionMemory: Math.round(one * GB) };
}
export const inGb = bytes => String(Math.round(bytes / GB * 10) / 10);

// The user manager's bus is found through XDG_RUNTIME_DIR, which a daemon started at boot (PM2) does not have.
export const managerEnv = (env = process.env, uid = process.getuid?.()) => ({ PATH: env.PATH || '/usr/bin:/bin', XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR || `/run/user/${uid}` });
const runCommand = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { env: managerEnv(), timeout: 10_000, killSignal: 'SIGKILL' }, (e, out, err) => e ? reject(new Error(String(err || e.message).trim().split('\n')[0].slice(0, 200))) : resolve(out));
});
const cgroupOf = pid => { try { return fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim(); } catch { return null; } };

export class SessionLimits {
  constructor({ env = process.env, log = () => { }, run = runCommand, platform = process.platform, plan = limitPlan(env), cgroup = cgroupOf,
    descendants = pid => descendantCpu(pid).pids, started = startTime, sweeps = SWEEPS_MS, tries = 100 } = {}) {
    Object.assign(this, { log, run, plan, cgroup, descendants, started, sweeps, tries });
    this.slice = /^[a-z0-9]+\.slice$/.test(env.POCKET_LIMIT_SLICE || '') ? env.POCKET_LIMIT_SLICE : 'pocketcode.slice';
    this.wanted = env.POCKET_LIMITS === '1' && platform === 'linux';
    this.active = false;
    this.ready = this.wanted ? this.apply() : Promise.resolve(false);
  }
  // Sets the shared ceiling. Runtime only: it is set again at every start, and nothing is left behind after a reboot.
  async apply() {
    try {
      await this.run('systemctl', ['--user', 'set-property', '--runtime', this.slice, `CPUQuota=${Math.round(this.plan.cpus * 100)}%`, 'CPUWeight=20',
        `MemoryMax=${this.plan.memory}`, 'MemorySwapMax=0']);
      this.active = true;
      this.log(`session limits on: ${this.plan.cpus} CPUs and ${inGb(this.plan.memory)} GB for all conversations, ${inGb(this.plan.sessionMemory)} GB for one (${this.slice})`);
      // A process manager restarted from inside a conversation takes Pocket, and everything else it runs, in with it.
      if (this.inside(process.pid)) this.log(`WARNING: Pocket itself is running inside the conversations' limits (${this.slice}): its process manager was probably restarted from a conversation. Restart the manager from outside, for example with sudo systemctl restart pm2-<user>.`);
    } catch (e) { this.active = false; this.log(`session limits are off: ${e.message}; conversations run without limits`); }
    return this.active;
  }
  inside(pid) { const g = this.cgroup(pid); return g === null ? null : g.includes(`/${this.slice}/`); }
  // Moves a process, and whatever it has started so far, into a scope of its own. Resolves true once it is under the limits.
  async attach(pid, label = 'agent') {
    if (!this.wanted || !pid) return false;
    const start = this.started(pid);
    if (!start) return false;
    await this.ready;
    if (!this.active) return false;
    try {
      if (this.started(pid) !== start) return false; // it ended while the shared ceiling was being set
      if (this.inside(pid)) return true; // kept across a Pocket restart
      const unit = `pocketcode-${String(label).replace(/[^a-z0-9]/gi, '').slice(0, 20) || 'agent'}-${pid}-${start}.scope`;
      const memory = String(this.plan.sessionMemory);
      await this.run('busctl', [...MANAGER, 'StartTransientUnit', 'ssa(sv)a(sa(sv))', unit, 'fail', '7',
        // The process alone: one child that ended a moment ago would make systemd refuse the whole call. The sweep brings the rest.
        'PIDs', 'au', '1', String(pid), 'Slice', 's', this.slice, 'MemoryMax', 't', memory, 'MemorySwapMax', 't', '0',
        'Delegate', 'b', 'true', // systemd lets the sweep add a process only to a delegated unit
        'OOMPolicy', 's', 'continue', 'CollectMode', 's', 'inactive-or-failed', '0']);
      // The call answers when the move is queued, not when it is done.
      for (let i = 0; this.inside(pid) === false; i++) {
        if (i >= this.tries) throw new Error('the move was accepted but did not happen');
        await new Promise(r => setTimeout(r, 20));
      }
      await this.sweep(pid, start, unit);
      for (const ms of this.sweeps) setTimeout(() => { this.sweep(pid, start, unit); }, ms).unref();
      return true;
    } catch (e) {
      if (this.started(pid) === start) this.log(`session limits not applied to ${label} pid=${pid}: ${e.message}; it runs without limits`);
      return false;
    }
  }
  // Programs started before the move are still outside; one started after it is inside by itself.
  async sweep(pid, start, unit) {
    if (this.started(pid) !== start) return;
    const late = [...this.descendants(pid)].filter(p => this.inside(p) === false);
    if (!late.length) return;
    const move = pids => this.run('busctl', [...MANAGER, 'AttachProcessesToUnit', 'ssau', unit, '', String(pids.length), ...pids.map(String)]);
    try { await move(late); return; } catch { } // one of them ended: move the others one at a time
    for (const p of late) {
      if (this.inside(p) !== false) continue;
      try { await move([p]); } catch (e) { if (this.inside(p) === false) this.log(`session limits: program ${p} of pid=${pid} not moved: ${e.message}`); }
    }
  }
}

// One per daemon. Until the server starts it (and in tests that import a single module) limiting is a no-op.
let current = null;
export function startLimits(options) { current = new SessionLimits(options); return current; }
export function limitProcess(pid, label) { if (current?.wanted) current.attach(pid, label).catch(() => { }); }

export const limitInstructions = plan => `Commands you run on this computer share limits: ${plan.cpus} CPUs and ${inGb(plan.memory)} GB of memory for all conversations together, ${inGb(plan.sessionMemory)} GB for this one. A program that ends with "Killed" or exit 137 probably went over the memory limit: use less memory (stream or split the work) instead of running it again unchanged. Restart a service through its manager (such as pm2 restart <name>), but never restart the manager itself from here (pm2 update, pm2 kill, pm2 resurrect): it and all its services would come back inside these limits.`;
