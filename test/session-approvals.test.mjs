import pkg from '../package.json' with { type: 'json' };
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import webpush from 'web-push';
import ece from 'http_ece';
import { SpecialistStore } from '../specialist.mjs';
import { proposeAgentChange, pendingAgentChanges, collectSessionApprovals } from '../session-approvals.mjs';
import { killStrays } from './stray-runners.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));

test('session-approvals unit: proposes changes and aggregates all pending kinds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-sa-unit-'));
  try {
    const store = new SpecialistStore(path.join(dir, 'specialists.json'), path.join(dir, 'agents'));
    const agent = store.create({ name: 'AuditBot', duty: 'SEO', instructions: 'Check search data', avatar: '🔍', approvalMode: 'full' });
    const prop = proposeAgentChange(store, {
      session: 'sess-1',
      agentId: agent.id,
      agentName: 'AuditBot',
      targetKind: 'profile',
      patch: { approvalMode: 'review' },
      changes: [{ field: 'approvalMode', label: 'Permissions', from: 'Full access', to: 'Review actions' }],
      summary: 'AuditBot: Permissions Full access -> Review actions',
    });
    assert.equal(pendingAgentChanges(store, 'sess-1').length, 1);
    assert.equal(pendingAgentChanges(store, 'sess-2').length, 0);

    const items = collectSessionApprovals({
      sessionId: 'sess-1',
      vault: { snapshot: () => ({ requests: [{ id: 'vr-1', session: 'sess-1', itemNames: ['api-key'], argv: ['curl', 'https://example.com'], action: 'run', expiresAt: new Date(Date.now() + 60000).toISOString() }] }) },
      docs: { pendingRequests: () => [{ id: 'dr-1', doc: 'd1', title: 'Report', session: 'sess-1', change: { to: 'link' }, expiresAt: new Date(Date.now() + 60000).toISOString() }] },
      jobStore: { pendingProposals: () => [{ id: 'jp-1', session: 'sess-1', fields: { name: 'nightly', workspace: '/tmp', engine: 'claude', access: 'ask', instruction: 'Run check' }, proposedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() }] },
      jobsOn: true,
      specialistStore: store,
      specialistsOn: true,
    });
    assert.deepEqual(items.map(i => i.kind), ['vault', 'document', 'jobkey', 'agent-change']);
    assert.equal(items[3].id, prop.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('service worker answers agentProposal push actions and never a job key', async () => {
  const swCode = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  const listeners = {};
  const fetches = [];
  const opened = [];
  const origin = 'https://pocket.test';
  const sandbox = {
    URL,
    console,
    self: {
      location: { origin },
      navigator: {},
      registration: {
        showNotification: async () => {},
        pushManager: { getSubscription: async () => null },
      },
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
    },
    clients: {
      matchAll: async () => [],
      openWindow: async u => { opened.push(u); },
    },
    fetch: async (url, init) => {
      fetches.push({ url, body: JSON.parse(init.body) });
      return { ok: !url.includes('fail'), status: url.includes('fail') ? 409 : 200 };
    },
  };
  vm.runInNewContext(swCode, sandbox);
  const click = async (data, action) => {
    let p;
    listeners.notificationclick({
      action,
      notification: { data, close() {} },
      waitUntil(x) { p = x; },
    });
    await p;
  };

  await click({ url: '/#/chat/s1', jobRequest: 'jp-1' }, 'allow');
  assert.equal(fetches.length, 0, 'a job key is not answered from a notification');
  assert.equal(opened.at(-1), origin + '/#/chat/s1');

  await click({ url: '/#/chat/s1', agentProposal: { kind: 'assignment', id: 'abcd1234', session: 's1' } }, 'allow');
  assert.equal(fetches.length, 0);
  assert.equal(opened.at(-1), origin + '/#/chat/s1');

  await click({ url: '/#/chat/s1', agentProposal: { kind: 'change', id: 'ac-1', session: 's1' } }, 'deny');
  assert.equal(fetches.at(-1).url, '/api/specialists/changes/ac-1/answer');
  assert.deepEqual(fetches.at(-1).body, { session: 's1', decision: 'deny' });

  await click({ url: '/#/chat/s2', agentProposal: { kind: 'change', id: 'fail-id', session: 's2' } }, 'allow');
  assert.equal(opened.at(-1), origin + '/#/chat/s2');
});

test('HTTP end-to-end: /api/changelog + inline agent assignment and change proposals + push', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-sa-e2e-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data'), docsDir = path.join(dir, 'docs'), callsFile = path.join(dir, 'calls');
  for (const d of [home, cwd, data, docsDir, path.join(dir, 'sessions')]) fs.mkdirSync(d, { recursive: true });

  // Local HTTPS push service that decrypts web-push payloads
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const device = createECDH('prime256v1'); device.generateKeys();
  const authSecret = randomBytes(16).toString('base64url'), gotPushes = [];
  const pushSrv = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { gotPushes.push(JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: 'aes128gcm', privateKey: device, authSecret }).toString('utf8'))); }
      catch (err) { gotPushes.push({ error: err.message }); }
      res.writeHead(201); res.end();
    });
  });
  await new Promise(r => pushSrv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => pushSrv.close(r)));
  const vapid = webpush.generateVAPIDKeys();
  const sub = { endpoint: `https://127.0.0.1:${pushSrv.address().port}/push/device`, keys: { p256dh: device.getPublicKey('base64url'), auth: authSecret } };
  fs.writeFileSync(path.join(data, 'push-subs.json'), JSON.stringify([sub]));

  const probe = http.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise(r => probe.close(r));

  const env = {
    ...cleanEnv(),
    HOME: home,
    PORT: String(port),
    POCKET_DATA_DIR: data,
    POCKET_DOCUMENTS_DIR: docsDir,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'),
    POCKET_TEST_CALLS: callsFile,
    POCKET_PASSWORD: 'test-password-123',
    POCKET_SECRET: 'test-secret-0123456789abcdef',
    POCKET_SPECIALISTS: '1',
    POCKET_CODEX: '0',
    POCKET_SKILLS: '0',
    POCKET_AUTO_TITLES: '0',
    POCKET_ALLOW_FULL_ACCESS: '1',
    POCKET_DEFAULT_APPROVAL_MODE: 'review',
    CLAUDE_BIN: path.join(ROOT, 'test/fake-claude.mjs'),
    POCKET_ENV_FILE: '',
    VAPID_PUBLIC: vapid.publicKey,
    VAPID_PRIVATE: vapid.privateKey,
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
  };
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  proc.stdout.on('data', d => { logs += d; });
  proc.stderr.on('data', d => { logs += d; });
  const exited = new Promise(r => proc.once('exit', r));
  t.after(async () => { proc.kill('SIGKILL'); await exited; killStrays(data); });
  // Removed after the server has stopped (hooks run in order): a failed delete skips the hooks after it, and the server left running hangs this file.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const req = async (p, { method = 'GET', body, headers = {}, cookie = '' } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, headers: r.headers, body: json, text };
  };
  const until = async (fn, ms = 10000, what = 'condition') => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; logs: ${logs.slice(-1500)}`);
      await sleep(50);
    }
  };

  await until(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } }, 15000, 'health');
  const login = await req('/api/login', { method: 'POST', body: { password: 'test-password-123' } });
  assert.equal(login.status, 200, logs);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const ownerHeaders = { origin: base };

  // Push subscription seeded in push-subs.json before startup

  // 1. /api/changelog
  const cl = await req('/api/changelog?limit=5', { cookie });
  assert.equal(cl.status, 200);
  assert.equal(cl.body.current, pkg.version);
  assert.equal(cl.body.releases[0].version, pkg.version);
  assert.equal(cl.body.releases.length,5);
  const history = await req('/api/changelog?history=all', { cookie });
  assert.equal(history.status,200);
  assert.equal(history.body.releases.length,cl.body.total);
  assert.ok(history.body.releases.slice(60).some(r=>r.version==='1.146.0'));

  // 2. Create a Full-access Pocket Agent
  const created = await req('/api/specialists', {
    method: 'POST', cookie, headers: ownerHeaders,
    body: { name: 'Supervisor', duty: 'Audit agents', instructions: 'Audit nightly', avatar: '🛡️', approvalMode: 'full' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const agentId = created.body.id;

  // 3. Start a Review-actions conversation that stays running so we have its runner token
  const started = await req('/api/new', {
    method: 'POST', cookie, headers: ownerHeaders,
    body: { text: 'inline approval test __HANG__', cwd, approvalMode: 'review' },
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const sid = started.body.id;

  const runnerToken = await until(() => {
    try {
      const rows = fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      return rows.find(c => c.id === sid)?.runnerToken || null;
    } catch { return null; }
  }, 10000, 'runnerToken');
  const cliToken = fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
  const agentHeaders = { authorization: 'Bearer ' + cliToken, 'x-pocket-runner': runnerToken };

  // 4. Direct update of Full-access agent from Review-actions chat is refused and points to propose-change
  const directUpdate = await req('/api/specialists/agent/update', {
    method: 'POST', headers: agentHeaders, body: { id: agentId, duty: 'Nightly audit' },
  });
  assert.equal(directUpdate.status, 403);
  assert.match(directUpdate.body.error, /propose-change/);

  // 5. Propose an agent assignment via prepare -> inline pending-approvals + push notification + inline approve
  const prep = await req('/api/specialists/agent/prepare', {
    method: 'POST', headers: agentHeaders,
    body: { assignments: [{ agent: agentId, task: 'Check nightly runs', repeat: 'once', next: new Date(Date.now() + 3600_000).toISOString() }] },
  });
  assert.equal(prep.status, 200, JSON.stringify(prep.body));
  const code = prep.body.proposal;

  const pending1 = await req(`/api/session/${encodeURIComponent(sid)}/pending-approvals`, { cookie });
  assert.equal(pending1.status, 200);
  assert.equal(pending1.body.items.length, 1);
  assert.equal(pending1.body.items[0].kind, 'agent-assignment');
  assert.equal(pending1.body.items[0].id, code);

  // Verify push notification for agent assignment
  const assignPush = await until(() => gotPushes.find(p => p.tag === 'agent-assign:' + code), 5000, 'assign push');
  assert.equal(assignPush.title, 'Review autonomous assignment');
  assert.equal(assignPush.url, '/#/chat/' + encodeURIComponent(sid));
  assert.equal(assignPush.agentProposal, undefined);
  assert.equal(assignPush.actions?.length || 0, 0);

  // Verify CLI token cannot approve its own proposal
  const cliApprove = await req(`/api/specialists/proposals/${encodeURIComponent(code)}/answer`, {
    method: 'POST', headers: agentHeaders, body: { session: sid, decision: 'allow' },
  });
  assert.equal(cliApprove.status, 401);

  // Owner approves inline -> assignment created and pending list clears
  const approvedAssign = await req(`/api/specialists/proposals/${encodeURIComponent(code)}/answer`, {
    method: 'POST', cookie, headers: ownerHeaders, body: { session: sid, decision: 'allow' },
  });
  assert.equal(approvedAssign.status, 200, JSON.stringify(approvedAssign.body));
  assert.equal(approvedAssign.body.status, 'allowed');

  const agentDetail = await req(`/api/specialists/${encodeURIComponent(agentId)}`, { cookie });
  assert.equal(agentDetail.body.assignments.length, 1);
  const assignmentId = agentDetail.body.assignments[0].id;

  // 6. Propose a profile change on the Full-access agent + an assignment change -> both show inline and push
  const profProp = await req('/api/specialists/agent/propose-change', {
    method: 'POST', headers: agentHeaders,
    body: { id: agentId, duty: 'Nightly fleet audit', approvalMode: 'review' },
  });
  assert.equal(profProp.status, 202, JSON.stringify(profProp.body));
  const profPropId = profProp.body.proposal.id;

  const asgProp = await req('/api/specialists/agent/propose-change', {
    method: 'POST', headers: agentHeaders,
    body: { id: agentId, assignment: assignmentId, approvalMode: 'review', paused: true },
  });
  assert.equal(asgProp.status, 202, JSON.stringify(asgProp.body));
  const asgPropId = asgProp.body.proposal.id;

  const pending2 = await req(`/api/session/${encodeURIComponent(sid)}/pending-approvals`, { cookie });
  assert.equal(pending2.body.items.length, 2);
  assert.deepEqual(pending2.body.items.map(i => i.kind), ['agent-change', 'agent-change']);

  // Verify session list surfaces pendingApprovals count
  const sessions = await req('/api/sessions', { cookie });
  const row = sessions.body.sessions.find(s => s.id === sid);
  assert.equal(row.pendingApprovals, 2);

  // Verify push notification for agent change
  const changePush = await until(() => gotPushes.find(p => p.tag === 'agent-change:' + profPropId), 5000, 'change push');
  assert.equal(changePush.title, 'Approve change to Supervisor?');
  assert.equal(changePush.url, '/#/chat/' + encodeURIComponent(sid));
  assert.deepEqual(changePush.agentProposal, { kind: 'change', id: profPropId, session: sid });
  assert.deepEqual(changePush.actions, [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }]);

  // Approve both inline
  const ans1 = await req(`/api/specialists/changes/${encodeURIComponent(profPropId)}/answer`, {
    method: 'POST', cookie, headers: ownerHeaders, body: { decision: 'allow' },
  });
  assert.equal(ans1.status, 200, JSON.stringify(ans1.body));
  const ans2 = await req(`/api/specialists/changes/${encodeURIComponent(asgPropId)}/answer`, {
    method: 'POST', cookie, headers: ownerHeaders, body: { decision: 'allow' },
  });
  assert.equal(ans2.status, 200, JSON.stringify(ans2.body));

  // Verify both changes landed on the agent
  const after = await req(`/api/specialists/${encodeURIComponent(agentId)}`, { cookie });
  assert.equal(after.body.profile.duty, 'Nightly fleet audit');
  assert.equal(after.body.profile.approvalMode, 'review');
  assert.equal(after.body.assignments[0].approvalMode, 'review');
  assert.equal(after.body.assignments[0].paused, true);

  // Stop the hanging turn
  await req(`/api/session/${encodeURIComponent(sid)}/stop`, { method: 'POST', cookie, headers: ownerHeaders, body: {} });
});

test('Antigravity and OpenRouter conversations can inspect agents and surface inline approval cards', { timeout: 120_000 }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-sa-engines-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data'), docsDir = path.join(dir, 'docs');
  const acpStore = path.join(dir, 'acp-store'), agyStore = path.join(dir, 'agy-store');
  for (const d of [home, cwd, data, docsDir, path.join(dir, 'sessions'), acpStore, agyStore]) fs.mkdirSync(d, { recursive: true });

  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const device = createECDH('prime256v1'); device.generateKeys();
  const authSecret = randomBytes(16).toString('base64url'), gotPushes = [];
  const pushSrv = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { gotPushes.push(JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: 'aes128gcm', privateKey: device, authSecret }).toString('utf8'))); }
      catch (err) { gotPushes.push({ error: err.message }); }
      res.writeHead(201); res.end();
    });
  });
  await new Promise(r => pushSrv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => pushSrv.close(r)));
  const vapid = webpush.generateVAPIDKeys();
  const sub = { endpoint: `https://127.0.0.1:${pushSrv.address().port}/push/device`, keys: { p256dh: device.getPublicKey('base64url'), auth: authSecret } };
  fs.writeFileSync(path.join(data, 'push-subs.json'), JSON.stringify([sub]));

  const probe = http.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise(r => probe.close(r));

  const env = {
    ...cleanEnv(),
    HOME: home,
    PORT: String(port),
    POCKET_DATA_DIR: data,
    POCKET_DOCUMENTS_DIR: docsDir,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'),
    POCKET_PASSWORD: 'test-password-123',
    POCKET_SECRET: 'test-secret-engines-0123456789',
    POCKET_SPECIALISTS: '1',
    POCKET_CODEX: '0',
    POCKET_SKILLS: '0',
    POCKET_AUTO_TITLES: '0',
    POCKET_ALLOW_FULL_ACCESS: '1',
    POCKET_DEFAULT_APPROVAL_MODE: 'review',
    CLAUDE_BIN: path.join(ROOT, 'test/fake-claude.mjs'),
    POCKET_ACP_ENABLE: '1',
    POCKET_ACP_CMD: process.execPath,
    POCKET_ACP_ARGS: path.join(ROOT, 'test/fake-acp.mjs'),
    POCKET_ACP_STORE: acpStore,
    FAKE_ACP_NO_ASK: '1',
    POCKET_AGY_ENABLE: '1',
    POCKET_AGY_CMD: path.join(ROOT, 'test/fake-agy.mjs'),
    FAKE_AGY_STORE: agyStore,
    POCKET_ENV_FILE: '',
    VAPID_PUBLIC: vapid.publicKey,
    VAPID_PRIVATE: vapid.privateKey,
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
  };
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  proc.stdout.on('data', d => { logs += d; });
  proc.stderr.on('data', d => { logs += d; });
  const exited = new Promise(r => proc.once('exit', r));
  t.after(async () => { proc.kill('SIGKILL'); await exited; killStrays(data); });
  // Removed after the server has stopped (hooks run in order): a failed delete skips the hooks after it, and the server left running hangs this file.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const req = async (p, { method = 'GET', body, headers = {}, cookie = '' } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, headers: r.headers, body: json, text };
  };
  const until = async (fn, ms = 15000, what = 'condition') => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; logs: ${logs.slice(-1500)}`);
      await sleep(50);
    }
  };
  const cli = (args, token, input = null) => new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts/pocket-agent.mjs'), ...args], {
      cwd, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, POCKET_DATA_DIR: data, POCKET_ENV_FILE: '', ...(token ? { POCKET_RUNNER_TOKEN: token } : {}) },
    });
    let out = '', err = '';
    c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
    if (input != null) c.stdin.end(input);
    c.on('exit', code => resolve({ code, out, err }));
  });

  await until(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } }, 15000, 'health');
  const login = await req('/api/login', { method: 'POST', body: { password: 'test-password-123' } });
  assert.equal(login.status, 200, logs);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const ownerHeaders = { origin: base };

  // Create a specialist with a Review-actions scheduled assignment
  const created = await req('/api/specialists', {
    method: 'POST', cookie, headers: ownerHeaders,
    body: { name: 'Supervisor', duty: 'Audit agents', instructions: 'Read-only nightly audit', avatar: '🔍', approvalMode: 'review' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const agentId = created.body.id;
  const asgRes = await req(`/api/specialists/${encodeURIComponent(agentId)}/assignments`, {
    method: 'POST', cookie, headers: ownerHeaders,
    body: { type: 'task', task: 'Run nightly audit', repeat: 'schedule', timeZone: 'America/New_York', next: new Date(Date.now() + 3600_000).toISOString(), cron: '0 18 * * *', approvalMode: 'review' },
  });
  assert.equal(asgRes.status, 201, JSON.stringify(asgRes.body));
  const asgId = asgRes.body.id;

  const readStoreToken = (storeDir, filePrefix) => {
    for (const f of fs.readdirSync(storeDir)) {
      if (!f.endsWith('.json') || (filePrefix && !f.startsWith(filePrefix))) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(storeDir, f), 'utf8'));
        if (j.runnerToken) return j;
      } catch {}
    }
    return null;
  };

  for (const cfg of [
    { name: 'antigravity', provider: 'antigravity', text: 'switch supervisor __HANG__ __NOASK__', store: agyStore, prefix: 'session-', targetMode: 'full', expectedLabel: 'Full access' },
    { name: 'openrouter', provider: 'acp', text: 'switch supervisor back __HANG__', store: acpStore, prefix: '', targetMode: 'review', expectedLabel: 'Review actions' },
  ]) {
    const started = await req('/api/new', {
      method: 'POST', cookie, headers: ownerHeaders,
      body: { provider: cfg.provider, text: cfg.text, cwd, approvalMode: 'review' },
    });
    assert.equal(started.status, 202, `${cfg.name} start: ${JSON.stringify(started.body)}`);
    const sid = started.body.id;

    const record = await until(() => readStoreToken(cfg.store, cfg.prefix), 15000, `${cfg.name} runnerToken`);
    const token = record.runnerToken;
    const seenInst = record.append || record.seen?.instructions || '';
    assert.match(seenInst, /propose-change/, `${cfg.name} receives pocket-agent inline-card instructions`);

    // Open SSE stream to confirm live approval event fires when propose-change runs
    const sseCtrl = new AbortController();
    let gotApprovalsEvent = false;
    const sseTask = (async () => {
      try {
        const r = await fetch(`${base}/api/session/${encodeURIComponent(sid)}/events`, { headers: { cookie }, signal: sseCtrl.signal });
        let buf = '';
        for await (const chunk of r.body) {
          buf += Buffer.from(chunk).toString();
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = block.split('\n').find(l => l.startsWith('data:'));
            if (!line) continue;
            try { if (JSON.parse(line.slice(5).trim()).type === 'approvals') gotApprovalsEvent = true; } catch {}
          }
        }
      } catch {}
    })();
    await sleep(150);

    // pocket-agent show lists assignments (including assignment IDs from other sessions)
    const showJson = await cli(['show', agentId, '--json'], token);
    assert.equal(showJson.code, 0, `${cfg.name} show --json: ${showJson.err}`);
    const shownAgent = JSON.parse(showJson.out);
    assert.ok(shownAgent.assignmentList.some(a => a.id === asgId), `${cfg.name} show --json includes assignmentList`);

    const showText = await cli(['show', agentId], token);
    assert.equal(showText.code, 0, `${cfg.name} show text: ${showText.err}`);
    assert.match(showText.out, new RegExp(asgId), `${cfg.name} show text lists assignment ID`);

    // Propose an assignment permission change via CLI -> inline approval card + SSE + push
    const propRes = await cli(['propose-change', agentId, '--assignment', asgId, '--access', cfg.targetMode, '--json'], token);
    assert.equal(propRes.code, 0, `${cfg.name} propose-change: ${propRes.err}`);
    const proposal = JSON.parse(propRes.out).proposal;

    await until(() => gotApprovalsEvent, 5000, `${cfg.name} live SSE approvals event`);
    sseCtrl.abort();
    await sseTask;

    const pending = await req(`/api/session/${encodeURIComponent(sid)}/pending-approvals`, { cookie });
    assert.equal(pending.status, 200);
    assert.equal(pending.body.items.length, 1, `${cfg.name} pending card count`);
    assert.equal(pending.body.items[0].kind, 'agent-change');
    assert.equal(pending.body.items[0].id, proposal.id);
    assert.equal(pending.body.items[0].changes[0].to, cfg.expectedLabel);

    const changePush = await until(() => gotPushes.find(p => p.tag === 'agent-change:' + proposal.id), 5000, `${cfg.name} change push`);
    assert.equal(changePush.url, '/#/chat/' + encodeURIComponent(sid));
    assert.deepEqual(changePush.actions, [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }]);

    // CLI token cannot approve its own proposal
    const cliToken = fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
    const selfApprove = await req(`/api/specialists/changes/${encodeURIComponent(proposal.id)}/answer`, {
      method: 'POST', headers: { authorization: 'Bearer ' + cliToken, 'x-pocket-runner': token }, body: { decision: 'allow' },
    });
    assert.equal(selfApprove.status, 401);

    // Owner approves inline -> assignment access updates
    const approved = await req(`/api/specialists/changes/${encodeURIComponent(proposal.id)}/answer`, {
      method: 'POST', cookie, headers: ownerHeaders, body: { decision: 'allow' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const detail = await req(`/api/specialists/${encodeURIComponent(agentId)}`, { cookie });
    assert.equal(detail.body.assignments.find(a => a.id === asgId).approvalMode, cfg.targetMode);

    // pocket-agent prepare also works and creates an inline agent-assignment card
    const prepRes = await cli(['prepare', '--file', '-'], token, JSON.stringify([
      { agent: agentId, task: `Follow-up from ${cfg.name}`, repeat: 'once', next: new Date(Date.now() + 7200_000).toISOString() },
    ]));
    assert.equal(prepRes.code, 0, `${cfg.name} prepare: ${prepRes.err}`);
    const prepCode = JSON.parse(prepRes.out).proposal;
    const pendingPrep = await req(`/api/session/${encodeURIComponent(sid)}/pending-approvals`, { cookie });
    assert.ok(pendingPrep.body.items.some(i => i.kind === 'agent-assignment' && i.id === prepCode), `${cfg.name} inline assignment card`);
    const declinePrep = await req(`/api/specialists/proposals/${encodeURIComponent(prepCode)}/answer`, {
      method: 'POST', cookie, headers: ownerHeaders, body: { session: sid, decision: 'deny' },
    });
    assert.equal(declinePrep.status, 200);

    await req(`/api/session/${encodeURIComponent(sid)}/stop`, { method: 'POST', cookie, headers: ownerHeaders, body: {} });
  }
});
