// 1.186: Pocket sessions and Reminders. public/tasks.js runs against the real server.mjs on temp data. A list with one kind
// has no filter and no word on its rows. With both, All / Reminders / Pocket sessions sits above the list and in the rail,
// each with its count; the choice filters both, is kept on the device, leaves the badge at everything due, and a new task
// starts with the kind being shown. The sheet leads with Start for a Pocket session and Mark done for a Reminder, and
// switches the kind. Checked at 390 and 1280, dark and light, with axe.
// Screenshots go to POCKET_KIND_SHOTS when set; POCKET_KIND_DETECT (impeccable's launcher) adds its findings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-kind-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_KIND_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'tasks-kind-live-secret', port = 19107, base = `http://127.0.0.1:${port}`;
const detector = shots && process.env.POCKET_KIND_DETECT || '', cdp = 19108;
const assetV = String(JSON.parse(fs.readFileSync(path.join(repo, 'public/release.json'), 'utf8')).assetV);
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
let browser = null;
const owner = async (p, body) => { const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };


const at = days => { const d = new Date(Date.now() + days * 86400000); d.setHours(9, 0, 0, 0); return d.toISOString(); };
const WORK = [['Send the revised Oak Hollow camera quote', at(-4)], ['Order the replacement PoE switch', null]];
const MINE = [['Call Dana about the site visit', at(-1)], ['Make the bank deposit', null]];
const REMINDER = 'Recount aisle 4 against the delivery';

