// Test helper (not a test file): the real server.mjs with the fake Claude Code, Codex and OpenRouter CLIs, Agents on, a
// short scheduler tick, a Codex list with an Astra model and a push service on this machine. For test/agent-backup.test.mjs
// and test/agent-backup-restart.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { createECDH, createHmac, randomBytes } from 'node:crypto';
import ece from 'http_ece';
import webpush from 'web-push';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

export const repo = path.resolve(import.meta.dirname, '..');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
export const efforts = (...list) => list.map(reasoningEffort => ({ reasoningEffort }));
export const ASTRA = { id: 'gpt-6-astra', displayName: 'GPT-6-Astra', supportedReasoningEfforts: efforts('low', 'medium', 'high') };
export const SOL = { id: 'gpt-6-sol', displayName: 'GPT-6-Sol', supportedReasoningEfforts: efforts('low', 'high') };
// The words a stored code must never be mixed with: what the fakes' engines say when they fail.
export const ENGINE_TEXT = /Internal server error|api_error|Codex fixture failure|hit your usage limit|AI usage limit|initialize refused/;

// A push service on this machine (as in test/checkback-routes.test.mjs): one subscribed device, every push decrypted.
async function pushService(t, dir) {
  const key = path.join(dir, 'push-key.pem'), cert = path.join(dir, 'push-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const device = createECDH('prime256v1'); device.generateKeys();
  const auth = randomBytes(16).toString('base64url'), got = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { got.push(JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: 'aes128gcm', privateKey: device, authSecret: auth }).toString('utf8'))); }
      catch (err) { got.push({ error: err.message }); }
      res.writeHead(201); res.end();
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.close(r); server.closeAllConnections(); }));
  const vapid = webpush.generateVAPIDKeys(), data = path.join(dir, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'push-subs.json'), JSON.stringify([{ endpoint: `https://127.0.0.1:${server.address().port}/push/device`, keys: { p256dh: device.getPublicKey('base64url'), auth } }]));
  return { got, env: { VAPID_PUBLIC: vapid.publicKey, VAPID_PRIVATE: vapid.privateKey, NODE_TLS_REJECT_UNAUTHORIZED: '0' } };
}

