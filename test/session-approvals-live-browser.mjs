import pkg from '../package.json' with { type: 'json' };
// Real-browser verification for versioned What's new and unified inline session approval cards (1.149).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sa-browser-'));
const data = path.join(temp, 'data');
const docsDir = path.join(temp, 'docs');
const home = path.join(temp, 'home');
const work = path.join(home, 'work');
const sessions = path.join(temp, 'sessions');
const callsFile = path.join(temp, 'calls');
const agyStore = path.join(temp, 'agy-store');
for (const dir of [data, docsDir, home, work, sessions, agyStore]) fs.mkdirSync(dir, { recursive: true });

const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-sa-browser-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(key)));
const voiceId = 'e'.repeat(32);
let voiceRequest = { id: voiceId, action: 'start_pocket_session', workspace: 'voice-test', session: null,
  full: true, chatScoped: true, expires: Math.floor(Date.now() / 1000) + 280 };
let voiceDecision;
const voiceSocket = path.join(temp, 'voice.sock');
const bridge = createServer(conn => {
  let input = '';
  conn.setEncoding('utf8');
  conn.on('data', chunk => {
    input += chunk;
    if (!input.includes('\n')) return;
    const { action, id, decision } = JSON.parse(input);
    let result = action === 'pocket.list' ? [] : null;
    if (voiceRequest && id === voiceId) {
      if (action === 'pocket.get') result = voiceRequest;
      if (action === 'pocket.decide') {
        voiceDecision = decision;
        voiceRequest = null;
        result = 'Decision recorded.';
      }
    }
    conn.end(JSON.stringify({ ok: true, result }) + '\n');
  });
});
await new Promise(resolve => bridge.listen(voiceSocket, resolve));

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: repo,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...env,
    HOME: home,
    PORT: new URL(base).port,
    POCKET_SKILLS: '0',
    POCKET_ENV_FILE: '',
    POCKET_AUTO_TITLES: '0',
    POCKET_PASSWORD: 'test-only',
    POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: sessions,
    POCKET_DATA_DIR: data,
    POCKET_DOCUMENTS_DIR: docsDir,
    POCKET_TEST_CALLS: callsFile,
    POCKET_UPDATE_CHECK: '0',
    POCKET_CODEX: '0',
    POCKET_SPECIALISTS: '1',
    POCKET_ALLOW_FULL_ACCESS: '1',
    POCKET_VOICE_APPROVAL_SOCKET: voiceSocket,
    POCKET_DEFAULT_APPROVAL_MODE: 'review',
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
    POCKET_AGY_ENABLE: '1',
    POCKET_AGY_CMD: path.join(repo, 'test/fake-agy.mjs'),
    FAKE_AGY_STORE: agyStore,
  },
});
const serverExit = new Promise(resolve => server.once('exit', resolve));
let serverLog = '';
server.stdout.on('data', c => { serverLog += c; });
server.stderr.on('data', c => { serverLog += c; });

