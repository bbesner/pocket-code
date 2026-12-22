// 1.179: past due. public/tasks.js runs against the real server.mjs on temp data. A due task or project reminder whose
// day is before today reads "Past due" in --err; one that came due today still reads "Due" in --warn; one that is not due
// yet has neither. The Tasks segment carries two counts, everything due and, smaller and in --err, how many of those are
// past due, and says both in its name. The headings and the phone chip say the same in words. Finishing the late ones
// takes the second count away. Checked with four rail entries and with five or more (the count on the icon's corner),
// at 390 and 1280, dark and light, with axe on the list and the rail head. Screenshots go to POCKET_LATE_SHOTS when it
// is set; with POCKET_LATE_DETECT (the path of impeccable's launcher) the design detector's findings for each view go
// beside them as design-<view>.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-late-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_LATE_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'tasks-late-live-secret', port = 19087, base = `http://127.0.0.1:${port}`;
const detector = shots && process.env.POCKET_LATE_DETECT || '', cdp = 19088;
const assetV = String(JSON.parse(fs.readFileSync(path.join(repo, 'public/release.json'), 'utf8')).assetV);
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
let browser = null;
const owner = async (p, body) => { const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };

// The device's days: the browser and this process share a zone, so "before today" means the same to both.
const now = Date.now(), day = 86400000;
const startOf = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const at = (days, h, m = 0) => { const d = new Date(startOf(now) + days * day + 12 * 3600000); d.setHours(h, m, 0, 0); return d.toISOString(); };
const TASKS = [
  ['Send the revised Oak Hollow camera quote', at(-4, 9)],                                            // past due
  ['Call the dock 7 installer back', at(-1, 23, 30)],                                                 // past due: late last night is still yesterday
  ['Order the replacement PoE switch', new Date(Math.max(startOf(now), now - 90 * 60000)).toISOString()], // due today
  ['Review the gate camera footage', at(1, 9)],                                                       // not due yet
  ['File the fire inspection form', null],
];
const REMINDER = 'Recount aisle 4 against the delivery';

