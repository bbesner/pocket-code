// Real-browser verification for a conversation a voice assistant started: the Agent mark in the list, the
// "Agent · [name]" strip with Take back on two devices (a desktop and a phone-sized one), while idle and while a reply
// runs, the owner's own name for the assistant, the owner working in the conversation without taking it back, and
// what each device sees after the other takes it back.
// The server runs on its own temp data, files and session folders with the fake Claude.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const detector = process.env.POCKET_DETECTOR || 'impeccable'; // the Impeccable launcher (not IMPECCABLE_BIN: the launcher reads that name itself)
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-va-browser-'));
const data = path.join(temp, 'data'), docsDir = path.join(temp, 'docs'), home = path.join(temp, 'home'), work = path.join(home, 'work'), sessions = path.join(temp, 'sessions');
const callsFile = path.join(temp, 'calls');
for (const dir of [data, docsDir, home, work, sessions]) fs.mkdirSync(dir, { recursive: true });

const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-va-browser-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');
const key = randomBytes(32).toString('hex'), DOT = 'a'.repeat(64);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(k)));

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: repo, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...env, HOME: home, PORT: new URL(base).port, POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: sessions, POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docsDir, POCKET_TEST_CALLS: callsFile, POCKET_UPDATE_CHECK: '0', POCKET_CODEX: '0',
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
    POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES: JSON.stringify({ test: work }),
    POCKET_VOICE_AGENT_SESSIONS: '1', POCKET_VOICE_AGENTS: JSON.stringify({ [DOT]: 'Dot' }) },
});
const serverExit = new Promise(resolve => server.once('exit', resolve));
let serverLog = '';
server.stdout.on('data', c => { serverLog += c; });
server.stderr.on('data', c => { serverLog += c; });

