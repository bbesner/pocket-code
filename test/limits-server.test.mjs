// 1.183 against the real server.mjs: a conversation's process lands under the limits, a command that goes over is
// stopped while the conversation answers the next message from the same process, a Pocket restart keeps it there, and
// one that was already open when limits were turned on is brought in. The CLI is a small stand-in that runs the message
// as a shell command. Needs a systemd user manager (skipped without one, as in most CI containers).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { managerEnv } from '../limits.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const systemctl = (...args) => execFileSync('systemctl', ['--user', ...args], { env: managerEnv(), stdio: 'ignore', timeout: 5000 });
const manager = (() => { try { systemctl('show', '-p', 'Version'); return true; } catch { return false; } })();
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k) && k !== 'XDG_RUNTIME_DIR'));

const CLI = `#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path'; import readline from 'node:readline'; import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2), after = f => args[args.indexOf(f) + 1];
if (args.includes('--version')) { console.log('test-cli'); process.exit(0); }
if (!args.includes('--session-id') && !args.includes('--resume')) process.exit(0);
const id = after(args.includes('--resume') ? '--resume' : '--session-id'), root = process.env.POCKET_SESSION_ROOT, dir = path.join(root, 'w'), file = path.join(dir, id + '.jsonl');
fs.mkdirSync(dir, { recursive: true });
setInterval(() => { if (!fs.existsSync(root)) process.exit(0); }, 300).unref();
const add = o => fs.appendFileSync(file, JSON.stringify({ sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), ...o }) + '\\n'), out = o => console.log(JSON.stringify(o));
readline.createInterface({ input: process.stdin }).on('line', line => {
  const o = JSON.parse(line); if (o.type !== 'user') return;
  const text = o.message.content[0].text; add({ type: 'user', message: { role: 'user', content: text } });
  const r = spawnSync('bash', ['-c', text.split('RUN ').pop()], { encoding: 'utf8' });
  fs.appendFileSync(process.env.LIMITS_TEST_OUT, JSON.stringify({ id, pid: process.pid, out: r.stdout, told: args.includes('--append-system-prompt') ? after('--append-system-prompt') : '', env: Object.keys(process.env).filter(k => /^POCKET_LIMIT/.test(k)) }) + '\\n');
  const m = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Ran it.' }] } };
  out({ type: 'system', subtype: 'init', session_id: id }); add(m); out(m); out({ type: 'result', subtype: 'success', result: 'Ran it.', duration_ms: 1 });
});
`;

test('live server: limits hold a conversation, not Pocket, and survive a restart', { skip: !manager && 'needs a systemd user manager', timeout: 90_000 }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'limits-server-')));
  const p = n => path.join(dir, n), slice = `pocketcodetestserver${process.pid}.slice`, port = 19187;
  for (const d of ['home/work', 'home/pocket-uploads', 'sessions', 'data', 'documents']) fs.mkdirSync(p(d), { recursive: true });
  fs.writeFileSync(p('cli.mjs'), CLI, { mode: 0o755 });
  const secret = 'limits-server', exp = Date.now() + 3600_000, cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  let child = null, logs = '';
  const stop = async () => { if (!child) return; const gone = new Promise(r => child.once('exit', r)); child.kill('SIGKILL'); await gone; child = null; };
  t.after(async () => {
    await stop(); killStrays(p('data'));
    for (const a of ['stop', 'revert']) try { systemctl(a, slice); } catch { }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const until = async (fn, what, ms = 20_000) => { for (const t0 = Date.now(); ;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}: ${logs.slice(-2000)}`); await sleep(50); } };
  const boot = async on => {
    child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...cleanEnv(), HOME: p('home'), PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0',
      POCKET_SESSION_ROOT: p('sessions'), POCKET_DATA_DIR: p('data'), POCKET_DOCUMENTS_DIR: p('documents'), CLAUDE_BIN: p('cli.mjs'), LIMITS_TEST_OUT: p('out'),
      ...(on ? { POCKET_LIMITS: '1', POCKET_LIMIT_SLICE: slice, POCKET_LIMIT_CPUS: '2', POCKET_LIMIT_MEMORY_GB: '1', POCKET_LIMIT_SESSION_MEMORY_GB: '0.5' } : {}) } });
    child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
    await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { return false; } }, 'the server');
    if (on) await until(() => logs.includes('session limits on: 2 CPUs and 1 GB for all conversations, 0.5 GB for one'), 'the limits');
  };
  const post = async (url, body) => { const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }); const j = await r.json(); assert.ok(r.ok, `${url} ${r.status} ${JSON.stringify(j)}`); return j; };
  const ran = () => { try { return fs.readFileSync(p('out'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  const answer = async n => (await until(() => ran().length >= n ? ran() : null, `answer ${n}`))[n - 1];
  const say = (id, text) => post(`/session/${id}/message`, { text, approvalMode: 'full' });
  const group = pid => fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim();

  await boot(false);
  const early = (await post('/new', { provider: 'claude', cwd: p('home/work'), text: 'RUN echo hello', approvalMode: 'full' })).id;
  const first = await answer(1);
  assert.ok(!group(first.pid).includes(slice)); assert.doesNotMatch(first.told, /share limits/);
  await sleep(500); await stop(); await boot(true);
  await until(() => group(first.pid).includes('/' + slice + '/'), 'the open conversation to be brought in');

  // Twice the limit for one conversation, below the limit for all: only the command goes.
  const hog = `"${process.execPath}" -e 'const a=[];for(let i=0;i<50;i++)a.push(Buffer.alloc(16<<20,1))' 2>/dev/null; echo "command $?"`;
  const id = (await post('/new', { provider: 'claude', cwd: p('home/work'), text: 'RUN sleep 2; cat /proc/self/cgroup; ' + hog, approvalMode: 'full' })).id;
  const second = await answer(2);
  assert.match(second.out, new RegExp(`/${slice}/pocketcode-claude-${second.pid}-\\d+\\.scope\\ncommand 137\\n$`));
  assert.match(second.told, /2 CPUs and 1 GB of memory for all conversations together, 0\.5 GB for this one/);
  assert.deepEqual(second.env, [], 'the settings stay with the server');
  assert.ok(!group(child.pid).includes(slice), 'Pocket is not under the limits'); assert.doesNotMatch(logs, /WARNING: Pocket itself/);
  await sleep(500); await say(id, 'RUN echo again');
  const third = await answer(3);
  assert.deepEqual([third.pid, third.out], [second.pid, 'again\n'], 'the same process answers the next message');

  await sleep(500); await stop(); await boot(true);
  await sleep(500); await say(id, 'RUN cat /proc/self/cgroup');
  const fourth = await answer(4);
  assert.equal(fourth.pid, second.pid); assert.ok(fourth.out.includes('/' + slice + '/'));
  await say(early, 'RUN cat /proc/self/cgroup'); assert.ok((await answer(5)).out.includes('/' + slice + '/'));
  assert.doesNotMatch(logs, /limits not applied|not moved/);
});
