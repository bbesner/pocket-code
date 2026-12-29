// Jarvis control, the app on the real server with a stand-in Jarvis.
//
// Settings → Features has the switch. Once Jarvis gives a conversation control, its message box shows the strip (which
// device, what it last did, Activity, Take back control); Activity lists the tool's words; Take back control ends it and
// Jarvis is told at its next poll. Control that nothing uses ends, and the strip says why until it is closed.
//
// Screenshots go to POCKET_DESK_SHOTS (default /tmp/desk-shots), at 1440 and 390, dark and light. axe runs on the message
// box. With POCKET_DESIGN_DETECT (the path of impeccable's launcher) its detector scans the page at both widths, and the
// findings are written beside the screenshots. With POCKET_DESK_IDLE_MS (say 2500) the run checks the ended notice instead
// of the strip: test/desk-idle-live-browser.mjs is that run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, createHash } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { showSetting } from './ui-controls.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-live-')));
const home = path.join(dir, 'home'), data = path.join(dir, 'data');
for (const d of [home, data, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
const shots = process.env.POCKET_DESK_SHOTS || '/tmp/desk-shots'; fs.mkdirSync(shots, { recursive: true });
const secret = 'desk-live-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const KEY = 'f0'.repeat(32), PC = 'a1'.repeat(32);
const DEVICE = { name: 'Home office PC', platform: 'win32', version: '0.4.18', tools: ['status', 'list_windows', 'take_screenshot', 'act_in_app', 'open', 'run_command', 'say'] };

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
  POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'), POCKET_INBOX_RUNNER: '0', CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
  POCKET_VOICE_KEY_SHA256: createHash('sha256').update(KEY).digest('hex'), POCKET_VOICE_AGENTS: JSON.stringify({ [PC]: 'Jarvis (home office)' }),
  POCKET_TEST_IDLE_MS: process.env.POCKET_DESK_IDLE_MS || '600000', POCKET_DEFAULT_CWD: repo,
} });
let logs = ''; server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d);
const exited = new Promise(r => server.once('exit', r));
for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }

const call = async (p, body, headers = { cookie: 'pc_auth=' + cookie }) => {
  const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j };
};
const jarvis = (p, body) => call('/voice/desk' + p, body, { authorization: 'Bearer ' + KEY, 'x-pocket-voice-actor': PC });
const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

