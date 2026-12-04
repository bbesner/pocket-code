// Files, Clean up: the app on the real server. public/documents.js runs against the real server.mjs on temp data. It follows
// the owner: a library where a newer version folds the older ones under it (the Older versions chip shows them, the top
// file counts them), a working file carries its mark, and Clean up lists what could go by reason, every reason ticked,
// with the shared file a reason fits in a group of its own, not ticked, and nothing listed that no reason fits. The Clean
// up button counts what there is to look at. A row unticked stays; Move to the trash moves only the ticked files; the
// stack closes over what went. Then the shared file: ticked, asked about by name, unshared and moved, its address gone. At 390 and 1280. Screenshots go to
// POCKET_CLEANUP_SHOTS when it is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'files-cleanup-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_CLEANUP_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'files-cleanup-live-secret', port = 19083, base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const S = '11111111-1111-4111-8111-111111111111';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
const H = { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie, origin: base };
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); assert.ok(r.ok, `${p}: ${r.status} ${JSON.stringify(j)}`); return j; };
// A file as an upload from the conversation, then its title and marks. Times are kept to the second, so each waits one out.
const keep = async (name, title, { size = 2000, ...marks } = {}) => {
  await sleep(1050);
  const r = await fetch(base + '/api/documents', { method: 'POST', headers: { cookie: H.cookie, 'x-filename': name, 'x-session': S, 'content-type': 'application/octet-stream' }, body: Buffer.alloc(size, 'a') });
  const d = await r.json(); assert.ok(r.ok, JSON.stringify(d));
  return post('/api/documents/' + d.id, { title, ...marks });
};
const library = async () => (await (await fetch(base + '/api/documents', { headers: H })).json());
let browser = null;
try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  await post('/api/settings', { documents: true });
  const test = await keep('demo-test.mp4', 'Demo: avatar test', { size: 9000 });
  const first = await keep('demo.mp4', 'Demo', { size: 30000, replaces: test.id });
  const clean = await keep('demo-clean.mp4', 'Demo, clean voice', { size: 30000, replaces: first.id });
  const stills = await keep('stills.jpg', 'Demo: scene stills', { working: true, size: 3000 });
  const music = await keep('demo-music.mp4', 'Demo, with music', { size: 31000 });
  const v3 = await keep('promo-v3.mp4', 'Promo v3 (voice blends)', { visibility: 'public', size: 40000 });
  const v4 = await keep('promo-v4.mp4', 'Promo v4 (longer script)', { size: 60000 });
  const v5 = await keep('promo-v5.mp4', 'Promo v5 (one voice)', { size: 60000 });
  const notes = await keep('notes.md', 'Call notes');
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const open = async (name, width, height) => {
    const page = await browser.newPage(); await page.setViewport({ width, height });
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.goto(base + '/#/documents', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#doc-cleanup', { timeout: 20000 });
    return page;
  };
  const rows = page => page.$$eval('#documents-main .document-group:not(.doc-trash) [data-item]', n => n.map(x => x.dataset.item));
  const sheet = page => page.evaluate(() => ({
    groups: [...document.querySelectorAll('.cleanup-group')].map(g => ({ reason: g.querySelector('[data-clean-group]').dataset.cleanGroup, all: g.querySelector('[data-clean-group]').checked, files: [...g.querySelectorAll('[data-clean]')].map(b => [b.dataset.clean, b.checked]) })),
    held: document.querySelector('.cleanup-held')?.textContent || '', count: document.querySelector('.cleanup-sheet .doc-selectcount').textContent, go: document.querySelector('#cleanup-go').textContent.trim(), off: document.querySelector('#cleanup-go').disabled,
  }));
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

  // The phone: the library folds the two older versions, and the sheet lists what the store says could go.
  const phone = await open('phone', 390, 800);
  let shown = await rows(phone);
  assert.equal(shown.length, 7, 'nine files, two folded under the newest version');
  assert.ok(!shown.includes(test.id) && !shown.includes(first.id) && shown.includes(clean.id));
  assert.match(await phone.$eval(`[data-item="${clean.id}"]`, n => n.textContent), /2 older versions/);
  assert.match(await phone.$eval(`[data-item="${stills.id}"]`, n => n.textContent), /working file/);
  assert.equal(await phone.$eval('#doc-older', n => n.textContent.replace(/\s+/g, ' ').trim()), 'Older versions 2');
  await phone.click('#doc-older'); await phone.waitForSelector(`[data-item="${test.id}"]`);
  assert.equal((await rows(phone)).length, 9); assert.match(await phone.$eval(`[data-item="${first.id}"]`, n => n.textContent), /older version/);
  await phone.click('#doc-older'); await phone.waitForFunction(id => !document.querySelector(`#documents-main [data-item="${id}"]`), {}, test.id);
  await shot(phone, 'phone-library');
  assert.equal(await phone.$eval('#doc-cleanup .chip-count', n => n.textContent), '5', 'four private files and the shared one');
  assert.equal(await phone.$eval('#doc-cleanup', n => n.getAttribute('aria-label')), 'Clean up: 5 files look finished with, 1 of them shared', 'the number is named for a screen reader');
  await phone.click('#doc-cleanup'); await phone.waitForSelector('.cleanup-row');
  let s = await sheet(phone);
  assert.deepEqual(s.groups.map(g => g.reason), ['replaced', 'version', 'working', 'shared']);
  assert.deepEqual(s.groups.map(g => g.files.map(f => f[0]).sort()), [[test.id, first.id].sort(), [v4.id], [stills.id], [v3.id]], 'only what a reason fits: not the newest of each or the file with no version');
  assert.ok(s.groups.slice(0, 3).every(g => g.all && g.files.every(f => f[1])), 'every reason starts ticked');
  assert.deepEqual([s.groups[3].all, s.groups[3].files[0][1]], [false, false], 'a shared file is never ticked for the owner');
  assert.match(await phone.$eval(`[data-clean="${v3.id}"]`, n => n.closest('.cleanup-row').textContent), /Public · An older version by its title \(Promo v5 \(one voice\)\)/);
  assert.match(s.count, /^4 files ticked · /); assert.equal(s.go, 'Move 4 to the trash'); assert.equal(s.off, false);
  assert.equal(await phone.$eval('#cleanup-go', n => n.classList.contains('doc-danger')), false, 'the trash can be undone: the button is plain');
  assert.ok(await phone.$$eval('.cleanup-group h3 label', n => n.every(x => x.getBoundingClientRect().height >= 44)), 'a group\'s checkbox is a 44px target');
  await sleep(300); await shot(phone, 'phone-sheet'); // past the sheet's rise
  // The bar stays in view at the foot of a list longer than the screen.
  const bar = await phone.$eval('#cleanup-go', n => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }); assert.ok(bar, 'Move to the trash is on screen');
  await phone.keyboard.press('Escape'); await phone.waitForFunction(() => !document.querySelector('.cleanup-sheet'));
  assert.equal((await library()).documents.length, 9, 'looking removes nothing');
  await phone.close();

  // The desktop: a whole group unticked and ticked again, one row kept, then the rest moves to the trash.
  const desk = await open('desk', 1280, 900);
  await desk.click('#doc-cleanup'); await desk.waitForSelector('.cleanup-row');
  await desk.click('[data-clean-group="replaced"]'); s = await sheet(desk);
  assert.deepEqual(s.groups[0].files.map(f => f[1]), [false, false]); assert.match(s.count, /^2 files ticked/);
  await desk.click('[data-clean-group="replaced"]'); await desk.click(`[data-clean="${first.id}"]`); s = await sheet(desk);
  assert.equal(s.groups[0].all, false); assert.equal(s.go, 'Move 3 to the trash');
  assert.equal(await desk.$eval('[data-clean-group="replaced"]', n => n.indeterminate), true);
  await shot(desk, 'desk-sheet');
  // "Not opened in": nothing here is three days old, so the choice adds no group and keeps what was unticked.
  await desk.select('#cleanup-days', '3'); await sleep(400); s = await sheet(desk);
  assert.deepEqual(s.groups.map(g => g.reason), ['replaced', 'version', 'working', 'shared']); assert.equal(s.go, 'Move 3 to the trash');
  await desk.click('#cleanup-go'); await desk.waitForFunction(() => !document.querySelector('.cleanup-sheet'));
  await desk.waitForFunction(id => !document.querySelector(`#documents-main .document-group:not(.doc-trash) [data-item="${id}"]`), {}, v4.id);
  const after = await library();
  assert.deepEqual(after.documents.map(d => d.id).sort(), [first.id, clean.id, music.id, v3.id, v5.id, notes.id].sort(), 'the unticked file stays, with everything no reason fitted');
  assert.deepEqual(after.trash.map(d => d.id).sort(), [test.id, v4.id, stills.id].sort());
  assert.equal(after.documents.find(d => d.id === clean.id).older, 1); assert.equal(after.documents.find(d => d.id === v3.id).visibility, 'public', 'the shared file was not touched');
  shown = await rows(desk); assert.equal(shown.length, 5); assert.match(await desk.$eval(`[data-item="${clean.id}"]`, n => n.textContent), /1 older version/);
  await shot(desk, 'desk-after');
  // The shared file: the button still counts it and the file kept before; ticking it changes what the button says, and
  // the owner is asked once more, by name, before its sharing ends.
  assert.equal((await fetch(base + '/files/promo-v3.mp4')).status, 200);
  await desk.waitForFunction(() => document.querySelector('#doc-cleanup .chip-count')?.textContent === '2');
  await desk.click('#doc-cleanup'); await desk.waitForSelector('.cleanup-row');
  await desk.click(`[data-clean="${first.id}"]`); await desk.click(`[data-clean="${v3.id}"]`); s = await sheet(desk);
  assert.equal(s.go, 'Unshare 1 and move 1 to the trash'); assert.match(s.count, /^1 file ticked · .* · 1 shared$/);
  assert.equal(await desk.$eval('#cleanup-go', n => n.classList.contains('doc-danger')), true, 'ending a link cannot be undone: the button says so in its colour too');
  await shot(desk, 'desk-shared');
  await desk.click('#cleanup-go'); await desk.waitForFunction(() => /Unshare and remove 1 file\?/.test(document.querySelector('.sheet h2')?.textContent || ''));
  assert.match(await desk.$eval('.sheet .sheet-help', n => n.textContent), /Promo v3 \(voice blends\)\. Its link stops working at once and cannot be brought back/);
  assert.equal((await library()).documents.find(d => d.id === v3.id).visibility, 'public', 'nothing happens until the owner says');
  await desk.click('.sheet [data-yes]'); await desk.waitForFunction(id => !document.querySelector(`#documents-main .document-group:not(.doc-trash) [data-item="${id}"]`), {}, v3.id);
  const end = await library();
  assert.equal(end.trash.find(d => d.id === v3.id).visibility, 'private'); assert.equal((await fetch(base + '/files/promo-v3.mp4')).status, 404, 'its public address is gone');
  assert.ok(end.documents.some(d => d.id === first.id), 'the file left unticked is still there'); assert.deepEqual(end.cleanup, { count: 1, shared: 0 });
  await desk.close();
  assert.deepEqual(errors, [], 'no page errors');
  console.log('files-cleanup-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