const call = async (route, body, headers = { cookie: 'pc_auth=' + cookie, origin: base }) => {
  const res = await fetch(base + '/api' + route, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const answer = await res.json();
  assert.ok(res.ok, route + ' ' + res.status + ' ' + JSON.stringify(answer));
  return answer;
};

async function until(check, description) {
  for (let i = 0; i < 200; i++) {
    const result = await check();
    if (result) return result;
    await sleep(50);
  }
  throw Error('Timed out waiting for ' + description + '\n' + serverLog.slice(-1500));
}

const axePath = path.join(repo, 'node_modules/axe-core/axe.min.js');
let browser;
try {
  await until(() => fetch(base + '/api/health').then(r => r.ok).catch(() => false), 'server health');

  // Create a Full-access specialist and a Review-actions conversation
  const agent = await call('/specialists', {
    name: 'Supervisor', duty: 'Audit agents', instructions: 'Run nightly checks', avatar: '🛡️', approvalMode: 'full',
  });
  const started = await call('/new', { text: 'inline approval browser test __HANG__', cwd: work, approvalMode: 'review' });
  const sid = started.id;
  const runnerToken = await until(() => {
    try {
      const rows = fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      return rows.find(c => c.id === sid)?.runnerToken || null;
    } catch { return null; }
  }, 'runner token');
  const cliToken = fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
  const agentHeaders = { authorization: 'Bearer ' + cliToken, 'x-pocket-runner': runnerToken };

  // Propose one assignment and one profile change on the Full-access agent
  await call('/specialists/agent/prepare', {
    assignments: [{ agent: agent.id, task: 'Verify nightly backups', repeat: 'schedule', every: 2, unit: 'hour', hoursFrom: '08:00', hoursTo: '18:00', days: '1,2,3,4,5', timeZone: 'America/New_York', next: new Date(Date.now() + 3600_000).toISOString() }],
  }, agentHeaders);
  await call('/specialists/agent/propose-change', {
    id: agent.id, duty: 'Nightly fleet audit', approvalMode: 'review',
    instructions: 'Run nightly checks\nBefore drafting, check remittances: a payer remittance for an open invoice means it was paid and Books has not recorded it yet, so leave it out of the email and escalate it.',
  }, agentHeaders);

  browser = await puppeteer.launch({
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setBypassCSP(true);
  await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await page.setViewport({ width: 1440, height: 900 });

  // 1. Open the conversation and verify both inline approval cards render right inside the session
  await page.goto(base + '/#/chat/' + encodeURIComponent(sid));
  await page.waitForSelector('#session-approvals .sa-card');
  const cardTitles = await page.$$eval('#session-approvals .sa-card h2', els => els.map(e => e.textContent.trim()));
  assert.equal(cardTitles.length, 2, 'both inline cards visible: ' + JSON.stringify(cardTitles));
  assert.ok(cardTitles.some(t => t.includes('Approve autonomous assignment for Supervisor')));
  assert.ok(cardTitles.some(t => t.includes('Approve change to Supervisor')));
  const terms = await page.$eval('[data-sa-kind="agent-assignment"]', el => el.innerText);
  for (const part of ['Verify nightly backups', 'Every 2 hours', '8:00 AM to 6:00 PM', 'weekdays', 'First run', 'America/New_York', 'Review actions', 'Approve once'])
    assert.ok(terms.includes(part), part + ' missing from ' + terms);
  // 1.149: new instructions show whole, as a line diff plus the full text
  const diff = await page.$$eval('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-diff > span', els => els.map(e => [e.className, e.textContent]));
  assert.ok(diff.some(([c, s]) => c === 'sa-diff-add' && s.includes('leave it out of the email and escalate it.')), 'the added line is shown whole: ' + JSON.stringify(diff));
  assert.ok(diff.some(([c, s]) => c === 'sa-diff-same' && s.includes('Run nightly checks')), 'context line');
  assert.ok(await page.$('#session-approvals .sa-card[data-sa-kind="agent-change"] details.sa-full'), 'full new text');
  const shots = process.env.POCKET_SHOTS;
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await (await page.$('#session-approvals')).screenshot({ path: path.join(shots, 'cards-desktop.png') }); }

  // Run axe-core on the inline approval cards (desktop)
  await page.addScriptTag({ path: axePath });
  const axeDesktop = await page.evaluate(async () => {
    const r = await window.axe.run('#session-approvals');
    return r.violations.map(v => `${v.id}: ${v.help}`);
  });
  assert.deepEqual(axeDesktop, [], 'axe violations on inline approval cards (desktop)');

  // Check mobile viewport (390px) & no horizontal overflow
  await page.setViewport({ width: 390, height: 844, hasTouch: true });
  await sleep(100);
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(mobileOverflow, false, 'no horizontal overflow at 390px');
  const touchHeights = await page.$$eval('#session-approvals .sa-allow', els => els.map(e => Math.round(e.getBoundingClientRect().height)));
  for (const h of touchHeights) assert.ok(h >= 44, `touch target height ${h} >= 44`);
  if (!(await page.evaluate(() => Boolean(window.axe)))) { await page.waitForSelector('#session-approvals .sa-card'); await page.addScriptTag({ path: axePath }); }
  const axeMobile = await page.evaluate(async () => (await window.axe.run('#session-approvals')).violations.map(v => `${v.id}: ${v.help}`));
  assert.deepEqual(axeMobile, [], 'axe violations on inline approval cards (mobile)');
  if (shots) await (await page.$('#session-approvals')).screenshot({ path: path.join(shots, 'cards-mobile.png') });

  // Optional: run impeccable detector against the live rendered URL when requested
  if (process.env.POCKET_RUN_IMPECCABLE === '1') {
    const det = spawnSync(process.env.IMPECCABLE_BIN || '/home/ubuntu/.claude/skills/impeccable/scripts/impeccable', ['detect', '--json', base + '/#/chat/' + encodeURIComponent(sid)], { encoding: 'utf8' });
    console.log('IMPECCABLE_SCAN_EXIT=' + det.status);
    console.log(det.stdout.slice(0, 2000));
  }

  // Approve both directly from the inline cards in the session!
  await page.setViewport({ width: 1440, height: 900 });
  await page.waitForSelector('#session-approvals .sa-card[data-sa-kind="agent-assignment"] .sa-allow');
  await page.click('#session-approvals .sa-card[data-sa-kind="agent-assignment"] .sa-allow');
  await page.waitForFunction(() => document.querySelector('#session-approvals .sa-card[data-sa-kind="agent-assignment"] .sa-outcome')?.textContent?.includes('Approved'));

  await page.click('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-allow');
  await page.waitForFunction(() => document.querySelector('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-outcome')?.textContent?.includes('Change approved'));

  // Verify the backend actually updated the agent
  const after = await call('/specialists/' + encodeURIComponent(agent.id));
  assert.equal(after.assignments.length, 1);
  assert.equal(after.profile.duty, 'Nightly fleet audit');
  assert.equal(after.profile.approvalMode, 'review');
  assert.match(after.profile.instructions, /check remittances/);

  // 1b. Live SSE inline approval card inside an Antigravity conversation (no reload needed)
  const agyStarted = await call('/new', { provider: 'antigravity', text: 'switch supervisor access __HANG__ __NOASK__', cwd: work, approvalMode: 'review' });
  const agySid = agyStarted.id;
  const agyToken = await until(() => {
    for (const f of fs.readdirSync(agyStore)) {
      if (!f.startsWith('session-') || !f.endsWith('.json')) continue;
      try { const j = JSON.parse(fs.readFileSync(path.join(agyStore, f), 'utf8')); if (j.runnerToken) return j.runnerToken; } catch {}
    }
    return null;
  }, 'antigravity runner token');
  const agyHeaders = { authorization: 'Bearer ' + cliToken, 'x-pocket-runner': agyToken };
  await page.goto(base + '/#/chat/' + encodeURIComponent(agySid));
  await page.waitForSelector('#msgs');
  await sleep(250);
  // Propose switching the assignment from review -> full while the Antigravity chat is already open
  await call('/specialists/agent/propose-change', {
    id: agent.id, assignment: after.assignments[0].id, approvalMode: 'full',
  }, agyHeaders);
  await page.waitForSelector('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-allow');
  const agyTitle = await page.$eval('#session-approvals .sa-card[data-sa-kind="agent-change"] h2', e => e.textContent.trim());
  assert.ok(agyTitle.includes('Approve assignment change for Supervisor'), 'Antigravity inline card title: ' + agyTitle);
  await page.click('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-allow');
  await page.waitForFunction(() => document.querySelector('#session-approvals .sa-card[data-sa-kind="agent-change"] .sa-outcome')?.textContent?.includes('Change approved'));
  const afterAgy = await call('/specialists/' + encodeURIComponent(agent.id));
  assert.equal(afterAgy.assignments[0].approvalMode, 'full');
  await call(`/session/${encodeURIComponent(agySid)}/stop`, {});

  // 2. Verify Versioned What's new in Settings → Help & updates
  await page.evaluate(() => settingsSheet({ category: 'help', whatsNew: true }));
  await page.waitForSelector('#s-notes[open] .wn-release');
  const versions = await page.$$eval('#s-notes .wn-ver', els => els.map(e => e.textContent.trim()));
  assert.equal(versions[0], 'v' + pkg.version);
  assert.ok(versions.length >= 2, 'initial What\'s new lists recent releases: ' + JSON.stringify(versions));

  // Filter What's new via search box
  await page.type('#s-notes .wn-search', 'Cold handoff');
  const filteredVers = await page.$$eval('#s-notes .wn-ver', els => els.map(e => e.textContent.trim()));
  assert.ok(filteredVers.includes('v1.146.0'), 'search finds v1.146.0');
  assert.ok(!filteredVers.includes('v1.149.0'), 'search filters out non-matching versions');

  // Axe scan on Settings What's new
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const axeWhatsNew = await page.evaluate(async () => {
    const r = await window.axe.run('#s-notes');
    return r.violations.map(v => `${v.id}: ${v.help}`);
  });
  assert.deepEqual(axeWhatsNew, [], 'axe violations on versioned What\'s new');

  // A notification for a new launch has no conversation yet. The notification body
  // opens the exact request and leaves its decision to the owner.
  const voicePage = base + '/#/voice-approval/' + voiceId;
  await page.setViewport({ width: 390, height: 844, hasTouch: true });
  await page.goto(voicePage);
  const voiceCard = '.sheet[role="dialog"] .sa-card[data-sa-kind="voice-write"]';
  await page.waitForSelector(voiceCard + ' .sa-allow', { visible: true });
  assert.equal(voiceDecision, undefined);
  const text = await page.$eval(voiceCard, el => el.innerText);
  for (const term of ['Start a Pocket session', 'voice-test', 'Full access', 'MemStem and Pocket writes', 'Approve for 30 minutes'])
    assert.ok(text.includes(term), 'visible approval term: ' + term);
  assert.equal(await page.evaluate(() => document.activeElement.matches('.voice-approval-sheet')), true);
  await page.keyboard.press('Enter');
  assert.equal(voiceDecision, undefined, 'Enter from the initial dialog focus does not approve');
  assert.equal(await page.$eval(voiceCard, el => el.scrollWidth <= el.clientWidth + 1), true);
  const voiceHeights = await page.$$eval(voiceCard + ' button', els => els.map(el => el.getBoundingClientRect().height));
  assert.ok(voiceHeights.every(h => h >= 44), 'each voice action has a 44px touch target');
  await page.mouse.move(1, 1);
  await page.addScriptTag({ path: axePath });
  for (const theme of ['dark', 'light']) {
    const voiceAxe = await page.evaluate(async theme => {
      window.PocketTheme.setPreference(theme);
      const { violations } = await window.axe.run('.voice-approval-sheet');
      return violations.flatMap(v => v.nodes.map(node => [v.id, node.target.join(' '), node.failureSummary]));
    }, theme);
    assert.deepEqual(voiceAxe, [], 'axe violations on the mobile voice approval in ' + theme);
  }
  if (shots) await (await page.$('.sheet[role="dialog"]')).screenshot({ path: path.join(shots, 'voice-approval-mobile.png') });
  if (process.env.POCKET_SCAN_VOICE_APPROVAL === '1') {
    const port = new URL(browser.wsEndpoint()).port;
    const det = spawnSync(process.env.IMPECCABLE_BIN || '/home/ubuntu/ari/skills/impeccable/scripts/impeccable',
      ['detect', '--cdp', port, '--target', base, '--no-advisory'], { encoding: 'utf8' });
    console.log('Voice approval detector exit ' + det.status + '\n' + (det.stderr || det.stdout));
  }
  await page.click(voiceCard + ' .sa-allow');
  await page.waitForFunction(selector => document.querySelector(selector + ' .sa-outcome')?.textContent === 'Approved for 30 minutes.', {}, voiceCard);
  assert.equal(voiceDecision, 'allow');
  await page.goto(voicePage);
  await page.waitForFunction(() => document.querySelector('.sheet [role="status"]')?.textContent.includes('already answered or has expired'));
  assert.equal(await page.$(voiceCard), null);

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
  await call(`/session/${encodeURIComponent(sid)}/stop`, {});
  console.log('PASS: session-approvals-live-browser (inline approval cards + versioned What\'s new + axe desktop/mobile)');
} finally {
  await browser?.close();
  server.kill('SIGKILL');
  await serverExit;
  await new Promise(resolve => bridge.close(resolve));
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
