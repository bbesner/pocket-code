// Real-browser verification for delegated supervision: the request card in the conversation, the "Supervised by …"
// strip with Take back on two devices (a desktop and a phone-sized one), while idle and while a reply runs, the
// owner's own name for a supervisor, and what each device sees after the other takes the conversation back.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sup-browser-'));
const data = path.join(temp, 'data'), docsDir = path.join(temp, 'docs'), home = path.join(temp, 'home'), work = path.join(home, 'work'), sessions = path.join(temp, 'sessions');
const callsFile = path.join(temp, 'calls');
for (const dir of [data, docsDir, home, work, sessions]) fs.mkdirSync(dir, { recursive: true });

const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-sup-browser-test';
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
    POCKET_VOICE_SUPERVISION: 'replies', POCKET_VOICE_SUPERVISORS: JSON.stringify({ [DOT]: 'Dot' }) },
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
const CARD = '#session-approvals .sa-card[data-sa-kind="supervision"]', STRIP = '.afile.sup-live';
let browser;
try {
  await until(() => fetch(base + '/api/health').then(r => r.ok).catch(() => false), 'server health');
  const offer = (await dot('/voice/options')).body.claude[0], model = offer.id, effort = offer.efforts[0];
  const started = await owner('/new', { text: 'Start on the release notes', cwd: work });
  const sid = started.id;
  await until(async () => prompts().length === 1 && !(await owner('/session/' + sid)).active, 'the first reply');
  await owner(`/session/${sid}/pin`, { pinned: true }); // a conversation in a temp folder is listed only while pinned

  const terms = { goal: 'Finish the release notes for 2.4.1', finishLine: 'The notes are committed and the checks pass', evidence: 'The commit and the check run',
    decisions: ['Merge and deploy', 'Publish it'], idleText: 'Keep going __HANG__', exclusions: 'No deploys to production', model, effort };
  const begin = async () => { const r = await dot('/voice/supervision', { action: 'begin', id: sid, requestId: randomUUID(), terms }); assert.equal(r.status, 202, JSON.stringify(r.body)); return r.body.delegation_id; };
  const status = async () => (await dot('/voice/supervision?id=' + sid)).body;
  const grant = await begin();

  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const device = async (width, height, touch) => {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    await page.setBypassCSP(true);
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    await page.goto(base + '/#/chat/' + encodeURIComponent(sid));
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

  // 1. The request shows in the conversation on both devices, whole, and nothing is supervised until Allow.
  const desk = await device(1440, 900, false);
  await desk.waitForSelector(CARD);
  const card = await text(desk, CARD);
  for (const part of ['Let Dot supervise this conversation?', 'Finish the release notes for 2.4.1', 'The notes are committed and the checks pass', 'The commit and the check run',
    'Choose "Merge and deploy" when the agent offers it', 'Choose "Publish it" when the agent offers it', 'Send "Keep going __HANG__" when a reply ends with nothing to decide',
    'No deploys to production', '4 hours after you allow it, or when you take it back', 'Commands, secrets and sharing still ask you', 'Deny', 'Allow supervision'])
    assert.ok(card.includes(part), part + ' missing from the card: ' + card);
  assert.equal(await desk.$(STRIP), null, 'no strip before the owner allows it');
  assert.equal(await desk.$eval(CARD, el => el.scrollWidth <= el.clientWidth + 1), true, 'the card does not scroll sideways');
  await desk.keyboard.press('Enter');
  await sleep(300);
  assert.equal((await status()).status, 'pending', 'Enter does not allow it');
  await axe(desk, '#session-approvals', 'the request card (desktop)');
  if (shots) await (await desk.$('#session-approvals')).screenshot({ path: path.join(shots, 'supervision-card-desktop.png') });
  if (process.env.POCKET_SCAN === '1') {
    const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
    assert.ifError(det.error);
    console.log('Detector, request card at 1440x900: exit ' + det.status + '\n' + (det.stderr || det.stdout));
  }

  const phone = await device(390, 844, true);
  await phone.waitForSelector(CARD);
  assert.equal(await phone.$eval(CARD, el => el.scrollWidth <= el.clientWidth + 1), true, 'the card fits a phone');
  const cardButtons = await phone.$$eval(CARD + ' .sa-actions button', els => els.map(el => el.getBoundingClientRect().height));
  assert.ok(cardButtons.length === 2 && cardButtons.every(h => h >= 44), 'Allow and Deny are 44px on touch: ' + cardButtons);
  await axe(phone, '#session-approvals', 'the request card (phone)');
  if (shots) await (await phone.$('#session-approvals')).screenshot({ path: path.join(shots, 'supervision-card-phone.png') });

  // 2. Allow on the desktop: the strip appears there at once and on the phone without a reload; the card goes.
  await desk.click(CARD + ' .sa-allow');
  await desk.waitForSelector(STRIP);
  assert.equal((await status()).status, 'active');
  assert.equal((await status()).delegation_id, grant);
  for (const [page, name] of [[desk, 'desktop'], [phone, 'phone']]) {
    await page.waitForSelector(STRIP);
    const strip = await text(page, STRIP);
    assert.ok(strip.startsWith('Supervised by Dot'), name + ' strip: ' + strip);
    assert.ok(strip.includes('Take back from Dot'), name + ' strip: ' + strip);
    await page.waitForFunction(sel => !document.querySelector(sel), {}, CARD);
    assert.equal(await page.$eval(STRIP + ' .chip', el => el.matches('button') && !el.disabled), true);
  }
  assert.ok(await phone.$eval(STRIP + ' .chip', el => el.getBoundingClientRect().height) >= 44, 'Take back is 44px on touch');
  assert.ok(await desk.$eval(STRIP + ' .chip', el => el.getBoundingClientRect().height) >= 36, 'Take back is 36px with a mouse');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'the strip does not widen the phone page');
  await desk.waitForFunction(() => [...document.querySelectorAll('.origin-label')].some(el => el.textContent === 'Supervised by Dot')); // the list row names the supervisor
  await axe(desk, '.composer', 'the strip (desktop)');
  await axe(phone, '.composer', 'the strip (phone)');
  if (shots) { await desk.screenshot({ path: path.join(shots, 'supervision-strip-desktop.png') }); await phone.screenshot({ path: path.join(shots, 'supervision-strip-phone.png') }); }

  // Opening and reading the conversation changed nothing.
  assert.equal((await status()).status, 'active', 'looking at it does not take it back');

  // 3. The owner's own name, from Settings: the strip follows on both devices; the grant is the same grant.
  await desk.evaluate(() => settingsSheet({ category: 'agents' }));
  await desk.waitForSelector('#s-supervisors form[data-supervisor] input');
  assert.equal(await desk.$eval('#s-supervisors form[data-supervisor] input', el => el.value), 'Dot');
  await axe(desk, '#s-supervisors', 'Settings, Supervisors');
  if (shots) { await desk.$eval('#s-supervisors', el => el.scrollIntoView({ block: 'center' })); await sleep(500); await desk.screenshot({ path: path.join(shots, 'supervision-settings.png') }); }
  await desk.$eval('#s-supervisors form[data-supervisor] input', el => { el.value = ''; });
  await desk.type('#s-supervisors form[data-supervisor] input', 'Dot on my phone');
  await desk.click('#s-supervisors form[data-supervisor] button');
  await desk.waitForFunction(() => document.querySelector('#s-supervisors [role=status]')?.textContent.startsWith('Saved.'));
  await desk.keyboard.press('Escape');
  for (const page of [desk, phone]) await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('Take back from Dot on my phone'), { timeout: 15000 }, STRIP);
  assert.equal((await status()).delegation_id, grant, 'a new name is the same grant');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'a long name does not widen the phone page');
  if (shots) await phone.screenshot({ path: path.join(shots, 'supervision-strip-phone-long-name.png') });

  // 4. The supervisor continues the conversation; while that reply runs, Take back is still there on both devices.
  const st = await status();
  const sent = await dot('/voice/message', { id: sid, text: 'Keep going __HANG__', clientMessageId: randomUUID(), model, effort, supervision: { delegation: grant, version: st.ownership_version, revision: st.revision, decisionAt: st.idle?.decision_at } });
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  await until(() => prompts().length === 2, 'the supervised reply to start');
  for (const page of [desk, phone]) {
    await page.waitForSelector('#stopb', { timeout: 15000 }); // the reply the supervisor started shows as Working, with Stop
    await page.waitForSelector(STRIP + ' .chip:not([disabled])');
  }
  if (shots) await phone.screenshot({ path: path.join(shots, 'supervision-strip-phone-working.png') });

  // 5. Take back on the phone: gone there once the server has ended it, gone on the desktop with a line saying so,
  //    and the reply that had started is still running with Stop.
  await phone.click(STRIP + ' .chip');
  await phone.waitForFunction(sel => !document.querySelector(sel), {}, STRIP);
  const after = await status();
  assert.deepEqual([after.status, after.ended?.reason], ['ended', 'taken_back'], JSON.stringify(after));
  await desk.waitForFunction(sel => !document.querySelector(sel), { timeout: 15000 }, STRIP);
  await desk.waitForFunction(() => /Dot on my phone is no longer supervising/.test(document.body.innerText), { timeout: 5000 });
  assert.equal((await owner('/session/' + sid)).active, true, 'the reply that had started keeps running');
  const late = await dot('/voice/message', { id: sid, text: 'Keep going __HANG__', clientMessageId: randomUUID(), model, effort, supervision: { delegation: grant, version: st.ownership_version, revision: st.revision, decisionAt: st.idle?.decision_at } });
  assert.equal(late.status, 409, JSON.stringify(late.body));
  assert.equal(prompts().length, 2, 'nothing more reached the agent');
  await owner(`/session/${sid}/stop`, {});
  await until(async () => !(await owner('/session/' + sid)).active, 'the stopped reply');

  // 6. A new request is a new card; Deny leaves nobody supervising.
  await begin();
  await phone.waitForSelector(CARD, { timeout: 15000 });
  assert.ok((await text(phone, CARD)).includes('Let Dot on my phone supervise this conversation?'));
  await phone.click(CARD + ' .sa-deny');
  await phone.waitForFunction(sel => !document.querySelector(sel + ' .sa-actions'), {}, CARD);
  assert.equal((await status()).status, 'ended');
  assert.equal(await phone.$(STRIP), null);

  // The detector's phone pass, with the strip showing.
  if (process.env.POCKET_SCAN === '1') {
    const again = await begin();
    await owner(`/session/${sid}/supervision/${again}/decision`, { decision: 'allow' });
    await phone.waitForSelector(STRIP, { timeout: 15000 });
    await desk.close();
    const det = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--no-advisory'], { encoding: 'utf8', timeout: 120_000 });
    assert.ifError(det.error);
    console.log('Detector, strip at 390x844: exit ' + det.status + '\n' + (det.stderr || det.stdout));
  }

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
  console.log('PASS: supervision-live-browser (request card, strip and Take back on two devices, names, axe in both themes)');
} finally {
  await browser?.close();
  server.kill('SIGKILL');
  await serverExit;
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
