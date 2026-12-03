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
  assert.equal(fetches.at(-1).url, '/api/specialists/proposals/abcd1234/answer');
  assert.deepEqual(fetches.at(-1).body, { session: 's1', decision: 'allow' });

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
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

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
  t.after(async () => { proc.kill('SIGKILL'); await new Promise(r => proc.once('exit', r)); });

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
  const code = prep.body.reply.split(' ').at(-1);

  const pending1 = await req(`/api/session/${encodeURIComponent(sid)}/pending-approvals`, { cookie });
  assert.equal(pending1.status, 200);
  assert.equal(pending1.body.items.length, 1);
  assert.equal(pending1.body.items[0].kind, 'agent-assignment');
  assert.equal(pending1.body.items[0].id, code);

  // Verify push notification for agent assignment
  const assignPush = await until(() => gotPushes.find(p => p.tag === 'agent-assign:' + code), 5000, 'assign push');
  assert.equal(assignPush.title, 'Approve assignment for Supervisor?');
  assert.equal(assignPush.url, '/#/chat/' + encodeURIComponent(sid));
  assert.deepEqual(assignPush.agentProposal, { kind: 'assignment', id: code, session: sid });
  assert.deepEqual(assignPush.actions, [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }]);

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
