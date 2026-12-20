// What the Pause all tests share (test/pause-routes.test.mjs and test/pause-routes-2.test.mjs): the real server.mjs on a
// temp folder with the fake Claude Code, Codex and OpenRouter CLIs, and a push service on this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { createHmac, createECDH, randomBytes } from 'node:crypto';
import webpush from 'web-push';
import ece from 'http_ece';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE)_/.test(k)));

// One server on `dir` (a fresh temp dir unless given, so a second boot is a restart on the same data).
export async function boot(t, port, { dir = null, env = {} } = {}) {
  dir = dir || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pause-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data');
  for (const d of [home, cwd, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions')]) fs.mkdirSync(d, { recursive: true });
  // One secret per data folder: a restart keeps it, as a real one does. Since 1.118 the password mark in auth-state.json is
  // keyed by POCKET_SECRET, so a restart with another secret reads as a new password and starts a new sign-in generation.
  const secret = 'pause-' + path.basename(dir), exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_TEST_CALLS: path.join(dir, 'calls'),
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
    POCKET_ACP_ENABLE: '1', POCKET_ACP_CMD: process.execPath, POCKET_ACP_ARGS: path.join(repo, 'test/fake-acp.mjs'), POCKET_ACP_STORE: path.join(dir, 'acp-store'),
    POCKET_RETRY_BUFFER_MS: '0', POCKET_COORD_SWEEP_MS: '200', ...env,
  } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const exited = new Promise(r => child.once('exit', r));
  const stop = async () => { try { child.kill('SIGKILL'); } catch { } await exited; };
  t.after(stop);
  t.after(async () => { await exited; killStrays(data); }); // after the server is dead; a restart on this dir leaves its runners to the final teardown
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }
  const call = async (p, body, headers = { cookie }, method) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j };
  };
  const e = id => encodeURIComponent(id);
  const until = async (fn, ms = 15000, what = 'condition') => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; log tail: ${logs.slice(-1500)}`); await sleep(60); } };
  const start = async (engine, text, extra = {}) => { const r = await call('/new', { provider: engine, cwd, text, approvalMode: 'full', ...extra }); assert.equal(r.status, 202, `${engine} start: ${JSON.stringify(r.body)}`); return r.body.id; };
  const session = id => call('/session/' + e(id)).then(r => r.body);
  const running = id => until(async () => { const b = await session(id); return b?.state?.kind === 'running' ? b : null; }, 15000, `${id} to run`);
  const idle = id => until(async () => { const b = await session(id); return b && !b.active && b.state?.kind !== 'running' ? b : null; }, 15000, `${id} to end`);
  const claudeCalls = () => { try { return fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const audit = () => { try { return fs.readFileSync(path.join(data, 'automation-audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const bearer = () => ({ authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim() });
  // What each engine's fake was asked (every prompt's text), and the per-conversation records Pocket keeps.
  const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const prompts = engine => engine === 'claude' ? claudeCalls().map(c => c.text)
    : engine === 'codex' ? lines(path.join(dir, 'calls.codex')).map(c => c.text)
      : (() => { try { return fs.readdirSync(path.join(dir, 'acp-store')).flatMap(f => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'acp-store', f), 'utf8')).prompts || []; } catch { return []; } }); } catch { return []; } })();
  const smeta = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'session-meta.json'), 'utf8')); } catch { return {}; } };
  const queue = id => call(`/session/${e(id)}/queue`).then(r => r.body);
  return { dir, data, cwd, cookie, call, e, until, start, session, running, idle, claudeCalls, prompts, smeta, queue, lines, audit, bearer, stop, logs: () => logs };
}
export const tmpDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pause-')));
// A push service on this machine, so a test can read what each push said. web-push speaks only HTTPS, so it serves a
// throwaway self-signed certificate (the server under test runs with NODE_TLS_REJECT_UNAUTHORIZED=0), and every push is
// decrypted with the one subscribed device's keys. seed() writes that device into a data folder before the server boots.
export async function pushService(t) {
  const dir = tmpDir(), key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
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
  t.after(() => new Promise(r => server.close(r)));
  const vapid = webpush.generateVAPIDKeys();
  return {
    env: { VAPID_PUBLIC: vapid.publicKey, VAPID_PRIVATE: vapid.privateKey, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    seed: data => { fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, 'push-subs.json'), JSON.stringify([{ endpoint: `https://127.0.0.1:${server.address().port}/push/device`, keys: { p256dh: device.getPublicKey('base64url'), auth } }])); },
    for: id => got.filter(m => m.tag === id).map(m => m.body),
    all: got,
  };
}
// The owner-only controls refuse a request that carries the valid cookie but is not same-site JSON: a form post
// (text/plain) and a cross-site fetch both get 403, whatever the route would have done.
export async function ownerControlRefuses(s, port) {
  for (const [p, body] of [['/pause', {}], ['/resume', {}], ['/automation/settings', { group: 'limits', values: { dailyReplies: 3 } }]]) {
    const plain = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'text/plain' }, body: JSON.stringify(body) });
    assert.equal(plain.status, 403, `${p}: text/plain with the cookie`);
    const cross = await s.call(p, body, { cookie: s.cookie, 'sec-fetch-site': 'cross-site' });
    assert.equal(cross.status, 403, `${p}: cross-site with the cookie`);
    assert.deepEqual(cross.body, { error: 'Open this control from Pocket Code.' });
  }
}

// A server with one subscribed device on a local push service (pushService above).
export async function bootWithPush(t, port, env = {}) {
  const push = await pushService(t), dir = tmpDir();
  push.seed(path.join(dir, 'data'));
  return { push, s: await boot(t, port, { dir, env: { ...push.env, ...env } }) };
}
export const RETRIED = /interrupted by an API rate limit/;