try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  const set = await owner('/settings', { tasks: true, projects: true, documents: true });
  assert.deepEqual([set.tasks, set.projects, set.documents], [true, true, true]);
  const made = [];
  for (const [text, dueAt] of TASKS) made.push((await owner('/tasks/act', { action: 'add', text, dueAt })).task);
  const project = await owner('/board/act', { action: 'track', name: 'Warehouse stock report', summary: 'Aisles 1-3 reconcile.', next: 'Recount aisle 4.' });
  const pid = (project.project || project).id; assert.ok(pid, 'the project is tracked: ' + JSON.stringify(project).slice(0, 300));
  await owner('/board/act', { action: 'remind', project: pid, at: at(-2, 9), text: REMINDER });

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
  // What the page shows: each row's due words and colour, the headings, the segment's counts and name, and overflow.
  const read = page => page.evaluate(() => {
    const css = getComputedStyle(document.documentElement), tok = n => { const s = document.createElement('span'); s.style.color = `var(${n})`; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; };
    const main = document.querySelector('#tasks-main');
    const rows = [...main.querySelectorAll('.task-item:not(.finished)')].map(r => { const l = r.querySelector('.session-status span'), due = r.querySelector('.due-label'); return { title: r.querySelector('.title').textContent, when: (due || l)?.textContent || '', late: r.classList.contains('late'), due: r.classList.contains('due'), color: due ? getComputedStyle(due).color : null }; });
    const seg = document.querySelector('[data-rail-view="tasks"]'), b = seg?.querySelector('[data-tasks-badge]'), l = seg?.querySelector('[data-tasks-late]'), setEl = seg?.querySelector('[data-tasks-badges]');
    const box = e => { const r = e.getBoundingClientRect(); return { x: r.left, r: r.right, y: r.top, h: Math.round(r.height), w: Math.round(r.width) }; };
    const head = seg?.closest('.railhead');
    return { err: tok('--err'), warn: tok('--warn'), theme: css.colorScheme, rows,
      heading: main.querySelector('.project-group h2')?.textContent.replace(/\s+/g, ' ').trim(), lateCount: main.querySelector('.project-group h2 .late-count') ? getComputedStyle(main.querySelector('.project-group h2 .late-count')).color : null,
      seg: seg ? { name: seg.getAttribute('aria-label'), title: seg.title, due: b.textContent, late: l.hidden ? null : l.textContent, setHidden: setEl.hidden, many: seg.parentElement.classList.contains('many'), segs: seg.parentElement.children.length,
        dueBox: b.offsetParent || !setEl.hidden ? box(b) : null, lateBox: l.hidden ? null : box(l), lateBg: l.hidden ? null : getComputedStyle(l).backgroundColor, dueBg: getComputedStyle(b).backgroundColor, lateInk: getComputedStyle(l).color, segBox: box(seg), headBox: head ? box(head) : null,
        next: seg.nextElementSibling ? box(seg.nextElementSibling.querySelector('.i') || seg.nextElementSibling) : null } : null,
      chip: document.querySelector('[data-tasks-home]')?.textContent || null, wide: document.documentElement.scrollWidth > innerWidth };
  });
  const lum = c => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };

  // The rule itself, at the edges of a day: a minute before midnight yesterday is past due a minute after it; today never is.
  const edge = await open(1280, 800, 'dark');
  const d0 = startOf(now);
  assert.deepEqual(await edge.evaluate(d0 => [
    isLate({ due: true, dueAt: new Date(d0 - 60000).toISOString() }, d0 + 60000),
    isLate({ due: true, dueAt: new Date(d0).toISOString() }, d0 + 86400000 - 1),
    isLate({ due: true, dueAt: new Date(d0 - 86400000 * 3).toISOString() }, d0 + 3600000),
    isLate({ due: false, dueAt: new Date(d0 - 86400000).toISOString() }, d0 + 3600000),
    isLate({ due: true, dueAt: null }, d0), isLate(null, d0)], d0), [true, false, true, false, false, false], 'past due is a day before today, and only for something that is due');
  await edge.close();

  for (const [name, width, height, theme] of [['desktop-dark', 1280, 800, 'dark'], ['desktop-light', 1280, 800, 'light'], ['phone-dark', 390, 844, 'dark'], ['phone-light', 390, 844, 'light']]) {
    const page = await open(width, height, theme);
    const s = await read(page);
    const by =Object.fromEntries(s.rows.map(r => [r.title, r]));
    assert.equal(s.rows.length, 6, `${name}: five tasks and the project reminder (${s.rows.map(r => r.title)})`);
    for (const t of [TASKS[0][0], TASKS[1][0], REMINDER]) {
      assert.match(by[t].when, /^Past due [A-Z][a-z]{2} \d/, `${name}: "${t}" says Past due and its date`);
      assert.deepEqual([by[t].late, by[t].due, by[t].color], [true, true, s.err], `${name}: "${t}" is in --err`);
    }
    assert.match(by[TASKS[2][0]].when, /^Due [A-Z][a-z]{2} \d/, `${name}: due today still says Due`);
    assert.deepEqual([by[TASKS[2][0]].late, by[TASKS[2][0]].due, by[TASKS[2][0]].color], [false, true, s.warn], `${name}: due today stays --warn`);
    assert.deepEqual([by[TASKS[3][0]].late, by[TASKS[3][0]].due, by[TASKS[3][0]].color], [false, false, null], `${name}: a task for tomorrow has no due mark`);
    assert.doesNotMatch(by[TASKS[3][0]].when, /due/i);
    assert.equal(s.heading, 'To do 6 · 4 due (3 past due)', `${name}: the heading says both counts`);
    assert.equal(s.lateCount, s.err, `${name}: the heading's past-due count is in --err`);
    assert.equal(s.wide, false, `${name}: no horizontal overflow`);
    assert.notEqual(s.err, s.warn);
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('#tasks-main')).backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : getComputedStyle(document.querySelector('#tasks-main')).backgroundColor);
    assert.ok(contrast(s.err, bg) >= 4.5, `${name}: Past due reads on the page (${contrast(s.err, bg).toFixed(2)}:1)`);
    if (s.seg) { // the rail and its switch (desktop; the phone list has the chip on the home view instead)
      assert.deepEqual([s.seg.due, s.seg.late, s.seg.setHidden], ['4', '3', false], `${name}: the segment's two counts`);
      assert.equal(s.seg.name, 'Tasks, 4 due, 3 past due', `${name}: the segment says its counts`); assert.equal(s.seg.title, s.seg.name);
      assert.deepEqual([s.seg.lateBg, s.seg.dueBg], [s.err, s.warn], `${name}: the second count is --err, the first stays --warn`);
      if (s.seg.segBox.w > 0) { // drawn: the phone keeps the rail's switch in its drawer
      assert.ok(s.seg.lateBox.h < s.seg.dueBox.h && s.seg.lateBox.w <= s.seg.dueBox.w, `${name}: the second count is the smaller one (${JSON.stringify([s.seg.dueBox, s.seg.lateBox])})`);
      assert.ok(s.seg.lateBox.x >= s.seg.dueBox.r && s.seg.lateBox.x - s.seg.dueBox.r <= 4, `${name}: it sits right beside the first`);
      assert.ok(contrast(s.seg.lateInk, s.seg.lateBg) >= 4.5, `${name}: the second count's number reads (${contrast(s.seg.lateInk, s.seg.lateBg).toFixed(2)}:1)`);
      assert.ok(s.seg.lateBox.r <= s.seg.headBox.r, `${name}: the pair stays inside the rail head`);
      }
    }
    await axeClean(page, '#tasks-main', `${name}: the list`); if (s.seg?.segBox.w > 0) await axeClean(page, '.railhead', `${name}: the rail head`);
    await shot(page, `list-${name}`);

    // The task's own sheet says the same.
    await page.evaluate(id => taskSheet(id), made[0].id); await page.waitForSelector('.sheet.task-sheet .task-facts');
    const fact = await page.$eval('.sheet.task-sheet .task-facts span', e => ({ text: e.textContent, cls: e.className, color: getComputedStyle(e).color }));
    assert.match(fact.text, /^Past due /); assert.deepEqual([fact.cls, fact.color], ['due-label late', s.err], `${name}: the sheet's date is Past due in --err`);
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running')); // the sheet has finished opening
    await shot(page, `sheet-${name}`);
    await page.click('.sheet .sheet-close'); await page.waitForFunction(() => !document.querySelector('.sheet'));

    if (width >= 1000) {
      // Five or more entries: the count rides the icon's corner, and the pair still fits beside the next entry's icon.
      await owner('/settings', { inbox: true, specialists: true });
      await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#tasks-main .task-item'); await page.waitForFunction(() => document.querySelector('[data-tasks-late]') && !document.querySelector('[data-tasks-late]').hidden);
      const m = await read(page);
      assert.ok(m.seg.many && m.seg.segs >= 5, `${name}: five or more entries (${m.seg.segs})`);
      const mid = m.seg.segBox.x + m.seg.segBox.w / 2;
      assert.deepEqual([m.seg.due, m.seg.late, m.seg.name], ['4', '3', 'Tasks, 4 due, 3 past due'], `${name}: both counts with ${m.seg.segs} entries`);
      assert.ok(m.seg.lateBox.h < m.seg.dueBox.h && m.seg.lateBox.w <= m.seg.dueBox.w, `${name}: the past-due count is the smaller one on the icon too`);
      assert.ok(m.seg.lateBox.r <= mid && m.seg.dueBox.x >= mid, `${name}: one count on each corner of the icon (${JSON.stringify([m.seg.lateBox, m.seg.dueBox, mid])})`);
      assert.ok(m.seg.lateBox.x >= m.seg.segBox.x && m.seg.dueBox.r <= m.seg.segBox.r + 1, `${name}: both stay on the Tasks entry, clear of its neighbours (${JSON.stringify([m.seg.lateBox, m.seg.dueBox, m.seg.segBox])})`);
      assert.deepEqual([m.seg.lateBg, m.seg.dueBg], [m.err, m.warn]);
      await axeClean(page, '.railhead', `${name}: the rail head with ${m.seg.segs} entries`);
      await shot(page, `rail-many-${name}`);
      await owner('/settings', { inbox: false, coordination: false });
    }
    await page.close();
  }

  // The phone's home view: the Tasks chip says both counts.
  const home = await open(390, 844, 'dark');
  await home.goto(base + '/#/', { waitUntil: 'domcontentloaded' }); await home.waitForFunction(() => /due/.test(document.querySelector('[data-tasks-home]')?.textContent || ''), { timeout: 20000 });
  assert.equal(await home.$eval('[data-tasks-home]', e => e.textContent), 'Tasks · 4 due (3 past due)');
  assert.equal(await home.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'the chip row does not overflow the phone');
  await shot(home, 'home-phone-dark');
  await home.close();

  // Finishing the late ones: the second count goes, the first stays; nothing reads Past due.
  const page = await open(1280, 800, 'dark');
  for (const t of made.slice(0, 2)) await owner('/tasks/act', { action: 'update', task: t.id, done: true });
  const rem = (await owner('/board')).scheduled.find(r => r.label === REMINDER);
  await owner('/board/act', { action: 'reminder-dismiss', project: pid, reminder: rem.id });
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#tasks-main .task-item');
  await page.waitForFunction(() => document.querySelector('[data-tasks-badge]')?.textContent === '1');
  const after = await read(page);
  assert.deepEqual([after.seg.due, after.seg.late, after.seg.name, after.heading], ['1', null, 'Tasks, 1 due', 'To do 3 · 1 due'], 'one due today: one count, no Past due');
  assert.equal(after.rows.some(r => r.late || /Past due/.test(r.when)), false);
  await owner('/tasks/act', { action: 'update', task: made[2].id, done: true });
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('#tasks-main .task-item');
  await page.waitForFunction(() => document.querySelector('[data-tasks-badges]')?.hidden === true);
  assert.equal(await page.$eval('[data-rail-view="tasks"]', e => e.getAttribute('aria-label')), 'Tasks', 'nothing due: the plain name and no counts');
  await page.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('tasks-late-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