const detect = process.env.POCKET_DESIGN_DETECT || '', debugPort = detect ? await freePort() : 0;
const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(debugPort ? ['--remote-debugging-port=' + debugPort] : [])] });
const errors = [], t0 = Date.now();
let p = null, stop = false, grant = '';
try {
  const started = await call('/new', { provider: 'claude', cwd: repo, text: 'Tidy the Downloads folder on my PC', approvalMode: 'full' });
  const id = started.body.id; assert.ok(id, 'conversation started');
  for (let i = 0; ; i++) { const b = (await call('/session/' + id)).body; if (b && !b.active && b.state?.kind !== 'running') break; if (i > 400) throw new Error('the first reply did not end'); await sleep(50); }

  // The stand-in Jarvis: while it holds a grant it asks for commands and answers each one.
  (async () => {
    while (!stop) {
      if (!grant) { await sleep(100); continue; }
      const r = await jarvis(`/poll?grant=${grant}&wait=3`).catch(() => null);
      if (r?.body && r.body.live === false) { grant = ''; continue; }
      for (const m of r?.body?.msgs || []) if (m.type === 'do') await jarvis('/reply', { grant, id: m.id, ...(m.tool === 'run_command' ? { ok: false, code: 'blocked', error: 'Blocked for safety: SCREEN-QUOTE' } : { ok: true, text: 'Done.' }) });
      if (!r) await sleep(200);
    }
  })();
  const give = async () => { const r = await jarvis('/grant', { session: id, device: DEVICE }); assert.equal(r.status, 201, JSON.stringify(r.body)); grant = r.body.grant.id; return grant; };

  p = await browser.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', x => errors.push(x.message));
  await p.setBypassCSP(true); // the real server's CSP blocks the injected axe
  await p.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await p.setViewport({ width: 1440, height: 900 });
  const shot = async name => {
    await p.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => { }))));
    await p.evaluate(() => document.querySelector('#toast')?.classList.remove('show'));
    await sleep(120);
    await p.screenshot({ path: path.join(shots, name + '.png') });
  };
  const scan = async (name, scope = '#comp') => {
    if (!await p.evaluate(() => typeof axe !== 'undefined')) await p.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await p.evaluate(async s => (await axe.run(s)).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) })), scope), [], 'axe: ' + name);
    if (!detect) return;
    const r = spawnSync(detect, ['detect', '--json', '--cdp', String(debugPort), '--target', '/#/chat/'], { encoding: 'utf8', timeout: 120000 });
    fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error || 'no output') }));
    assert.notEqual(r.status, 1, 'the design detector could not scan ' + name + ': ' + (r.stderr || '').slice(0, 300));
  };
  const desk = () => p.setViewport({ width: 1440, height: 900 }), phone = () => p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const fits = sel => p.evaluate(s => {
    const strip = document.querySelector(s), bs = [...strip.querySelectorAll('button')].map(b => b.getBoundingClientRect()), box = strip.getBoundingClientRect();
    return { side: document.documentElement.scrollWidth > innerWidth, shown: bs.every(b => b.left >= 0 && b.right <= innerWidth && b.width > 0), inside: box.left >= 0 && box.right <= innerWidth, small: Math.round(Math.min(...bs.flatMap(b => [b.width, b.height]))) };
  }, sel);
  const text = sel => p.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim()).catch(() => '');

  console.log('Jarvis control: off until the owner switches it on in Settings → Features');
  await p.goto(base + '/#/chat/' + id); await p.waitForSelector('#box');
  assert.equal((await jarvis('/grant', { session: id, device: DEVICE })).body.code, 'desk_off');
  const ROW = '#s-features-list [data-feature="desk"]', SWITCH = ROW + ' #s-desk';
  await p.evaluate(() => settingsSheet({ category: 'features' })); await showSetting(p, SWITCH);
  await p.waitForSelector(SWITCH + ':not([disabled])');
  assert.equal(await p.$eval(SWITCH, b => b.getAttribute('aria-pressed')), 'false');
  assert.equal(await p.$eval(SWITCH, b => b.getAttribute('aria-label')), 'Jarvis control');
  assert.equal(await text(ROW + ' .feature-text'), 'Jarvis control Off. Turn on so you can give a conversation control of Jarvis on your PC, from Jarvis');
  await p.evaluate(s => document.querySelector(s).scrollIntoView({ block: 'center' }), SWITCH);
  await p.click(SWITCH);
  await p.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', {}, SWITCH);
  assert.match(await text(ROW + ' .feature-text .sub'), /^On: a conversation can use Jarvis on one of your devices after you choose Give Pocket control in Jarvis there/);
  assert.equal((await call('/me')).body.features.desk, true);
  await shot('settings-1440');
  await scan('settings-1440', '.settings-sheet');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.sheet'));

  // The ended notice needs a server whose idle time is seconds, which would end control in the middle of the steps
  // below; so a run with POCKET_DESK_IDLE_MS checks the notice and a run without it checks the rest.
  if (!process.env.POCKET_DESK_IDLE_MS) {
  console.log('Jarvis control: given from Jarvis, the message box shows which device, with Activity and Take back control');
  await p.goto(base + '/#/chat/' + id); await p.waitForSelector('#box');
  assert.equal(await p.$('.desk-live'), null, 'nothing until Jarvis gives control');
  await give();
  await p.waitForSelector('#attrow .desk-live');
  assert.equal(await text('#attrow .desk-live .n'), 'Controlling Jarvis on Home office PC');
  assert.deepEqual(await p.$$eval('#attrow .desk-live button', bs => bs.map(b => [b.innerText.trim(), b.getAttribute('aria-label') || ''])), [['Activity', ''], ['Take back control', 'Take back control of Jarvis on Home office PC']]);
  let f = await fits('#attrow .desk-live'); assert.deepEqual([f.side, f.shown, f.inside], [false, true, true]); assert.ok(f.small >= 36, 'targets with a mouse: ' + f.small);
  for (const mode of ['dark', 'light']) { await p.evaluate(m => PocketTheme.setPreference(m), mode); await shot('strip-1440-' + mode); await scan('strip-1440-' + mode); }

  console.log('Jarvis control: what the conversation does shows on the strip and in Activity, in the tool\'s words');
  await p.type('#box', 'Go on __HANG__'); await p.click('#send'); await p.waitForSelector('.workrow #stopb');
  const runner = await (async () => { for (let i = 0; ; i++) { const t = lines(path.join(dir, 'calls')).filter(c => c.id === id).at(-1)?.runnerToken; if (t && i > 5) return t; if (i > 300) throw new Error('no runner token'); await sleep(50); } })();
  const cli = fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
  const agent = body => call('/desk/agent', body, { authorization: 'Bearer ' + cli, 'x-pocket-runner': runner });
  for (const body of [{ tool: 'list_windows' }, { tool: 'open', args: { target: 'https://downloads.example.com/reports?id=7' } }, { tool: 'act_in_app', args: { target: 'Explorer', steps: [{ do: 'click_text', text: 'Downloads' }, { do: 'type', text: 'TYPED-SECRET' }] } }]) {
    const r = await agent(body); assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  // one Jarvis refuses: it is not the last thing done, and Activity lists it with what became of it
  const no = await agent({ tool: 'run_command', args: { command: 'del COMMAND-SECRET' } });
  assert.deepEqual([no.status, no.body.code], [409, 'blocked'], JSON.stringify(no.body));
  await p.waitForFunction(() => /did 2 steps in Explorer/.test(document.querySelector('#tabrow .desk-live')?.innerText || ''));
  assert.equal(await text('#tabrow .desk-live .n'), 'Controlling Jarvis on Home office PC · did 2 steps in Explorer');
  await p.click('#tabrow .desk-live [data-act=log]');
  await p.waitForSelector('.tab-sheet .tab-log li');
  assert.equal(await p.$eval('.tab-sheet h2', e => e.textContent), 'Jarvis activity');
  assert.equal(await text('.tab-sheet .sheet-name'), 'Jarvis on Home office PC');
  assert.match(await text('#desk-log-when'), /^In use since .+\. 3 actions, newest first\. 1 did not finish\.$/);
  assert.deepEqual(await p.$$eval('.tab-sheet .tab-log li', ls => ls.map(l => [l.querySelector('.did').textContent, l.querySelector('.on').textContent])),
    [['ran a command', 'blocked by Jarvis'], ['did 2 steps in Explorer', ''], ['opened downloads.example.com', ''], ['listed the open windows', '']]);
  for (const secret of ['TYPED-SECRET', 'COMMAND-SECRET', 'SCREEN-QUOTE']) assert.ok(!(await p.$eval('.tab-sheet', e => e.innerText)).includes(secret), secret);
  await shot('activity-1440'); await scan('activity-1440', '.tab-sheet');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  // closed and opened again on the same page: it opens every time, not only the first
  for (let i = 0; i < 2; i++) {
    await p.click('#tabrow .desk-live [data-act=log]'); await p.waitForSelector('.tab-sheet .tab-log li');
    assert.equal((await p.$$('.tab-sheet .tab-log li')).length, 4);
    await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  }
  await phone(); await p.waitForSelector('.desk-live [data-act=log]'); await p.click('.desk-live [data-act=log]'); await p.waitForSelector('.tab-sheet .tab-log li');
  await shot('activity-390'); await scan('activity-390', '.tab-sheet');
  f = await fits('.tab-sheet .tab-acts'); assert.deepEqual([f.side, f.shown], [false, true]); assert.ok(f.small >= 44, '44px targets on a phone: ' + f.small);
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  await p.waitForSelector('#tabrow .desk-live');
  f = await fits('#tabrow .desk-live'); assert.deepEqual([f.side, f.shown, f.inside], [false, true, true], 'fits at 390'); assert.ok(f.small >= 44, '44px targets on a phone: ' + f.small);
  for (const mode of ['light', 'dark']) { await p.evaluate(m => PocketTheme.setPreference(m), mode); await shot('strip-390-' + mode); await scan('strip-390-' + mode, '#tabrow'); }
  await p.setViewport({ width: 320, height: 700, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  f = await fits('#tabrow .desk-live'); assert.deepEqual([f.side, f.shown, f.inside], [false, true, true], 'fits at 320'); await shot('strip-320');
  await desk();

  console.log('Jarvis control: Take back control ends it at once, and Jarvis is told');
  const held = grant;
  await p.waitForSelector('#tabrow .desk-live [data-act=back]');
  await p.click('#tabrow .desk-live [data-act=back]');
  await p.waitForFunction(() => !document.querySelector('.desk-live'));
  assert.equal((await call('/desk/state?session=' + id)).body.grant, null);
  assert.deepEqual([(await agent({ tool: 'list_windows' })).status, (await agent({ tool: 'list_windows' })).body.code], [409, 'no_grant']);
  const told = await jarvis(`/poll?grant=${held}&wait=0`);
  assert.deepEqual([told.body.live, told.body.reason], [false, 'owner']);
  await p.click('#stopb').catch(() => { });
  await p.waitForSelector('#composer-actions');

  } else {
    console.log('Jarvis control: control nothing uses ends, and the message box says why until it is closed');
    await give();
    await p.waitForSelector('#attrow .desk-live.tab-idle');
    assert.equal(await text('#attrow .desk-live .n'), 'Control of Jarvis on Home office PC ended: not used for 1 hour. Give it again from Jarvis there.');
    assert.deepEqual(await p.$$eval('#attrow .desk-live button', bs => bs.map(b => b.getAttribute('aria-label'))), ['Dismiss']);
    for (const mode of ['dark', 'light']) { await p.evaluate(m => PocketTheme.setPreference(m), mode); await shot('ended-1440-' + mode); await scan('ended-1440-' + mode); }
    await phone(); await p.waitForSelector('#attrow .desk-live.tab-idle');
    const f = await fits('#attrow .desk-live'); assert.deepEqual([f.side, f.shown, f.inside], [false, true, true]); assert.ok(f.small >= 44, '44px on a phone: ' + f.small);
    await shot('ended-390'); await desk(); // leaving phone emulation loads the page again
    await p.waitForSelector('#attrow .desk-live [data-act=seen]');
    await p.click('#attrow .desk-live [data-act=seen]');
    await p.waitForFunction(() => !document.querySelector('.desk-live'));
    await p.reload(); await p.waitForSelector('#box'); await sleep(800);
    assert.equal(await p.$('.desk-live'), null, 'still gone after a reload');
  }

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, deskLive: true, seconds: Math.round((Date.now() - t0) / 1000), screenshots: shots }));
} catch (x) { await p?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => { }); console.error('Page URL:', p?.url(), 'Page errors:', errors); console.error('Server log tail:', logs.slice(-1500)); throw x; }
finally { stop = true; await browser.close(); server.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