const request = async (route, body, headers) => {
  const res = await fetch(base + '/api' + route, { method: body !== undefined ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const owner = async (route, body) => { const r = await request(route, body, { cookie: 'pc_auth=' + cookie, origin: base }); assert.ok(r.status < 300, route + ' ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
const dot = (route, body) => request(route, body, { authorization: 'Bearer ' + key, 'x-pocket-voice-actor': DOT });

async function until(check, description, tries = 240) {
  for (let i = 0; i < tries; i++) { const result = await check(); if (result) return result; await sleep(50); }
  throw Error('Timed out waiting for ' + description + '\n' + serverLog.slice(-1500));
}
const prompts = () => { try { return fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

const axePath = path.join(repo, 'node_modules/axe-core/axe.min.js');
const shots = process.env.POCKET_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const STRIP = '.afile.va-live', BACK = STRIP + ' .chip', MARK = '.session-item.agent-session .session-agent';
let browser;
try {
  await until(() => fetch(base + '/api/health').then(r => r.ok).catch(() => false), 'server health');
  const offer = (await dot('/voice/options')).body.claude[0], model = offer.id, effort = offer.efforts[0];
  // The assistant starts the conversation, as it does when the owner asks it to by voice. Nothing is approved first.
  const dotStarts = async text => {
    const n = prompts().length, r = await dot('/voice/start', { workspace: 'test', provider: 'claude', model, effort, text, clientMessageId: randomUUID() });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await until(async () => prompts().length === n + 1 && !(await owner('/session/' + r.body.id)).active, 'the first reply');
    await owner(`/session/${r.body.id}/pin`, { pinned: true }); // a conversation in a temp folder is listed only while pinned
    return r.body.id;
  };
  const sid = await dotStarts('Start on the release notes');
  const say = text => dot('/voice/message', { id: sid, text, clientMessageId: randomUUID(), model, effort });

  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const device = async (width, height, touch, id = sid) => {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    await page.setBypassCSP(true);
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    await page.goto(base + '/#/chat/' + encodeURIComponent(id));
    return page;
  };
  const text = (page, sel) => page.$eval(sel, el => el.innerText.replace(/\s+/g, ' ').trim());
  const axe = async (page, sel, what) => {
    if (!await page.evaluate(() => Boolean(window.axe))) await page.addScriptTag({ path: axePath });
    for (const theme of ['dark', 'light']) {
      const found = await page.evaluate(async (theme, sel) => { window.PocketTheme.setPreference(theme); const { violations } = await window.axe.run(sel); return violations.flatMap(v => v.nodes.map(n => [v.id, n.target.join(' '), n.failureSummary])); }, theme, sel);
      assert.deepEqual(found, [], `axe violations on ${what} in ${theme}`);
    }
  };

  // 1. The conversation is the assistant's on both devices from the first look: the strip with Take back, the Agent
  //    mark in the list, and no approval card (there is nothing to approve).
  const desk = await device(1440, 900, false);
  const phone = await device(390, 844, true);
  for (const [page, name] of [[desk, 'desktop'], [phone, 'phone']]) {
    await page.waitForSelector(STRIP);
    const strip = await text(page, STRIP);
    assert.ok(strip.startsWith('Agent · Dot'), name + ' strip: ' + strip);
    assert.ok(strip.endsWith('Take back'), name + ' strip: ' + strip);
    assert.equal(await page.$eval(BACK, el => el.matches('button') && !el.disabled && el.getAttribute('aria-label')), 'Take this conversation back from Dot');
    assert.equal(await page.$('#session-approvals .sa-card'), null, name + ': nothing waits for an approval');
  }
  assert.ok(await phone.$eval(BACK, el => el.getBoundingClientRect().height) >= 44, 'Take back is 44px on touch');
  assert.ok(await desk.$eval(BACK, el => el.getBoundingClientRect().height) >= 36, 'Take back is 36px with a mouse');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'the strip does not widen the phone page');
  await desk.waitForSelector(MARK);
  assert.equal(await text(desk, MARK), 'Agent · Dot', 'the list marks it the way it marks a Pocket agent\'s conversation');
  await axe(desk, '.composer', 'the strip (desktop)');
  await axe(phone, '.composer', 'the strip (phone)');
  if (shots) { await desk.screenshot({ path: path.join(shots, 'voice-agent-strip-desktop.png') }); await phone.screenshot({ path: path.join(shots, 'voice-agent-strip-phone.png') }); }
  if (process.env.POCKET_SCAN === '1') {
    await phone.close();
    const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
    assert.ifError(det.error);
    console.log('Detector, strip and list mark at 1440x900: exit ' + det.status + '\n' + (det.stderr || det.stdout));
  }
  const phone2 = process.env.POCKET_SCAN === '1' ? await device(390, 844, true) : phone;
  await phone2.waitForSelector(STRIP);

  // 2. The owner works in it without taking it back: a message of their own leaves it the assistant's.
  await owner(`/session/${sid}/message`, { text: 'One thing from me', clientMessageId: randomUUID() });
  await until(async () => prompts().length === 2 && !(await owner('/session/' + sid)).active, 'the owner\'s reply');
  await sleep(600);
  for (const page of [desk, phone2]) assert.ok(await page.$(STRIP), 'the owner\'s own message does not take it back');
  assert.equal((await owner('/session/' + sid)).voiceAgent.label, 'Dot');

  // 3. The owner's own name, from Settings: the strip and the list mark follow on both devices.
  await desk.evaluate(() => settingsSheet({ category: 'agents' }));
  await desk.waitForSelector('#s-voice-agents form[data-voice-agent] input');
  assert.equal(await desk.$eval('#s-voice-agents form[data-voice-agent] input', el => el.value), 'Dot');
  assert.ok((await text(desk, '#s-voice-agents')).includes('Has 1 conversation now.'));
  await axe(desk, '#s-voice-agents', 'Settings, Voice assistants');
  if (shots) { await desk.$eval('#s-voice-agents', el => el.scrollIntoView({ block: 'center' })); await sleep(500); await desk.screenshot({ path: path.join(shots, 'voice-agent-settings.png') }); }
  await desk.$eval('#s-voice-agents form[data-voice-agent] input', el => { el.value = ''; });
  await desk.type('#s-voice-agents form[data-voice-agent] input', 'Dot on my phone');
  await desk.click('#s-voice-agents form[data-voice-agent] button');
  await desk.waitForFunction(() => document.querySelector('#s-voice-agents [role=status]')?.textContent.startsWith('Saved.'));
  await desk.keyboard.press('Escape');
  for (const page of [desk, phone2]) await page.waitForFunction(sel => document.querySelector(sel)?.innerText.startsWith('Agent · Dot on my phone'), { timeout: 15000 }, STRIP);
  await desk.waitForFunction(sel => document.querySelector(sel)?.innerText.trim() === 'Agent · Dot on my phone', { timeout: 15000 }, MARK);
  // The toolbar can repaint between Puppeteer's selector lookup and $eval, leaving a detached
  // button with a zero rectangle. Read the current button and the phone bounds in one browser task.
  const bounds = await phone2.evaluate(sel => {
    const button = document.querySelector(sel);
    const { left, right, height } = button.getBoundingClientRect();
    return { left, right, height, width: window.innerWidth, page: document.documentElement.scrollWidth,
      label: button.getAttribute('aria-label') };
  }, BACK);
  assert.equal(bounds.label, 'Take this conversation back from Dot on my phone');
  assert.ok(bounds.page <= bounds.width + 1, 'a long name does not widen the phone page');
  assert.ok(bounds.height >= 44 && bounds.left >= 0 && bounds.right <= bounds.width,
    'Take back stays whole and in reach with a long name: ' + JSON.stringify(bounds));
  if (shots) await phone2.screenshot({ path: path.join(shots, 'voice-agent-strip-phone-long-name.png') });

  // 4. The assistant continues its conversation; while that reply runs, Take back is still there on both devices.
  const sent = await say('Keep going __HANG__');
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  await until(() => prompts().length === 3, 'the assistant\'s reply to start');
  for (const page of [desk, phone2]) {
    await page.waitForSelector('#stopb', { timeout: 15000 }); // the reply the assistant started shows as Working, with Stop
    await page.waitForSelector(BACK + ':not([disabled])');
  }
  if (shots) await phone2.screenshot({ path: path.join(shots, 'voice-agent-strip-phone-working.png') });

  // 5. Take back on the phone: the strip goes there once the server has recorded it, and on the desktop without a
  //    reload; the list mark goes; the reply that had started is still running with Stop; the assistant only reads.
  await phone2.click(BACK);
  await phone2.waitForFunction(sel => !document.querySelector(sel), {}, STRIP);
  await phone2.waitForFunction(() => /This conversation is yours again\. Dot on my phone can only read it now\./.test(document.body.innerText), { timeout: 5000 });
  assert.equal((await owner('/session/' + sid)).voiceAgent ?? null, null);
  await desk.waitForFunction(sel => !document.querySelector(sel), { timeout: 15000 }, STRIP);
  await desk.waitForFunction(sel => !document.querySelector(sel), { timeout: 15000 }, MARK);
  assert.equal((await owner('/session/' + sid)).active, true, 'the reply that had started keeps running');
  const late = await say('Keep going');
  assert.deepEqual([late.status, late.body.code], [403, 'taken_back'], JSON.stringify(late.body));
  assert.equal(prompts().length, 3, 'nothing more reached the agent');
  await owner(`/session/${sid}/stop`, {});
  await until(async () => !(await owner('/session/' + sid)).active, 'the stopped reply');
  // A reload does not bring it back.
  await desk.reload();
  await desk.waitForSelector('#in, textarea');
  await sleep(1200);
  assert.equal(await desk.$(STRIP), null, 'still the owner\'s after a reload');

  // 6. Taking over (1.189). A conversation the owner started is read-only to the assistant until the owner switches
  //    taking over on in Settings. Then the assistant's message there makes it the assistant's on both devices, and
  //    Take back says it may take over again when asked.
  const before = prompts().length;
  const mine = (await owner('/new', { provider: 'claude', cwd: work, model, effort, text: 'My own work', clientMessageId: randomUUID() })).id;
  await until(async () => prompts().length === before + 1 && !(await owner('/session/' + mine)).active, 'the owner\'s own reply');
  await owner(`/session/${mine}/pin`, { pinned: true });
  const carryOn = text => dot('/voice/message', { id: mine, text, clientMessageId: randomUUID(), model, effort });
  const refused = await carryOn('Carry on from here');
  assert.deepEqual([refused.status, refused.body.code], [403, 'read_only'], 'off to begin with: ' + JSON.stringify(refused.body));
  for (const page of [desk, phone2]) {
    await page.goto(base + '/#/chat/' + encodeURIComponent(mine));
    await page.reload();
    await page.waitForSelector('#in, textarea');
  }
  await sleep(800);
  for (const page of [desk, phone2]) assert.equal(await page.$(STRIP), null, 'the owner\'s own conversation has no strip');
  const SWITCH = '#s-voice-takeover', NOTE = '#s-voice-takeover-note';
  for (const page of [desk, phone2]) {
    await page.evaluate(() => settingsSheet({ category: 'agents' }));
    await page.waitForSelector(SWITCH);
    assert.equal(await page.$eval(SWITCH, el => el.getAttribute('aria-pressed')), 'false', 'off until the owner turns it on');
    assert.equal(await page.$eval(NOTE, el => el.textContent), '', 'nothing more to say while it is off: the row says what off means');
    assert.ok((await text(page, SWITCH)).startsWith('Take over my conversations when I ask'));
  }
  const fits = await phone2.evaluate(sel => { const b = document.querySelector(sel).getBoundingClientRect(); return { height: b.height, left: b.left, right: b.right, width: window.innerWidth, page: document.documentElement.scrollWidth }; }, SWITCH);
  assert.ok(fits.height >= 44 && fits.left >= 0 && fits.right <= fits.width && fits.page <= fits.width + 1, 'the switch fits the phone and is 44px: ' + JSON.stringify(fits));
  // its note lines up with the section's own words, not with the edge of the sheet
  const edges = async page => page.evaluate(sel => [document.querySelector(sel).getBoundingClientRect().left, document.querySelector('#s-voice-agents-lead').getBoundingClientRect().left], NOTE);
  await axe(desk, '#s-voice-agents', 'Settings, taking over off (desktop)');
  await desk.$eval(SWITCH, el => el.scrollIntoView({ block: 'center' }));
  await desk.click(SWITCH);
  await desk.waitForFunction(sel => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true', {}, SWITCH);
  assert.ok((await text(desk, NOTE)).startsWith('On. Pocket cannot hear what you asked'));
  assert.equal(await desk.evaluate(sel => document.activeElement === document.querySelector(sel), SWITCH), true, 'focus stays on the switch');
  assert.equal((await owner('/voice-agents')).takeover, true);
  await axe(desk, '#s-voice-agents', 'Settings, taking over on (desktop)');
  // the phone's Settings was opened while it was off: opened again it shows what the desktop saved
  await phone2.keyboard.press('Escape');
  await phone2.evaluate(() => settingsSheet({ category: 'agents' }));
  await phone2.waitForFunction(sel => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true', {}, SWITCH);
  await axe(phone2, '#s-voice-agents', 'Settings, taking over on (phone)');
  for (const page of [desk, phone2]) { const [note, lead] = await edges(page); assert.ok(Math.abs(note - lead) <= 1, 'the note lines up with the section text: ' + note + ' / ' + lead); }
  if (shots) {
    await sleep(400);
    await desk.screenshot({ path: path.join(shots, 'voice-takeover-settings-desktop.png') });
    await phone2.$eval(SWITCH, el => el.scrollIntoView({ block: 'center' })); await sleep(400);
    await phone2.screenshot({ path: path.join(shots, 'voice-takeover-settings-phone.png') });
  }
  if (process.env.POCKET_SCAN === '1') {
    for (const [page, other, name] of [[desk, phone2, '1440x900'], [phone2, desk, '390x844']]) {
      // the detector scans the page that is showing: park the other one off the server for the pass
      await other.goto('about:blank');
      const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
      assert.ifError(det.error);
      console.log('Detector, Settings with the take-over switch at ' + name + ': exit ' + det.status + '\n' + (det.stderr || det.stdout));
      await other.goto(base + '/#/chat/' + encodeURIComponent(mine));
      await other.waitForSelector('#in, textarea');
      await other.evaluate(() => settingsSheet({ category: 'agents' })); await other.waitForSelector(SWITCH); await other.$eval(SWITCH, el => el.scrollIntoView({ block: 'center' })); // as it was: Settings open, so Escape below closes it on both
    }
  }
  for (const page of [desk, phone2]) await page.keyboard.press('Escape');
  if (process.env.POCKET_SCAN === '1') await sleep(1500); // a page loaded again for the detector's pass is listening before the next step

  const took = await carryOn('Carry on from here');
  assert.equal(took.status, 202, JSON.stringify(took.body));
  await until(async () => prompts().length === before + 2 && !(await owner('/session/' + mine)).active, 'the assistant\'s reply in the conversation it took over');
  for (const [page, name] of [[desk, 'desktop'], [phone2, 'phone']]) {
    await page.waitForSelector(STRIP, { timeout: 15000 });
    const strip = await text(page, STRIP);
    assert.ok(strip.startsWith('Agent · Dot on my phone · took this over and can keep working here'), name + ' strip: ' + strip);
    assert.ok(strip.endsWith('Take back'), name + ' strip: ' + strip);
  }
  assert.equal(await phone2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'the longer strip does not widen the phone page');
  await desk.waitForFunction((sel, id) => [...document.querySelectorAll(sel)].some(el => el.title.startsWith('Taken over by Dot on my phone')), { timeout: 15000 }, MARK);
  await axe(desk, '.composer', 'the took-over strip (desktop)');
  await axe(phone2, '.composer', 'the took-over strip (phone)');
  if (shots) { await desk.screenshot({ path: path.join(shots, 'voice-takeover-strip-desktop.png') }); await phone2.screenshot({ path: path.join(shots, 'voice-takeover-strip-phone.png') }); }
  if (process.env.POCKET_SCAN === '1') {
    await phone2.goto('about:blank');
    const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
    assert.ifError(det.error);
    console.log('Detector, took-over strip at 1440x900: exit ' + det.status + '\n' + (det.stderr || det.stdout));
    await phone2.goto(base + '/#/chat/' + encodeURIComponent(mine));
    await phone2.waitForSelector(STRIP, { timeout: 15000 });
  }
  // Take back on the desktop: it is the owner's again on both, and the words say the assistant may be asked again.
  await desk.click(BACK);
  await desk.waitForFunction(sel => !document.querySelector(sel), {}, STRIP);
  await desk.waitForFunction(() => /This conversation is yours again\. Dot on my phone only reads it, unless you ask it to take over again\./.test(document.body.innerText), { timeout: 5000 });
  await phone2.waitForFunction(sel => !document.querySelector(sel), { timeout: 15000 }, STRIP);
  assert.equal((await owner('/session/' + mine)).voiceAgent ?? null, null);
  // a message that was already on its way does not undo the tap
  const tooSoon = await carryOn('One more thing');
  assert.deepEqual([tooSoon.status, tooSoon.body.code], [403, 'taken_back'], JSON.stringify(tooSoon.body));
  await sleep(1500);
  for (const page of [desk, phone2]) assert.equal(await page.$(STRIP), null, 'still the owner\'s');
  assert.equal(prompts().length, before + 2, 'nothing more reached the agent');

  // The detector's phone pass, with the strip showing on a new conversation of the assistant's.
  if (process.env.POCKET_SCAN === '1') {
    const again = await dotStarts('A second conversation');
    await desk.close(); await phone2.close();
    const fresh = await device(390, 844, true, again);
    await fresh.waitForSelector(STRIP, { timeout: 15000 });
    const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
    assert.ifError(det.error);
    console.log('Detector, strip at 390x844: exit ' + det.status + '\n' + (det.stderr || det.stdout));
  }

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
  console.log('PASS: voice-agent-live-browser (Agent mark and strip on two devices, owner working without taking back, names, Take back, the take-over switch and strip, axe in both themes)');
} finally {
  await browser?.close();
  server.kill('SIGKILL');
  await serverExit;
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
