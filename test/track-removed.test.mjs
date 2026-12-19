// 1.172.1: Track emails I send (1.171.0) was removed. A server that starts where it was in use takes its settings out of
// the settings file and deletes its file of tracked emails, and none of its routes answer. Scratch folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('email tracking is gone: its settings and its file go at the start, and its routes do not answer', { timeout: 60_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-track-removed-')), data = path.join(dir, 'data'), port = await freePort();
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'pocket-settings.json'), JSON.stringify({ documents: true, track: true, trackBase: 'https://pocket.example', trackClean: true }));
  fs.writeFileSync(path.join(data, 'track.json'), JSON.stringify({ entries: [{ id: 'a', token: 'AbCdEfGhIjKlMnOpQrStUv', subject: 'Quote for the gate', to: [{ name: 'Dana', address: 'dana@client.example' }] }], events: [], seq: 0 }));
  fs.writeFileSync(path.join(data, 'track.json.tmp'), '{}');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: 's'.repeat(48), POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0',
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  t.after(async () => { child.kill('SIGKILL'); await sleep(100); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (i > 200) assert.fail('the server did not start: ' + out.slice(-800)); await sleep(100); }

  assert.equal(fs.existsSync(path.join(data, 'track.json')), false, 'the tracked emails are deleted');
  assert.equal(fs.existsSync(path.join(data, 'track.json.tmp')), false);
  const kept = JSON.parse(fs.readFileSync(path.join(data, 'pocket-settings.json'), 'utf8'));
  assert.equal(kept.documents, true, 'the other settings stay');
  for (const k of ['track', 'trackBase', 'trackClean']) assert.equal(k in kept, false, k);
  assert.match(out, /email tracking was removed in 1\.172\.1; track\.json is deleted/);

  // The picture's address, which anyone could call, is not there any more; neither are the browser's and the owner's routes.
  const pic = await fetch(base + '/o/AbCdEfGhIjKlMnOpQrStUv.gif');
  assert.notEqual(pic.status, 200);
  assert.doesNotMatch(pic.headers.get('content-type') || '', /image/);
  for (const [method, route] of [['POST', '/api/bridge/track'], ['POST', '/api/bridge/track-seen'], ['GET', '/api/bridge/track-status'], ['GET', '/api/bridge/track-events'], ['GET', '/api/tracked']]) {
    const r = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
    assert.ok([401, 403, 404].includes(r.status), route + ' ' + r.status);
    assert.doesNotMatch(await r.text(), /track_off|"items"/, route);
  }
  // and the page no longer loads its view
  const page = await (await fetch(base + '/')).text();
  assert.doesNotMatch(page, /tracked\.js/);
});