try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  await owner('/settings', { tasks: true, projects: true });
  const add = async ([text, dueAt], kind) => (await owner('/tasks/act', { action: 'add', text, dueAt, ...(kind ? { kind } : {}) })).task;
  const quote = await add(WORK[0], 'session'); await add(WORK[1], 'session');
  const project = await owner('/board/act', { action: 'track', name: 'Warehouse stock report', summary: 'Aisles 1-3 reconcile.', next: 'Recount aisle 4.' });
  await owner('/board/act', { action: 'remind', project: (project.project || project).id, at: at(-2), text: REMINDER });

  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(detector ? ['--remote-debugging-port=' + cdp] : [])] });
  const errors = [];
  const shot = async (page, name) => {
    if (!shots) return;
    await page.screenshot({ path: path.join(shots, name + '.png') });
    if (detector) { await page.bringToFront(); const r = spawnSync(detector, ['detect', '--cdp', String(cdp), '--target', new URL(page.url()).hash, '--json'], { encoding: 'utf8', timeout: 120000 }); fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error) })); }
  };
  const axeClean = async (page, sel, name) => {
    if (!await page.evaluate(() => typeof axe !== 'undefined')) await page.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await page.evaluate(async q => (await axe.run(q)).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) })), sel), [], 'axe: ' + name);
  };
  const open = async (width, height, theme) => {
    const page = await browser.newPage(); await page.setViewport({ width, height, deviceScaleFactor: 2 });
    await page.setBypassCSP(true); // the real server's CSP blocks the injected axe
    page.on('pageerror', e => errors.push(`${width}/${theme}: ${e.message}`));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.evaluateOnNewDocument((t, v) => { try { localStorage.setItem('pc-seenv', v); localStorage.setItem('pc-theme', JSON.stringify(t)); localStorage.setItem('pc-rail-view', JSON.stringify('tasks')); } catch { } }, theme, assetV); // this build already seen: no update toast over the pictures
    await page.goto(base + '/#/tasks', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tasks-main .task-item', { timeout: 20000 });
    return page;
  };

  const rows = (page, root = '#tasks-main') => page.$$eval(root + ' .task-item:not(.finished) .title', a => a.map(e => e.textContent).sort());
  const chips = (page, root = '#tasks-main') => page.$$eval(root + ' [data-task-kind]', a => a.map(e => [e.textContent.trim(), e.getAttribute('aria-pressed')]));
  const settled = page => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));

  const before = await open(1280, 800, 'dark');
  assert.deepEqual(await chips(before), [], 'one kind: no filter');
  assert.deepEqual(await chips(before, 'body'), [], 'nor in the rail');
  assert.doesNotMatch(await before.$eval('#tasks-main', e => e.textContent), /Pocket session/, 'and no word on the rows');
  await before.close();
  const call = await add(MINE[0]); await add(MINE[1]);
  assert.equal(call.kind, 'reminder', 'a task added from the list is a Reminder');

  const all = [...WORK, ...MINE].map(t => t[0]).concat(REMINDER).sort(), work = WORK.map(t => t[0]).sort(), mine = [...MINE.map(t => t[0]), REMINDER].sort();
  for (const [name, width, height, theme] of [['desktop-dark', 1280, 800, 'dark'], ['desktop-light', 1280, 800, 'light'], ['phone-dark', 390, 844, 'dark'], ['phone-light', 390, 844, 'light']]) {
    const page = await open(width, height, theme);
    await page.waitForSelector('#tasks-main [data-task-kind]');
    assert.deepEqual(await chips(page), [['All 5', 'true'], ['Reminders 3', 'false'], ['Pocket sessions 2', 'false']], `${name}: the filter and its counts`);
    assert.deepEqual(await rows(page), all);
    const said = await page.$$eval('#tasks-main .task-item:not(.reminder-item)', a => a.map(r => [r.querySelector('.title').textContent, [...r.querySelectorAll('.session-status span')].map(e => e.textContent).find(t => /^(Pocket session|Reminder)$/.test(t))]).sort());
    assert.deepEqual(said, [...WORK.map(t => [t[0], 'Pocket session']), ...MINE.map(t => [t[0], 'Reminder'])].sort(), `${name}: under All each row says its kind`);
    const small = await page.$$eval('#tasks-main [data-task-kind]', a => a.filter(e => e.getBoundingClientRect().height < (matchMedia('(pointer: fine)').matches ? 36 : 44)).length);
    assert.equal(small, 0, `${name}: the filter's touch targets`);
    await axeClean(page, '#tasks-main', `${name}: All`); await shot(page, `all-${name}`);

    await page.click('#tk-kind-reminder');
    assert.deepEqual(await rows(page), mine, `${name}: Reminders shows those and the project's`);
    assert.equal(await page.$$eval('#tasks-main .task-item:not(.reminder-item) .session-status span', a => a.filter(e => e.textContent === 'Reminder').length), 0, `${name}: the word is not repeated on every row`);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'tk-kind-reminder', `${name}: the focus stays on the filter`);
    assert.equal(await page.$eval('#tasks-main .project-group h2', e => e.textContent.replace(/\s+/g, ' ').trim()), 'To do 3 · 2 due (2 past due)', `${name}: the heading counts what is shown`);
    if (width >= 1000) {
      assert.equal(await page.$eval('[data-tasks-badge]', e => e.textContent), '3', `${name}: the badge still counts everything due`);
      assert.deepEqual(await page.$$eval('[id^="rail-kind-"][aria-pressed="true"]', a => a.map(e => e.textContent.trim())), ['Reminders 3'], `${name}: the rail's filter follows`);
      assert.deepEqual(await page.$$eval('.task-item .title', a => a.filter(e => !e.closest('#tasks-main') && !e.closest('.finished')).map(e => e.textContent).sort()), mine, `${name}: the rail follows`);
      await axeClean(page, '[data-task-kind]', `${name}: the rail's filter`);
    }
    await shot(page, `reminders-${name}`);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#tasks-main .task-item');
    assert.deepEqual(await rows(page), mine, `${name}: the choice is kept on this device`);

    // A new task starts with the label being shown.
    await page.evaluate(() => taskEditor()); await page.waitForSelector('.sheet [name="kind"]'); await settled(page);
    assert.equal(await page.$eval('.sheet [name="kind"]', e => e.value), 'reminder', `${name}: Add task starts as a Reminder here`);
    await axeClean(page, '.sheet', `${name}: the form`); await shot(page, `form-${name}`);
    await page.click('.sheet .sheet-close'); await page.waitForFunction(() => !document.querySelector('.sheet'));
    await page.click('#tk-kind-session'); assert.deepEqual(await rows(page), work, `${name}: Pocket sessions leaves the project reminder out`);
    await page.evaluate(() => taskEditor()); assert.equal(await page.$eval('.sheet [name="kind"]', e => e.value), 'session', `${name}: and Add task follows`);
    await page.waitForSelector('.sheet .sheet-close'); await settled(page); await page.click('.sheet .sheet-close'); await page.waitForFunction(() => !document.querySelector('.sheet'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name}: no horizontal overflow`);

    // The sheet says the kind, leads with what it calls for, and switches it.
    const options = () => page.$$eval('.sheet .opt', a => a.map(e => ['start', 'done', 'later', 'edit', 'kind', 'remove'].find(k => k in e.dataset)));
    await page.evaluate(id => taskSheet(id), call.id); await page.waitForSelector('.sheet.task-sheet [data-kind]'); await settled(page);
    assert.deepEqual(await options(), ['done', 'later', 'start', 'edit', 'kind', 'remove'], `${name}: a Reminder leads with Mark done and keeps Start`);
    await axeClean(page, '.sheet', `${name}: the Reminder's sheet`); await shot(page, `sheet-reminder-${name}`);
    await page.click('.sheet .sheet-close'); await page.waitForFunction(() => !document.querySelector('.sheet'));
    await page.evaluate(id => taskSheet(id), quote.id); await page.waitForSelector('.sheet.task-sheet [data-kind]'); await settled(page);
    assert.deepEqual(await options(), ['start', 'done', 'later', 'edit', 'kind', 'remove'], `${name}: a Pocket session leads with Start`);
    assert.match(await page.$eval('.sheet .task-facts', e => e.textContent), /Pocket session/); assert.match(await page.$eval('.sheet [data-kind]', e => e.textContent), /Make it a Reminder/);
    await shot(page, `sheet-session-${name}`);
    await page.click('.sheet [data-kind]');
    await page.waitForFunction(t => ![...document.querySelectorAll('#tasks-main .title')].some(e => e.textContent === t), {}, quote.text);
    assert.equal((await owner('/tasks')).tasks.find(t => t.id === quote.id).kind, 'reminder', `${name}: switched on the server`);
    await owner('/tasks/act', { action: 'update', task: quote.id, kind: 'session' });
    await page.close();
    await owner('/settings', { tasks: true });
    const clean = await open(width, height, theme); await clean.evaluate(() => localStorage.removeItem('pc-task-kind')); await clean.close();
  }

  // The last reminder goes: the filter goes with it, and a device left on Reminders shows its list again.
  const page = await open(1280, 800, 'dark'); await page.waitForSelector('#tk-kind-reminder'); await page.click('#tk-kind-reminder');
  for (const t of (await owner('/tasks')).tasks.filter(t => t.kind === 'reminder')) await owner('/tasks/act', { action: 'remove', task: t.id });
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#tasks-main .task-item');
  assert.deepEqual([await chips(page), await rows(page)], [[], [...work, REMINDER].sort()], 'an emptied kind never hides the list');
  await page.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('tasks-kind-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
