// 1.123: Pocket Code installs its own release, when the owner of the install opts in (POCKET_SELF_UPDATE=1).
// Off by default: on a managed install the operator updates Pocket and the Updates sheet only says a release is out.
// The work is scripts/pocket-self-update.sh, the same guarded steps an operator runs over ssh (clean checkout on main or a
// detached release, release tag on main, private-state backup, npm ci, release check, PM2 restart, served-version check),
// started detached so it outlives the restart it causes, and rolled back if the new version does not come up.
// Its progress is one small JSON file in the data folder; the daemon that starts after the restart reads it from there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const SELF_UPDATE_FILE = 'pocket-self-update.json';
export const SELF_UPDATE_LOG = 'pocket-self-update.log';
const RUNNING = new Set(['queued', 'checking', 'backing-up', 'installing', 'waiting', 'restarting', 'rolling-back']);
const STALE_MS = 20 * 60 * 1000; // a job that has said nothing for this long died with its server (reboot, OOM)
// 1.180: an update asked for while replies run waits for them this long, then gives up and says so.
const PLAN_WAIT_MS = 30 * 60 * 1000;
const STOPPED_MS = 60 * 60 * 1000; // how long the reason a waiting update stopped stays on the Pocket Code row
const START_MS = 2 * 60 * 1000; // a queued job whose script has not taken its lock by then did not start (1.124.4)
const version = v => typeof v === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v) ? v : null;
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const BREW = { flock: 'flock', 'GNU tar': 'gnu-tar' };
const gnuTar = bin => { try { return /GNU tar/.test(spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000 }).stdout || ''); } catch { return false; } };
// 1.124.5: what an update that stopped without finishing left behind. From installing on, the checkout may have moved and
// npm ci (the install's, or putting the old packages back) may have removed node_modules, so the next restart would not start.
const MOVED = { installing: j => `installing ${j.to}`, waiting: j => `waiting to restart on ${j.to}`, restarting: j => `restarting on ${j.to}`, 'rolling-back': j => `going back to ${j.from}` };
function interrupted(j, checkout) {
  if (!MOVED[j.phase]) return 'The update stopped without finishing, probably because the server restarted. Check the version shown here before you try again.';
  const files = j.phase === 'rolling-back' ? `may be on ${j.to} or ${j.from}` : `may have moved to ${j.to}`;
  return `The update stopped while ${MOVED[j.phase](j)}, probably because the server restarted. Pocket's files ${files} and its packages may not be installed, so Pocket may not start after its next restart. On the server, run npm ci in ${checkout} before Pocket restarts, then check the version shown here.`;
}