// on: the backup setting, by its preset (a saved setting wins). from: an earlier boot of this test to start again on (its
// folder, port and push service).
export async function boot(t, { on = true, env = {}, from = null, tries = 0 } = {}) {
  // The system's choice, so two copies of a test file can run at once. Another process can still take it before the server
  // listens; then a first boot starts again on another port, and a restart (its webhook addresses hold the port) on the same.
  const port = from?.port || await freePort();
  const dir = from?.dir || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentbackup-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data');
  const secret = 'agentbackup-' + path.basename(dir), exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  let live = null;
  if (!from) {
    for (const d of [home, cwd, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), data, path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
    // Hooks run in the order they are added: every server stops (each boot adds its own hook through `stops`), then the
    // fake CLIs, then the folder goes.
    t.after(async () => { for (const s of stops) await s(); killStrays(data); });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  }
  const stops = from?.stops || [];
  const push = from?.push || await pushService(t, dir);
  const opts = { on, env: { ...(from?.opts.env || {}), ...env } };
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'),
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
    POCKET_ACP_ENABLE: '1', POCKET_ACP_CMD: process.execPath, POCKET_ACP_ARGS: path.join(repo, 'test/fake-acp.mjs'), POCKET_ACP_STORE: path.join(dir, 'acp-store'), FAKE_ACP_NO_ASK: '1',
    POCKET_SPECIALISTS: '1', POCKET_SPECIALIST_TICK_MS: '200', POCKET_AUTOMATION_TICK_MS: '300', POCKET_JOB_SETTLE_BOOT_MS: '600', POCKET_RETRY_BUFFER_MS: '0',
    FAKE_CODEX_MODELS: JSON.stringify([ASTRA, SOL]), FAKE_CODEX_INIT_FAIL: path.join(dir, 'codex-init-fail'), FAKE_CLAUDE_HANG_FILE: path.join(dir, 'hang'), FAKE_CODEX_HOLD_LIMITS: path.join(dir, 'hold-limits'),
    FAKE_CODEX_HOLD_START: path.join(dir, 'hold-start'), FAKE_CODEX_HOLD_MODELS: path.join(dir, 'hold-models'),
    POCKET_TEST_BACKUP_STOP: path.join(dir, 'stop-at'), // while this file exists, the server dies at the step it names
    ...(on ? { POCKET_AUTOMATION_AGENT_BACKUP: '1' } : {}), ...push.env, ...opts.env,
  } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const exited = new Promise(r => child.once('exit', r));
  const stop = async () => { try { child.kill('SIGKILL'); } catch { } await exited; };
  stops.push(stop);
  child.once('exit', () => { live = false; });
  for (let i = 0; ; i++) {
    try { if (logs.includes('listening on 127.0.0.1:' + port) && (await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { }
    if (live === false && logs.includes('EADDRINUSE') && tries < 5) { await sleep(500); return boot(t, { on, env, from: { dir, port: from?.port, stops, push, opts }, tries: tries + 1 }); }
    if (i > 400 || live === false) throw new Error('server did not start: ' + logs.slice(-3000));
    await sleep(30);
  }
  const call = async (p, body, headers = { cookie }) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { }
    return { status: r.status, body: j };
  };
  const ok = async (p, body, headers) => { const r = await call(p, body, headers); assert.ok(r.status < 300, `${p}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const bearer = () => ({ authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim() });
  const until = async (fn, what = 'condition', ms = 20_000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; runs: ${JSON.stringify(runs())}; log tail: ${logs.slice(-2500)}`); await sleep(40); } };
  const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const json = (f, dflt) => { try { return JSON.parse(fs.readFileSync(path.join(data, f), 'utf8')); } catch { return dflt; } };
  const runs = () => json('job-keys.json', { runs: [] }).runs;
  const claudeCalls = () => lines(path.join(dir, 'calls')), codexCalls = () => lines(path.join(dir, 'calls.codex'));
  // ---------- agents and assignments ----------
  let names = 0;
  const agent = async (profile = {}) => (await ok('/specialists', { name: `Test agent ${port}-${stops.length}-${++names}`, avatar: '🧪', duty: 'Fixture checks', instructions: 'Follow the fixture rules.', engine: 'claude', ...profile })).id;
  const assign = (agentId, body = {}) => ok(`/specialists/${agentId}/assignments`, { task: 'Fixture task', repeat: 'webhook', ...body });
  const act = (agentId, id, body) => call(`/specialists/${agentId}/assignments/${id}`, body);
  const hook = async (a, data = { id: 'event-1' }) => { const r = await fetch(a.hook.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }); assert.equal(r.status, 202, await r.text()); };
  const view = async (agentId, id) => (await ok(`/specialists/${agentId}`)).assignments.find(a => a.id === id);
  const runsOf = id => runs().filter(r => r.keyId.endsWith(':' + id));
  const callsOf = id => [...claudeCalls().map(c => ({ ...c, engine: 'claude' })), ...codexCalls().map(c => ({ ...c, engine: 'codex' }))].filter(c => c.text.includes('Assignment ' + id));
  // Every run of the event has ended, nothing is still to do, and the follow-ups and closing steps are done. However it ended,
  // the task's text is gone from the store by then (T44), and no run holds an engine's words (T45).
  const settled = async (id, n, what) => {
    const all = await until(() => {
      const list = runsOf(id);
      return list.length >= n && list.every(r => ['done', 'failed'].includes(r.status) && !r.pendingAfter && !r.noticeDue && !r.afterRecovery && r.backup?.state !== 'pending') ? list : null;
    }, what || `${n} settled run(s) of ${id}`);
    for (const r of all) { assert.ok(!('brief' in r), JSON.stringify(r)); assert.doesNotMatch(JSON.stringify(r), ENGINE_TEXT); }
    return all;
  };
  const agentPushes = () => push.got.filter(p => String(p.tag || '').startsWith('specialist:'));
  const audit = () => lines(path.join(data, 'automation-audit.jsonl'));
  const settings = (group, values) => ok('/automation/settings', { group, values });
  const session = id => call('/session/' + encodeURIComponent(id)).then(r => r.body);
  const ticks = n => sleep(n * 200);
  return { dir, data, home, cwd, port, stops, push, opts, call, ok, bearer, until, lines, json, runs, runsOf, callsOf, claudeCalls, codexCalls, agent, assign, act, hook, view, settled, agentPushes, audit, settings, session, ticks,
    stop, exited, logs: () => logs, restart: async (over = {}) => { await stop(); return boot(t, { on, ...over, from: { dir, port, stops, push, opts } }); } };
}
