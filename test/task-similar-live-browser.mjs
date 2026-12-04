// 1.155: New task does not add a second task for something already open. public/tasks.js runs against the real
// server.mjs on temp data. Adding a task that says what an open one says keeps the sheet open: a note names the open
// task, the task itself is a button that opens it, and the submit button becomes Add anyway. The keyboard lands on the
// open task, not on Add anyway. Changing the words takes the note away and asks again. From a conversation, the check
// comes before the summary is written, so nothing is spent on a task that is already there. At 390 and 1280.
// Screenshots go to POCKET_SIMILAR_SHOTS when it is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-similar-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_SIMILAR_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'task-similar-live-secret', port = 19086, base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
let browser = null;
const owner = async (p, body) => { const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const openTasks = async () => (await owner('/tasks')).tasks.filter(t => !t.done);
const NOTE = 'An open task already says this. Open it to update it, or add yours anyway.', NOTES = 'Open tasks already say this. Open one to update it, or add yours anyway.';
try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  assert.equal((await owner('/settings', { tasks: true })).tasks, true);
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
  const state = page => page.evaluate(() => {
    const f = document.querySelector('.sheet .task-form'); if (!f) return null;
    const note = f.querySelector('[data-similar]'), rows = [...f.querySelectorAll('[data-similar-open]')];
    return { note: note.hidden ? null : note.textContent, rows: rows.map(r => r.firstElementChild.nextElementSibling.firstChild.textContent), heights: rows.map(r => Math.round(r.getBoundingClientRect().height)),
      button: f.querySelector('.primary').textContent, focused: document.activeElement?.dataset?.similarOpen || document.activeElement?.tagName, wide: document.documentElement.scrollWidth > innerWidth || f.scrollWidth > f.clientWidth };
  });
  const shown = page => page.waitForSelector('.sheet [data-similar]:not([hidden])', { timeout: 10000 });
  const retype = async (page, text) => { await page.$eval('.sheet textarea[name=text]', e => { e.value = ''; }); await page.type('.sheet textarea[name=text]', text); };
  const closeSheet = async page => { await page.click('.sheet .sheet-close'); await page.waitForFunction(() => !document.querySelector('.sheet')); };

  for (const [name, width, height, who] of [['phone', 390, 844, 'Northwind'], ['desktop', 1280, 800, 'Fabrikam']]) {
    const first = `Call ${who} about the dock 7 camera order`, again = `Call ${who} about dock 7 camera order`;
    const made = (await owner('/tasks/act', { action: 'add', text: first, dueAt: new Date(Date.now() + 3 * 86400000).toISOString() })).task;
    const before = (await openTasks()).length;
    const page = await browser.newPage(); await page.setViewport({ width, height });
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    const summaries = []; page.on('request', r => { if (r.url().endsWith('/api/tasks/summary')) summaries.push(r.url()); });
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('pc-seenv', '999999'); } catch { } });
    await page.goto(base + '/#/tasks', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tk-add', { timeout: 20000 });

    // A task that is not on the list is added as before, with no note.
    await page.click('#tk-add'); await page.waitForSelector('.sheet textarea[name=text]');
    assert.deepEqual(await state(page), { note: null, rows: [], heights: [], button: 'Add task', focused: await page.evaluate(() => document.activeElement?.tagName), wide: false }, `${name}: the sheet opens without the note`);
    await page.type('.sheet textarea[name=text]', `Book the ${who} forklift service`); await page.click('.sheet .primary');
    await page.waitForFunction(() => !document.querySelector('.sheet'));
    assert.equal((await openTasks()).length, before + 1, `${name}: a new task is added`);

    // The same thing again: the sheet stays, names the open task and offers Add anyway. Nothing is added.
    await page.click('#tk-add'); await page.waitForSelector('.sheet textarea[name=text]');
    await page.type('.sheet textarea[name=text]', again);
    await page.focus('.sheet .primary'); await page.keyboard.press('Enter');
    await shown(page); await sleep(200);
    let s = await state(page);
    assert.deepEqual([s.note, s.rows, s.button, s.focused, s.wide], [NOTE, [first], 'Add anyway', made.id, false], `${name}: the note, the open task, Add anyway, and the keyboard on the open task`);
    assert.ok(s.heights.every(h => h >= 44), `${name}: the open task is a 44px target (${s.heights})`);
    assert.equal(await page.$eval('.sheet [data-similar]', e => e.getAttribute('role')), 'status');
    assert.match(await page.$eval('.sheet [data-similar-open] .sub', e => e.textContent), /\d/, `${name}: the open task shows its date`);
    assert.doesNotMatch(await page.$eval('#toast', e => e.textContent), /already|anyway/i, `${name}: the note is the only message about it`);
    assert.equal((await openTasks()).length, before + 1, `${name}: nothing was added`);
    await shot(page, `already-open-${name}`);

    // Changing the words takes the note away; the same words bring it back.
    await page.type('.sheet textarea[name=text]', ' and the lens count');
    s = await state(page); assert.deepEqual([s.note, s.rows, s.button], [null, [], 'Add task'], `${name}: editing the task clears the note`);
    await retype(page, again); await page.click('.sheet .primary'); await shown(page);

    // Enter on the open task opens it; the new one is not added.
    assert.equal((await state(page)).focused, made.id);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sheet.task-sheet .task-text', { timeout: 10000 });
    assert.equal(await page.$eval('.sheet.task-sheet .task-text', e => e.textContent), first, `${name}: the open task's own sheet`);
    assert.equal((await openTasks()).length, before + 1);
    await closeSheet(page);

    // Add anyway adds it.
    await page.click('#tk-add'); await page.waitForSelector('.sheet textarea[name=text]');
    await page.type('.sheet textarea[name=text]', again); await page.click('.sheet .primary'); await shown(page);
    await page.click('.sheet .primary');
    await page.waitForFunction(() => !document.querySelector('.sheet'));
    await page.waitForFunction(() => /Task added/.test(document.querySelector('#toast.show')?.textContent || ''));
    assert.equal((await openTasks()).filter(t => t.text === again).length, 1, `${name}: Add anyway adds the task`);

    // From a conversation: the check comes before the summary is written; both open tasks are listed.
    await page.evaluate(title => taskEditor(null, { session: '11111111-1111-4111-8111-111111111111', sessionTitle: title, directory: '' }), 'Camera review');
    await page.waitForSelector('.sheet [data-summarize][aria-pressed=true]');
    await page.type('.sheet textarea[name=text]', `Call ${who} about the dock 7 camera order today`); await page.click('.sheet .primary'); await shown(page);
    s = await state(page);
    assert.deepEqual([s.note, s.rows.slice().sort(), s.button, s.wide], [NOTES, [again, first].sort(), 'Add anyway', false], `${name}: both open tasks are named`);
    assert.deepEqual(summaries, [], `${name}: no summary is written for a task that is already there`);
    await shot(page, `already-open-two-${name}`);
    await page.click('.sheet .primary');
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 20000 });
    assert.equal(summaries.length, 1, `${name}: the summary is asked for once the owner says to add it`);
    assert.equal((await openTasks()).length, before + 3);
    await page.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('task-similar-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
