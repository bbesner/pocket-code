// 1.161.1, real browser, the 2026-12-12 report: a Codex conversation started on a computer with GPT Astra picked, under a
// Pocket default of GPT Sol, then opened on a phone. The phone's chip says Astra, with no saved pick and with a stale Sol
// pick saved in that browser (for the conversation and as that browser's last Codex pick); a typed reply and a tap on a
// suggested reply both run Astra; a change made on purpose on one device shows and runs on the other; and a conversation
// from before the record (only its rollout says Astra) is shown and kept the same way.
// The server runs on its own temp data, files, session folders and Codex home with the fake Codex.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { modelPanel } from './model-panel.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-picks-devices-'));
const data = path.join(temp, 'data'), docsDir = path.join(temp, 'docs'), home = path.join(temp, 'home'), work = path.join(home, 'work'), sessions = path.join(temp, 'sessions'), codexHome = path.join(temp, 'codex-home');
const callsFile = path.join(temp, 'calls');
for (const dir of [data, docsDir, home, work, sessions, codexHome]) fs.mkdirSync(dir, { recursive: true });

const SOL = 'gpt-6-sol', ASTRA = 'gpt-6-astra';
const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-picks-devices-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(k)));
const serverEnv = { ...env, HOME: home, PORT: new URL(base).port, POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
  POCKET_SESSION_ROOT: sessions, POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docsDir, POCKET_TEST_CALLS: callsFile, POCKET_UPDATE_CHECK: '0',
  CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), CODEX_HOME: codexHome,
  POCKET_CODEX_MODEL: SOL, POCKET_CODEX_EFFORT: 'high',
  FAKE_CODEX_MODELS: JSON.stringify([{ id: ASTRA, displayName: 'GPT-6 Astra' }, { id: SOL, displayName: 'GPT-6 Sol' }]) };

let server, serverExit, serverLog = '';
const boot = async () => {
  server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: serverEnv });
  serverExit = new Promise(resolve => server.once('exit', resolve));
  server.stdout.on('data', c => { serverLog += c; });
  server.stderr.on('data', c => { serverLog += c; });
  await until(() => fetch(base + '/api/health').then(r => r.ok).catch(() => false), 'server health');
};
const halt = async () => { server.kill(); await serverExit; };

