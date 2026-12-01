// pocket-status: read-only loopback session status routes and CLI (scripts/pocket-status.mjs).
// Verified against real server.mjs + fake-claude.mjs: auth boundaries, running/waiting/finished
// reporting, secret-free approval summaries (no tool-arg details), and readable transcript tail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));

async function boot(t, port, env = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clistatus-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data');
  for (const d of [home, cwd, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), data]) fs.mkdirSync(d, { recursive: true });
  const secret = 'clistatus-' + port, exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: repo,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...cleanEnv(),
      HOME: home,
      PORT: String(port),
      POCKET_SKILLS: '0',
      POCKET_ENV_FILE: '',
      POCKET_AUTO_TITLES: '0',
      POCKET_PASSWORD: 'test-only',
      POCKET_SECRET: secret,
      POCKET_SESSION_ROOT: path.join(dir, 'sessions'),
      POCKET_DATA_DIR: data,
      POCKET_TEST_CALLS: path.join(dir, 'calls'),
      CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
      CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
      POCKET_RETRY_BUFFER_MS: '0',
      ...env,
    },
  });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => {
    try { child.kill('SIGKILL'); } catch { }
    await exited;
    killStrays(data);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { }
    if (i > 300) throw new Error('server did not start: ' + logs);
    await sleep(30);
  }
  const bearer = () => ({ authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim() });
  const call = async (p, { method = 'GET', body, headers = { cookie } } = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch { }
    return { status: r.status, body: j, text };
  };
  const until = async (fn, ms = 15000, what = 'condition') => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; log tail: ${logs.slice(-2500)}`);
      await sleep(50);
    }
  };
  const cli = args => new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(repo, 'scripts/pocket-status.mjs'), ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, POCKET_DATA_DIR: data, POCKET_ENV_FILE: '' },
    });
    let out = '', err = '';
    c.stdout.on('data', d => out += d);
    c.stderr.on('data', d => err += d);
    c.on('exit', code => resolve({ code, out, err }));
  });
  return { dir, home, cwd, data, cookie, bearer, call, until, cli };
}

test('CLI status auth, read-only guard, and error handling', { timeout: 60_000 }, async t => {
  const s = await boot(t, 19941);
  // No auth -> 401
  assert.equal((await s.call('/cli/sessions', { headers: {} })).status, 401);
  // Wrong bearer token -> 401
  assert.equal((await s.call('/cli/sessions', { headers: { authorization: 'Bearer ' + '0'.repeat(64) } })).status, 401);
  // Proxied header with valid token -> 401 (direct loopback only)
  assert.equal((await s.call('/cli/sessions', { headers: { ...s.bearer(), 'x-forwarded-for': '203.0.113.5' } })).status, 401);
  // Read-only: POST refused
  const postRes = await s.call('/cli/sessions', { method: 'POST', body: {}, headers: s.bearer() });
  assert.ok([404, 405].includes(postRes.status), `expected 404/405 for POST, got ${postRes.status}`);
  // Invalid id -> 400, missing valid id -> 404
  assert.equal((await s.call('/cli/session/not-valid!', { headers: s.bearer() })).status, 400);
  assert.equal((await s.call('/cli/session/00000000-0000-4000-8000-000000000099', { headers: s.bearer() })).status, 404);
  // Empty summary works
  const empty = await s.cli(['summary', '--json']);
  assert.equal(empty.code, 0, empty.err);
  const parsed = JSON.parse(empty.out);
  assert.equal(parsed.counts.running, 0);
  assert.equal(parsed.counts.waiting, 0);
  // 1.135.2: the summary says PAUSED only while Pause all is on. The route always sends the banner's settings in `pause`.
  assert.equal(parsed.pause.paused, null);
  const calm = await s.cli(['summary']);
  assert.equal(calm.code, 0, calm.err);
  assert.ok(!/paused/i.test(calm.out), `an install that is not paused must not report a pause: ${calm.out}`);
  assert.equal((await s.call('/pause', { method: 'POST', body: {} })).status, 200);
  const held = await s.cli(['summary']);
  assert.equal(held.code, 0, held.err);
  assert.ok(held.out.startsWith('PAUSED: Pocket Code is paused (own messages still run).'), held.out);
  assert.equal((await s.call('/resume', { method: 'POST', body: {} })).status, 200);
  const resumed = await s.cli(['summary']);
  assert.ok(!/paused/i.test(resumed.out), resumed.out);
});

test('CLI status reports active, pending approval (without secret details), and finished conversation tail', { timeout: 90_000 }, async t => {
  const s = await boot(t, 19942);
  // 1. Start a conversation that finishes cleanly (use repo as non-/tmp/ cwd so listSessions keeps finished rows)
  const doneStart = await s.call('/new', { method: 'POST', body: { provider: 'claude', cwd: repo, text: 'Check the warehouse printer status', approvalMode: 'full' } });
  assert.equal(doneStart.status, 202, JSON.stringify(doneStart.body));
  const doneId = doneStart.body.id;
  await s.until(async () => {
    const r = await s.call(`/cli/session/${encodeURIComponent(doneId)}`, { headers: s.bearer() });
    return r.status === 200 && !r.body.active && r.body.messages?.length >= 2 ? r.body : null;
  }, 15000, 'finished session readable');

  // 2. Start a conversation that hangs active
  const activeStart = await s.call('/new', { method: 'POST', body: { provider: 'claude', cwd: s.cwd, text: 'Long running audit __HANG__', approvalMode: 'full' } });
  assert.equal(activeStart.status, 202);
  const activeId = activeStart.body.id;

  // 3. Start a conversation that pauses for an approval with a sensitive command argument
  const approvalStart = await s.call('/new', { method: 'POST', body: { provider: 'claude', cwd: s.cwd, text: 'Run __APPROVAL__', approvalMode: 'review' } });
  assert.equal(approvalStart.status, 202);
  const approvalId = approvalStart.body.id;

  // 4. Start a conversation that pauses for a blocking question
  const questionStart = await s.call('/new', { method: 'POST', body: { provider: 'claude', cwd: s.cwd, text: 'Ask __QUESTION__', approvalMode: 'full' } });
  assert.equal(questionStart.status, 202);
  const questionId = questionStart.body.id;

  await s.until(async () => {
    const r = await s.call('/cli/sessions?filter=waiting', { headers: s.bearer() });
    const aRow = r.body?.sessions?.find(x => x.id === approvalId);
    const qRow = r.body?.sessions?.find(x => x.id === questionId);
    return aRow?.approvals?.length && qRow?.questions?.length ? { aRow, qRow } : null;
  }, 15000, 'pending approval and question visible in cli/sessions');

  // Verify summary CLI and JSON counts
  const sumRes = await s.cli(['summary', '--json']);
  assert.equal(sumRes.code, 0, sumRes.err);
  assert.ok(!sumRes.out.includes('fixture-only-secret'), 'approval tool argument secret must never leak into summary output');
  const sum = JSON.parse(sumRes.out);
  assert.equal(sum.counts.running, 3);
  assert.equal(sum.counts.waiting, 2);
  assert.equal(sum.counts.approvals, 1);
  assert.equal(sum.counts.questions, 1);

  // Verify approval summary omits `details` (tool arguments)
  const approvalRow = sum.sessions.find(x => x.id === approvalId);
  assert.ok(approvalRow);
  assert.equal(approvalRow.approvals.length, 1);
  assert.equal('details' in approvalRow.approvals[0], false, 'approval details must not be exposed by CLI status');
  assert.ok(approvalRow.approvals[0].title || approvalRow.approvals[0].kind);

  // Verify active + waiting text CLI output
  const activeCli = await s.cli(['active']);
  assert.equal(activeCli.code, 0, activeCli.err);
  assert.ok(activeCli.out.includes(activeId));

  const waitCli = await s.cli(['waiting']);
  assert.equal(waitCli.code, 0, waitCli.err);
  assert.ok(waitCli.out.includes(approvalId));
  assert.ok(waitCli.out.includes(questionId));
  assert.ok(waitCli.out.includes('Approval'));
  assert.ok(waitCli.out.includes('Which color?'));
  assert.ok(!waitCli.out.includes('fixture-only-secret'));

  // Verify query filter + show CLI on finished session
  const queryCli = await s.cli(['list', '--query', 'warehouse', '--json']);
  assert.equal(queryCli.code, 0, queryCli.err);
  const qData = JSON.parse(queryCli.out);
  assert.equal(qData.sessions.length, 1, `expected 1 match for warehouse, got ${JSON.stringify({ q: qData.sessions, all: sum.sessions.map(x => ({ id: x.id, title: x.title, cwd: x.cwd })) })}`);
  assert.equal(qData.sessions[0].id, doneId);

  const showCli = await s.cli(['show', doneId, '--messages', '4']);
  assert.equal(showCli.code, 0, showCli.err);
  assert.ok(showCli.out.includes('Check the warehouse printer status'));
  assert.ok(showCli.out.includes('Assistant'));

  const showApproval = await s.cli(['show', approvalId]);
  assert.equal(showApproval.code, 0, showApproval.err);
  assert.ok(showApproval.out.includes('Pending approval'));
  assert.ok(!showApproval.out.includes('fixture-only-secret'));

  // Cleanly stop active sessions
  await s.call(`/session/${encodeURIComponent(activeId)}/stop`, { method: 'POST', body: {} });
  await s.call(`/session/${encodeURIComponent(approvalId)}/stop`, { method: 'POST', body: {} });
  await s.call(`/session/${encodeURIComponent(questionId)}/stop`, { method: 'POST', body: {} });
});
