// 1.161.1, real browser: the model-and-effort chip of a conversation Dot started on Opus at Medium, under a Pocket default
// of High, says Medium on every device and after a reload, even where this browser had a stale saved pick; replies from
// the web and from Dot keep Medium; an explicit change made in the panel shows as soon as it is picked, runs, and then
// shows on another device; Default picked on purpose goes back to High.
// The server runs on its own temp data, files and session folders with the fake Claude.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { modelPanel } from './model-panel.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-picks-browser-'));
const data = path.join(temp, 'data'), docsDir = path.join(temp, 'docs'), home = path.join(temp, 'home'), work = path.join(home, 'work'), sessions = path.join(temp, 'sessions');
const callsFile = path.join(temp, 'calls');
for (const dir of [data, docsDir, home, work, sessions]) fs.mkdirSync(dir, { recursive: true });

const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-picks-browser-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');
const key = randomBytes(32).toString('hex'), DOT = 'a'.repeat(64);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(k)));

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: repo, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...env, HOME: home, PORT: new URL(base).port, POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: sessions, POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docsDir, POCKET_TEST_CALLS: callsFile, POCKET_UPDATE_CHECK: '0', POCKET_CODEX: '0',
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), POCKET_CLAUDE_EFFORT: 'high',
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
const launches = () => { try { return fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const idle = async id => !(await owner('/session/' + id)).active;

let browser;
try {
  await until(() => fetch(base + '/api/health').then(r => r.ok).catch(() => false), 'server health');
  const offer = (await dot('/voice/options')).body.claude.find(m => /opus/i.test(m.id) && m.efforts.includes('medium'));
  assert.ok(offer, 'Opus is offered with Medium');
  const model = offer.id;
  let n = launches().length;
  const made = await dot('/voice/start', { workspace: 'test', provider: 'claude', model, effort: 'medium', text: 'Start on the notes', clientMessageId: randomUUID() });
  assert.equal(made.status, 202, JSON.stringify(made.body));
  const id = made.body.id;
  await until(async () => launches().length === n + 1 && await idle(id), 'Dot\'s first reply');
  assert.equal(launches().at(-1).effort, 'medium');
  await owner(`/session/${id}/pin`, { pinned: true });

  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const device = async (width, height, touch, seed) => {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    if (seed) { await page.goto(base + '/#/'); await page.evaluate(seed); }
    await page.goto(base + '/#/chat/' + encodeURIComponent(id));
    await page.waitForSelector('#c-model');
    return page;
  };
  const chip = page => page.evaluate(() => document.querySelector('#c-model')?.textContent.replace(/\s+/g, ' ').trim() || ''); // the toolbar re-renders while a reply runs
  const chipSays = async (page, word, what) => until(async () => (await chip(page)).includes(word), `${what}: chip says ${word}`).catch(async e => { throw Error(e.message + '\nchip: ' + await chip(page)); });
  const send = async (page, text) => {
    const before = launches().length;
    await page.click('#box'); await page.type('#box', text); await page.click('#send');
    await until(async () => launches().length === before + 1 && await idle(id), 'reply to ' + text);
    return launches().at(-1);
  };

  // 1. Medium everywhere: a desktop, a phone with no saved picks, a browser whose saved pick for this conversation is a
  //    stale High (what showed before), and each again after a reload.
  const desk = await device(1440, 900, false);
  const phone = await device(390, 844, true);
  const stale = await device(1280, 800, false, sid => localStorage.setItem('pc-prefs-' + sid, JSON.stringify({ model: 'default', effort: 'high' })));
  for (const [page, name] of [[desk, 'desktop'], [phone, 'phone'], [stale, 'stale browser']]) {
    await chipSays(page, 'Medium', name);
    assert.doesNotMatch(await chip(page), /High/, name);
    await page.reload(); await page.waitForSelector('#c-model');
    await chipSays(page, 'Medium', name + ' after a reload');
  }
  assert.deepEqual(await modelPanel(desk).chosen(), { agent: null, model, effort: 'medium' }, 'the panel has Opus and Medium selected');
  await modelPanel(desk).close();

  // 2. Replies keep Medium: from the stale browser, then from Dot naming neither model nor effort.
  const web = await send(stale, 'carry on from the web');
  assert.deepEqual([web.model, web.effort], [model, 'medium'], 'the web reply ran Medium');
  n = launches().length;
  assert.equal((await dot('/voice/message', { id, text: 'carry on by voice', clientMessageId: randomUUID() })).status, 202);
  await until(async () => launches().length === n + 1 && await idle(id), 'Dot\'s follow-up');
  assert.deepEqual([launches().at(-1).model, launches().at(-1).effort], [model, 'medium'], 'Dot\'s follow-up ran Medium');

  // 3. An explicit change: Low picked on the desktop shows at once (pending), runs, and the phone shows it after a reload.
  await modelPanel(desk).effort('low');
  await chipSays(desk, 'Low', 'desktop after picking Low');
  const low = await send(desk, 'go quicker');
  assert.equal(low.effort, 'low');
  await chipSays(desk, 'Low', 'desktop after the Low reply');
  await phone.reload(); await phone.waitForSelector('#c-model');
  await chipSays(phone, 'Low', 'phone after the change');

  // 4. Default picked on purpose: back to Pocket's default, High, on both devices.
  await modelPanel(desk).effort('default');
  const back = await send(desk, 'back to the default');
  assert.equal(back.effort, 'high', 'Default picked on purpose runs the High default');
  await chipSays(desk, 'High', 'desktop after Default');
  await phone.reload(); await phone.waitForSelector('#c-model');
  await chipSays(phone, 'High', 'phone after Default');
  assert.equal((await owner('/session/' + id)).effective.chosen.effort, false);

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
  console.log('PASS: effective-picks-live-browser (Medium on three devices and after reloads, web and Dot replies keep it, explicit Low, Default back to High)');
} finally {
  await browser?.close();
  server.kill('SIGKILL');
  await serverExit;
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