const owner = async (route, body) => {
  const res = await fetch(base + '/api' + route, { method: body !== undefined ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie, origin: base }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  assert.ok(res.status < 300, route + ' ' + res.status + ' ' + JSON.stringify(out));
  return out;
};
async function until(check, description, tries = 240) {
  for (let i = 0; i < tries; i++) { const result = await check(); if (result) return result; await sleep(50); }
  throw Error('Timed out waiting for ' + description + '\n' + serverLog.slice(-1500));
}
const turns = () => { try { return fs.readFileSync(callsFile + '.codex', 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const idle = async id => !(await owner('/session/' + encodeURIComponent(id))).active;
const ran = t => [t.model, t.effort];

let browser;
try {
  await boot();
  // The computer: New conversation on Codex with Astra picked at Extra high (what its app sends).
  let n = turns().length;
  const id = (await owner('/new', { cwd: work, provider: 'codex', model: ASTRA, effort: 'xhigh', text: 'Start the skill work', clientMessageId: randomUUID() })).id;
  await until(async () => turns().length === n + 1 && await idle(id), 'the first reply');
  assert.deepEqual(ran(turns().at(-1)), [ASTRA, 'xhigh']);
  await owner(`/session/${encodeURIComponent(id)}/pin`, { pinned: true });

  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const device = async (sid, width, height, touch, seed) => {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    if (seed) { await page.goto(base + '/#/'); await page.evaluate(seed, sid, SOL); }
    await page.goto(base + '/#/chat/' + encodeURIComponent(sid));
    await page.waitForSelector('#c-model');
    return page;
  };
  const chip = page => page.evaluate(() => document.querySelector('#c-model')?.textContent.replace(/\s+/g, ' ').trim() || '');
  const chipSays = async (page, word, what) => until(async () => (await chip(page)).includes(word), `${what}: chip says ${word}`).catch(async e => { throw Error(e.message + '\nchip: ' + await chip(page)); });
  const reload = async page => { await page.reload(); await page.waitForSelector('#c-model'); };
  const send = async (page, sid, text) => {
    const before = turns().length;
    await page.click('#box'); await page.type('#box', text); await page.click('#send');
    await until(async () => turns().length === before + 1 && await idle(sid), 'reply to ' + text);
    return turns().at(-1);
  };

  // 1. The phone, a browser that has never seen this conversation, and one whose saved picks say Sol (for this
  //    conversation, and every pc-* key this browser keeps a last Codex pick under): all say Astra, also after a reload.
  const phone = await device(id, 390, 844, true);
  const stale = await device(id, 412, 915, true, (sid, sol) => {
    localStorage.setItem('pc-prefs-' + sid, JSON.stringify({ model: sol, effort: 'high' }));
    for (const k of ['pc-prefs-new', 'pc-prefs-new-codex', 'pc-engine-pick-codex', 'pc-pick-codex']) localStorage.setItem(k, JSON.stringify({ model: sol, effort: 'high' }));
  });
  for (const [page, name] of [[phone, 'phone'], [stale, 'phone with a stale Sol pick']]) {
    await chipSays(page, 'Astra', name);
    assert.doesNotMatch(await chip(page), /Sol/, name);
    await reload(page);
    await chipSays(page, 'Astra', name + ' after a reload');
  }
  // a second computer that never saw it: the panel has the same two selected
  const desk = await device(id, 1440, 900, false);
  await chipSays(desk, 'Astra', 'another computer');
  assert.deepEqual(await modelPanel(desk).chosen(), { agent: null, model: ASTRA, effort: 'xhigh' }, 'the panel has Astra and Extra high selected');
  await modelPanel(desk).close();

  // 2. A typed reply from each phone runs Astra, and so does a tap on a suggested reply.
  assert.deepEqual(ran(await send(stale, id, 'carry on from the other phone')), [ASTRA, 'xhigh'], 'a stale saved Sol pick did not switch it');
  assert.deepEqual(ran(await send(phone, id, 'and from the phone __CHOICES__')), [ASTRA, 'xhigh'], 'the phone\'s reply stayed on Astra');
  await reload(phone);
  n = turns().length;
  await phone.waitForSelector('.choices:not([hidden]) .choice');
  const first = await phone.$$('.choices:not([hidden]) .choice');
  await first.at(-1).click();
  if (turns().length === n) await phone.click('#send').catch(() => { }); // a tap that fills the box instead of sending
  await until(async () => turns().length === n + 1 && await idle(id), 'the suggested reply');
  assert.deepEqual(ran(turns().at(-1)), [ASTRA, 'xhigh'], 'a suggested-reply tap stayed on Astra');
  assert.match(turns().at(-1).text, /Not yet/);
  await chipSays(phone, 'Astra', 'phone after its replies');

  // 3. A change made on purpose on one device runs, and the other shows it.
  await reload(desk);
  await modelPanel(desk).model(SOL);
  await chipSays(desk, 'Sol', 'after picking Sol');
  assert.deepEqual(ran(await send(desk, id, 'use Sol from here')), [SOL, 'xhigh'], 'the pick applied; the effort, not touched, stayed');
  await reload(phone);
  await chipSays(phone, 'Sol', 'the phone after the change');
  assert.deepEqual(ran(await send(phone, id, 'still Sol')), [SOL, 'xhigh']);

  // 4. A conversation from before 1.161.1: no record, and its rollout says Astra at Extra high. After the release (a
  //    restart) a phone that never saw it shows Astra and its reply runs Astra.
  n = turns().length;
  const old = (await owner('/new', { cwd: work, provider: 'codex', model: ASTRA, effort: 'xhigh', text: 'An older conversation', clientMessageId: randomUUID() })).id;
  await until(async () => turns().length === n + 1 && await idle(old), 'the older conversation\'s reply');
  await owner(`/session/${encodeURIComponent(old)}/pin`, { pinned: true });
  await halt();
  const metaFile = path.join(data, 'session-meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.ok(meta[old].effective, 'recorded');
  delete meta[old].effective; fs.writeFileSync(metaFile, JSON.stringify(meta));
  const day = path.join(codexHome, 'sessions', '2026', '12', '12'); fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-12-12T18-53-38-${old.replace(/^cx:/, '')}.jsonl`), JSON.stringify({ timestamp: new Date().toISOString(), type: 'turn_context', payload: { cwd: work, model: ASTRA, effort: 'xhigh' } }) + '\n');
  await boot();
  const later = await device(old, 390, 844, true);
  await chipSays(later, 'Astra', 'an older conversation on a phone');
  assert.doesNotMatch(await chip(later), /Sol/);
  assert.deepEqual(ran(await send(later, old, 'pick this up on the phone')), [ASTRA, 'xhigh'], 'the older conversation stayed on Astra');

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
  console.log('PASS: effective-picks-devices-live-browser (Astra on a phone with and without a stale Sol pick, typed and suggested replies keep it, a change on purpose carries over, an older conversation keeps its rollout\'s model)');
} finally {
  await browser?.close();
  server?.kill('SIGKILL');
  await serverExit;
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