export class SelfUpdate {
  constructor({ checkout, dataDir, env = process.env, port, repo = 'bbesner/pocket-code', now = () => Date.now(), spawner = spawn, node = process.execPath, script, setsid, tarProbe = gnuTar, planWait = PLAN_WAIT_MS }) {
    Object.assign(this, { checkout, env, port, repo, now, spawner, node, tarProbe, planWait, tars: new Map() });
    this.script = script || path.join(checkout, 'scripts', 'pocket-self-update.sh');
    this.file = path.join(dataDir, SELF_UPDATE_FILE);
    this.log = path.join(dataDir, SELF_UPDATE_LOG);
    this.enabled = env.POCKET_SELF_UPDATE === '1';
    this.pending = null; this.stopped = null; // 1.180: an update waiting to start, and why the last one that waited stopped
    this.setsid = setsid ?? (process.platform === 'linux' && ['/usr/bin/setsid', '/bin/setsid'].some(p => fs.existsSync(p)));
  }
  // Why an opted-in install still cannot update itself; null when it can.
  reason() {
    if (!this.enabled) return null;
    if (this.env.pm_id === undefined) return 'Pocket is not running under PM2 here, so it cannot restart itself. Update it from the server.';
    if (!fs.existsSync(path.join(this.checkout, '.git'))) return 'This install is not a git checkout. Update it from the server.';
    if (!['linux', 'darwin'].includes(process.platform)) return 'Updating from Pocket works on Linux and macOS servers only.';
    // 1.124.5: the script needs flock and GNU tar, and without them failed every press (a stock Mac has neither); the button
    // was offered all the same. They are looked for on the PATH the script gets; tar's --version is read once per binary.
    const missing = this.missingTools();
    if (missing.length) return `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not on Pocket's PATH, so it cannot update itself. Install ${missing.length > 1 ? 'them' : 'it'} (on macOS: brew install ${missing.map(t => BREW[t]).join(' ')}), or update Pocket from the server.`;
    return null;
  }
  missingTools() {
    const dirs = (this.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter(d => path.isAbsolute(d));
    const which = name => dirs.map(d => path.join(d, name)).find(f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } });
    const tar = which('gtar') || which('tar'); // as the script picks it
    if (tar && !this.tars.has(tar)) this.tars.set(tar, this.tarProbe(tar));
    return [!which('flock') && 'flock', !(tar && this.tars.get(tar)) && 'GNU tar'].filter(Boolean);
  }
  job() {
    let j;
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    const out = { id: j.id, from: j.from, to: j.to, phase: j.phase, running: RUNNING.has(j.phase), startedAt: j.startedAt, updatedAt: j.updatedAt, finishedAt: j.finishedAt || null, error: j.error || null, backup: j.backup || null };
    // 1.180: while the script waits for replies before it restarts, it says how many.
    if (j.phase === 'waiting' && Number.isInteger(j.busy) && j.busy > 0) out.busy = j.busy;
    // 1.124.3: the script touches its lock file every minute while it runs, so a long quiet step (the backup of a large data
    // folder, npm ci) is not taken for a dead job, and a second press is not let through while the first still runs.
    let beat = 0; try { beat = fs.statSync(this.file + '.lock').mtimeMs; } catch {}
    // 1.124.4: the script opens (truncates) its lock file within seconds of starting, which sets the file's time. A job still
    // queued two minutes after the press, with no lock file newer than the press, never started (bash could not read the
    // script, node was gone): say so then, instead of showing it preparing and refusing every press for 20 minutes.
    if (out.phase === 'queued' && beat < (j.startedAt || 0) && this.now() - (j.startedAt || 0) > START_MS) Object.assign(out, { running: false, phase: 'failed', error: `The update did not start. Nothing was changed. The log is ${SELF_UPDATE_LOG} in Pocket's data folder.` });
    else if (out.running && this.now() - Math.max(j.updatedAt || j.startedAt || 0, beat) > STALE_MS) Object.assign(out, { running: false, phase: 'interrupted', error: interrupted(out, this.checkout) });
    return out;
  }
  // The checked-out commit, read from .git without running git (a route must not start a process per request).
  // Anything unexpected gives '' and begin() refuses; the script checks HEAD again with git before changing anything.
  head() {
    try {
      const git = path.join(this.checkout, '.git');
      const ref = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
      if (/^[0-9a-f]{40}$/.test(ref)) return ref;
      const name = /^ref: (refs\/heads\/[\w./-]+)$/.exec(ref)?.[1];
      if (!name || name.includes('..')) return '';
      try { const loose = fs.readFileSync(path.join(git, name), 'utf8').trim(); if (/^[0-9a-f]{40}$/.test(loose)) return loose; } catch {}
      const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + name));
      return /^[0-9a-f]{40}/.exec(packed || '')?.[0] || '';
    } catch { return ''; }
  }
  snapshot() {
    if (this.stopped && this.now() - this.stopped.at > STOPPED_MS) this.stopped = null;
    const p = this.pending;
    return { enabled: this.enabled, available: this.enabled && !this.reason(), reason: this.reason(), job: this.job(),
      pending: p ? { to: p.to, waitingFor: p.waitingFor, busy: p.busy, since: p.requestedAt } : null, stopped: this.stopped ? { ...this.stopped } : null };
  }
  // 1.180: an update asked for while a CLI upgrade or a reply is still running is kept here instead of refused, and starts
  // by itself when they have finished (advance). It lives in memory only: a daemon that restarts forgets it, and the row
  // offers the update again. cliJob is the id of the CLI upgrade started with it, when there is one.
  plan({ from, to, cliJob = null }) {
    if (!this.enabled) throw fail('Pocket Code updates are installed by whoever manages this server.');
    const why = this.reason(); if (why) throw fail(why);
    if (!version(from) || !version(to)) throw fail('No newer Pocket Code release was found. Check again.');
    if (this.job()?.running) throw fail('A Pocket Code update is already running.');
    if (this.pending) throw fail('A Pocket Code update is already waiting to start.');
    // What would stop the update when its turn comes stops it now, rather than after a wait.
    if (!/^[0-9a-f]{40}$/.test(this.head() || '')) throw fail('Could not read the installed checkout. Update it from the server.');
    this.stopped = null;
    this.pending = { from, to, cliJob: typeof cliJob === 'string' ? cliJob : null, requestedAt: this.now(), waitingFor: null, busy: 0, repliesSince: null };
    return this.snapshot();
  }
  cancel() { const had = !!this.pending; this.pending = null; return had; }
  // Called every few seconds by the daemon. cli is the CLI updater's job as it stands, checking whether a release check
  // runs, busy the replies a restart would cut short. Starts the update once nothing is in its way; while something is,
  // records what (waitingFor) so the sheet can say it. Returns true when it started the update.
  advance({ busy = 0, cli = null, checking = false } = {}) {
    const p = this.pending; if (!p) return false;
    const stop = error => { this.pending = null; this.stopped = { to: p.to, error, at: this.now() }; return false; };
    if (p.cliJob) {
      if (cli?.id !== p.cliJob) return stop(`The CLI upgrade this update was waiting for is gone, so Pocket Code was not updated. Update it again from here.`);
      if (cli.running) { p.waitingFor = 'cli'; p.busy = 0; return false; }
      if (cli.phase !== 'complete') return stop('The CLI upgrade did not finish, so Pocket Code was not updated. It stays on ' + p.from + '. Update it again when you are ready.');
    } else if (cli?.running || checking) { p.waitingFor = 'cli'; p.busy = 0; return false; }
    if (busy > 0) {
      p.repliesSince ??= this.now();
      if (this.now() - p.repliesSince > this.planWait) return stop(`Replies kept running for ${Math.round(this.planWait / 60000)} minutes, so Pocket Code was not updated. It stays on ${p.from}. Update it again when they finish.`);
      p.waitingFor = 'replies'; p.busy = busy; return false;
    }
    this.pending = null;
    try { this.begin({ from: p.from, to: p.to, busy: 0 }); return true; }
    catch (e) { return stop(e.status ? e.message : 'Could not start the update. Nothing was changed.'); }
  }
  // from/to come from the release check; busy is whatever would make a restart cut work short.
  begin({ from, to, head = this.head(), busy = 0, otherJob = false }) {
    if (!this.enabled) throw fail('Pocket Code updates are installed by whoever manages this server.');
    const why = this.reason(); if (why) throw fail(why);
    if (!version(from) || !version(to)) throw fail('No newer Pocket Code release was found. Check again.');
    if (!/^[0-9a-f]{40}$/.test(head || '')) throw fail('Could not read the installed checkout. Update it from the server.');
    if (this.job()?.running) throw fail('A Pocket Code update is already running.');
    if (otherJob) throw fail('A CLI update check or upgrade is running. Try again when it finishes.');
    if (busy > 0) throw fail('Replies are running. Update when they finish, so the restart does not cut them short.');
    const job = { id: randomUUID(), from, to, phase: 'queued', startedAt: this.now(), updatedAt: this.now() };
    this.pending = null; this.stopped = null; // an update that starts replaces one that was waiting
    write(this.file, job);
    // No Pocket secrets reach the script: the daemon's environment includes everything from .env.
    const env = { PATH: this.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: this.env.HOME || os.homedir(), LANG: 'C.UTF-8' };
    if (this.env.PM2_HOME) env.PM2_HOME = this.env.PM2_HOME;
    // 1.157.10: how many update backups to keep (default 2 in the script; 0 keeps every one). A number only.
    if (/^\d+$/.test(String(this.env.POCKET_UPDATE_BACKUPS ?? '').trim())) env.POCKET_UPDATE_BACKUPS = String(this.env.POCKET_UPDATE_BACKUPS).trim();
    const failed = () => { try { write(this.file, { ...job, phase: 'failed', updatedAt: this.now(), finishedAt: this.now(), error: 'Could not start the update. Nothing was changed.' }); } catch {} };
    // 1.124.4: the queued record is written first, so anything that throws after it (the log cannot be opened or written, the
    // fork fails) records the job as failed. It was left queued: the route said the update could not start while Settings
    // showed it preparing, and every further press was refused for 20 minutes. The log is closed on every path.
    let out;
    try {
      out = fs.openSync(this.log, 'a', 0o600);
      fs.writeSync(out, `\n=== ${new Date(this.now()).toISOString()} update ${from} -> ${to} (job ${job.id})\n`);
      // setsid -f forks once more, so the script is not the daemon's child: PM2 with treekill on would otherwise stop it
      // with the daemon it is restarting. (Pocket's ecosystem file turns treekill off; an install started another way may not.)
      const [bin, pre] = this.setsid ? ['setsid', ['-f', 'bash']] : ['bash', []];
      const child = this.spawner(bin, [...pre, this.script, this.checkout, to, head, String(this.env.pm_id), String(this.port), this.file, this.node, this.repo, from],
        { cwd: this.checkout, env, detached: true, stdio: ['ignore', out, out] });
      child.on?.('error', failed);
      child.unref?.();
    } catch (e) { failed(); throw e; } finally { if (out !== undefined) try { fs.closeSync(out); } catch {} }
    return this.snapshot();
  }
}

function write(file, data) {
  const tmp = file + '.tmp'; const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
