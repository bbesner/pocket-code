// 1.127.2: the app asks for the Projects list without the cards' histories (history=0) and reads one card's history
// when the card opens. Asked the old way, the list is what it was. The store, then the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { freePort } from './free-port.mjs';
import { ProjectStore } from '../projects.mjs';

const repo = path.resolve(import.meta.dirname, '..'), sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE)_/.test(k)));

test('the store leaves the history out when asked, and reads it for one card', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-hist-store-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = new ProjectStore(path.join(dir, 'projects.json'));
  const a = s.act({ action: 'track', name: 'Stock count' }); s.act({ action: 'note', project: a.id, text: 'First pass done' });
  const full = s.snapshot({ now: 1 }), lean = s.snapshot({ now: 1, history: false });
  assert.equal(full.projects[0].history.length, 2); assert.ok(!('historyCount' in full.projects[0]), 'the list asked the old way is unchanged');
  assert.ok(!('history' in lean.projects[0])); assert.equal(lean.projects[0].historyCount, 2);
  const { history, ...rest } = full.projects[0], { historyCount, ...leanRest } = lean.projects[0];
  assert.deepEqual(leanRest, rest, 'nothing else differs');
  assert.equal(s.get(a.id).history.length, 2, 'the stored card keeps its history');
  assert.deepEqual(s.historyOf(a.id), { project: a.id, revision: s.get(a.id).revision, updated: s.get(a.id).updated, history });
  for (const bad of ['nope', '', undefined, null, {}]) assert.throws(() => s.historyOf(bad), e => e.status === 404);
  assert.equal(s.act({ action: 'note', project: a.id, text: 'Second pass done' }).history.length, 3, 'a change still answers with the whole card');
});

test('GET /api/board?history=0 and GET /api/board/history', { timeout: 90_000 }, async t => {
  const PORT = await freePort();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-hist-'))), home = path.join(dir, 'home'), data = path.join(dir, 'data');
  for (const d of [path.join(home, 'work'), data, path.join(dir, 'sessions')]) fs.mkdirSync(d, { recursive: true });
  const secret = 'hist-' + PORT, exp = Date.now() + 3600_000, cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), HOME: home, PORT: String(PORT), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), POCKET_CODEX: '0', POCKET_INBOX_RUNNER: '0' } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  t.after(() => { try { child.kill('SIGKILL'); } catch { } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { } if (i > 200) throw new Error('server did not start: ' + logs); await sleep(30); }
  const get = (p, headers = {}) => fetch(`http://127.0.0.1:${PORT}/api${p}`, { headers: { cookie, ...headers } });
  const post = async (p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const bearer = { cookie: '', authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim() };

  // Off: the history read is refused like the list.
  const off = await get('/board/history?project=x'); assert.equal(off.status, 404); assert.equal((await off.json()).code, 'projects_off');
  assert.equal((await post('/settings', { projects: true })).status, 200);

  const a = (await post('/board/act', { action: 'track', name: 'Warehouse stock report', summary: 'Aisles 1-3 reconciled.' })).body.project;
  const b = (await post('/board/act', { action: 'track', name: 'Supplier import' })).body.project;
  for (let i = 0; i < 30; i++) assert.equal((await post('/board/act', { action: 'note', project: a.id, text: `Counted bay ${i + 1} of aisle 4 against the delivery note and the stock ledger` })).status, 200, logs);

  // Asked the old way (scripts, pocket-board, a page loaded before this release): every card with its history.
  const fullRes = await get('/board'), full = await fullRes.json();
  assert.equal(full.projects.find(p => p.id === a.id).history.length, 31); assert.ok(full.projects.every(p => Array.isArray(p.history) && !('historyCount' in p)));
  // Asked by the app: the same list without them.
  const leanRes = await get('/board?history=0'), lean = await leanRes.json();
  assert.ok(lean.projects.every(p => !('history' in p))); assert.deepEqual(lean.projects.map(p => [p.id, p.historyCount]).sort(), [[a.id, 31], [b.id, 1]].sort());
  const strip = s => ({ ...s, now: 0, projects: s.projects.map(({ history, historyCount, ...p }) => p) });
  assert.deepEqual(strip(lean), strip(full), 'nothing else differs');
  assert.ok(JSON.stringify(lean).length < JSON.stringify(full).length / 3, 'and it is a fraction of the size');
  // Each is its own answer with its own tag; both still answer 304 while unchanged.
  const leanTag = leanRes.headers.get('etag'), fullTag = fullRes.headers.get('etag'); assert.ok(leanTag && fullTag); assert.notEqual(leanTag, fullTag);
  assert.equal((await get('/board?history=0', { 'if-none-match': leanTag })).status, 304); assert.equal((await get('/board', { 'if-none-match': fullTag })).status, 304);
  assert.equal((await get('/board?history=0', { 'if-none-match': fullTag })).status, 200); assert.equal((await get('/board', { 'if-none-match': leanTag })).status, 200);
  // Any other value asks the old way.
  for (const q of ['history=1', 'history=', 'history=0&history=0']) assert.ok((await (await get('/board?' + q)).json()).projects.every(p => Array.isArray(p.history)), q);

  // One card's history, current to the card's revision.
  const hRes = await get('/board/history?project=' + a.id, { 'accept-encoding': 'gzip' }), h = await hRes.json();
  const card = full.projects.find(p => p.id === a.id);
  assert.deepEqual(h, { project: a.id, revision: card.revision, updated: card.updated, history: card.history });
  assert.equal(hRes.headers.get('cache-control'), 'private, no-store'); assert.equal(hRes.headers.get('content-encoding'), 'gzip', 'a long history is sent compressed');
  assert.equal((await get('/board/history?project=' + b.id, { 'accept-encoding': 'identity' })).headers.get('content-encoding'), null);
  assert.equal((await (await get('/board/history?project=' + b.id)).json()).history.length, 1);
  // Unknown, missing and misshapen project names are refused; so is a caller who is not signed in.
  for (const q of ['?project=nope', '', '?project=', '?project[]=' + a.id, '?project[id]=' + a.id]) { const r = await get('/board/history' + q); assert.equal(r.status, 404, q); assert.equal((await r.json()).error, 'That project does not exist.'); }
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/api/board/history?project=${a.id}`)).status, 401);
  // An agent's pocket-board token reads it, as it reads the list.
  assert.equal((await (await get('/board/history?project=' + a.id, bearer)).json()).history.length, 31);

  // A change moves the lean list (its count and revision) and the history read follows; the card in the answer carries its history.
  const noted = await post('/board/act', { action: 'note', project: b.id, text: 'Litware sent the corrected feed.' });
  assert.equal(noted.body.project.history.length, 2); assert.ok(!('historyCount' in noted.body.project));
  const after = await get('/board?history=0', { 'if-none-match': leanTag }); assert.equal(after.status, 200);
  const afterCard = (await after.json()).projects.find(p => p.id === b.id); assert.equal(afterCard.historyCount, 2);
  const h2 = await (await get('/board/history?project=' + b.id)).json();
  assert.equal(h2.revision, afterCard.revision); assert.equal(h2.updated, afterCard.updated); assert.equal(h2.history.at(-1).detail, 'Litware sent the corrected feed.');
  // A refused stale edit still answers with the whole current card.
  const stale = await post('/board/act', { action: 'update', project: b.id, summary: 'x', expected_revision: 1 });
  assert.equal(stale.status, 409); assert.equal(stale.body.project.history.length, 2);
});
