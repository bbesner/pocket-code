// 1.182, in a real browser against the real server.mjs on temp data and fake CLIs.
// Display: the highlight colour keeps Orange, Blue and Purple, adds Custom (the browser's colour picker) and a
// Brightness slider that moves the accent, the tint behind your own messages and the text on it together. Every
// combination tried here keeps the contrast the presets keep, in light and dark, read from the rendered page.
// Agents: Default model and effort for Claude, Codex and Antigravity (1.184) save to the server and change what Default runs.
// At 390 and 1280. Screenshots go to POCKET_APPEARANCE_SHOTS when it is set. With POCKET_DESIGN_DETECT (the path of
// impeccable's launcher) its detector scans each pictured view, and the findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { clickControl, openSettingsPage } from './ui-controls.mjs';
import { modelPanel } from './model-panel.mjs';
import { freePort } from './free-port.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'appearance-defaults-live-')));
for (const d of ['documents', 'sessions', 'data', 'policy', 'work']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_APPEARANCE_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'appearance-defaults-live-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|ANTHROPIC)_/.test(k) && k !== 'CLAUDE_CONFIG_DIR'));
const CODEX_LIST = [{ id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }, { id: 'gpt-6-astra', displayName: 'GPT-6 Astra', supportedReasoningEfforts: ['low', 'medium', 'high'] }];
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), HOME: dir, POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_CLI_UPDATES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_CLAUDE_DISCOVERY: '0',
  POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_CLAUDE_MANAGED_DIR: path.join(dir, 'policy'), POCKET_DEFAULT_CWD: path.join(dir, 'work'), POCKET_TEST_CALLS: path.join(dir, 'calls'),
  POCKET_CLAUDE_MODEL: 'claude-opus-5-5[1m]', POCKET_CLAUDE_EFFORT: 'high', POCKET_CODEX_MODEL: 'gpt-6.1-sol',
  CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), FAKE_CODEX_MODELS: JSON.stringify(CODEX_LIST),
  POCKET_AGY_ENABLE: '1', POCKET_AGY_CMD: path.join(repo, 'test/fake-agy.mjs'), FAKE_AGY_STORE: path.join(dir, 'agy'), FAKE_AGY_SIGNED_OUT: path.join(dir, 'signed-out') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
const api = async (p, body) => { const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const detect = process.env.POCKET_DESIGN_DETECT || '', debugPort = detect && shots ? await freePort() : 0;
let browser = null;
try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  const started = await api('/new', { cwd: path.join(dir, 'work'), text: 'Please check the highlight colour behind this message.', clientMessageId: randomUUID() });
  assert.ok(started.id, 'a conversation to look at: ' + JSON.stringify(started));
  for (let i = 0; i < 100 && (await api(`/session/${started.id}`)).active; i++) await sleep(50);
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(debugPort ? ['--remote-debugging-port=' + debugPort] : [])] });
  const errors = [];
  // What the rendered page really shows: the four shades, and their contrast against the page, its surfaces and each other.
  const reading = page => page.evaluate(() => {
    const probe = document.createElement('span'); document.body.append(probe);
    const rgb = value => { probe.style.color = value; return getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number); };
    const css = getComputedStyle(document.documentElement), v = name => rgb(css.getPropertyValue(name).trim());
    const lum = c => { const [r, g, b] = c.map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const clay = v('--clay'), deep = v('--clay-deep'), bubble = v('--bubble-text'), on = v('--on-accent');
    const out = { clay: clay.join(), deep: deep.join(), bubble: bubble.join(), inline: document.documentElement.style.getPropertyValue('--clay'), accent: document.documentElement.dataset.accent, mode: document.documentElement.dataset.theme,
      pairs: { 'accent on the page': cr(clay, v('--bg')), 'accent on a surface': cr(clay, v('--surface')), 'accent on a raised surface': cr(clay, v('--raised')), 'button text on the accent': cr(on, clay), 'accent on the tint': cr(clay, deep), 'bubble text on the tint': cr(bubble, deep), 'page text on the tint': cr(v('--text'), deep) } };
    probe.remove(); return out;
  });
  const readable = (r, label) => { for (const [pair, ratio] of Object.entries(r.pairs)) assert.ok(ratio >= (pair.includes('text on the tint') ? 7 : 4.5), `${label}: ${pair} is ${ratio.toFixed(2)}:1`); };
  const setRange = (page, n) => page.$eval('#s-accent-level', (el, n) => { el.value = n; el.dispatchEvent(new Event('input', { bubbles: true })); }, n);
  const pickColour = (page, hex) => page.$eval('[data-accent-picker]', (el, hex) => { el.value = hex; el.dispatchEvent(new Event('input', { bubbles: true })); }, hex);
  const shot = async (page, name) => {
    if (!shots) return;
    await page.screenshot({ path: path.join(shots, name + '.png') });
    if (!debugPort) return;
    const r = spawnSync(detect, ['detect', '--json', '--cdp', String(debugPort), '--target', new URL(page.url()).host], { encoding: 'utf8', timeout: 120000 });
    fs.writeFileSync(path.join(shots, name + '-design.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error || 'no output') }));
  };
  const openDisplay = async page => { await clickControl(page, '#settings'); await page.waitForSelector('[data-settings-category=display]'); await openSettingsPage(page, 'display'); await page.waitForSelector('#s-accent-level'); };

  for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1280, 900]]) {
    const page = await browser.newPage(); await page.setViewport({ width, height });
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.evaluateOnNewDocument(() => {
      try { localStorage.setItem('pc-seenv', '1'); if (!localStorage.getItem('pc-theme')) localStorage.setItem('pc-theme', '"dark"'); } catch { }
      window.__pickerOpened = 0; HTMLInputElement.prototype.showPicker = function () { if (this.type === 'color') window.__pickerOpened++; };
    });
    await page.goto(base + '/#/'); await page.waitForSelector('#settings');
    await openDisplay(page);

    // As before: Orange, nothing set by the script, the slider in the middle.
    let r = await reading(page);
    assert.deepEqual([r.accent, r.inline, r.clay], ['clay', '', '217,119,87'], `${name}: Orange is app.css alone`);
    assert.deepEqual(await page.$$eval('.accent-controls button[data-accent]', els => els.map(e => [e.textContent.trim(), e.getAttribute('aria-pressed')])), [['Orange', 'true'], ['Blue', 'false'], ['Purple', 'false'], ['Custom', 'false']]);
    assert.deepEqual(await page.$eval('.accent-level', el => [el.querySelector('output').textContent, el.querySelector('[data-accent-level-reset]').hidden, el.querySelector('input').getAttribute('aria-valuetext')]), ['Standard', true, 'Standard']);
    readable(r, `${name} Orange`);
    const sizes = await page.$$eval('.accent-controls button[data-accent], #s-accent-level', els => els.map(e => Math.round(e.getBoundingClientRect().height)));
    assert.ok(sizes.every(h => h >= (name === 'phone' ? 44 : 36)), `${name}: controls keep their touch size (${sizes})`);
    await shot(page, `${name}-dark-orange`);

    // Brightness moves the accent, the tint behind your own messages and stays readable; Reset puts it back.
    const before = r;
    await setRange(page, 4); r = await reading(page);
    assert.ok(r.inline && r.clay !== before.clay && r.deep !== before.deep, `${name}: Brightness up changes the accent and the tint together`);
    assert.deepEqual(await page.$eval('.accent-level', el => [el.querySelector('output').textContent, el.querySelector('[data-accent-level-reset]').hidden]), ['+4', false]);
    assert.equal(await page.evaluate(() => localStorage.getItem('pc-accent-level')), '4');
    readable(r, `${name} Orange +4`); await shot(page, `${name}-dark-orange-up`);
    await setRange(page, -5); r = await reading(page); readable(r, `${name} Orange -5`);
    assert.equal(await page.$eval('.accent-level output', el => el.textContent), '\u22125');
    await page.click('[data-accent-level-reset]'); r = await reading(page);
    assert.deepEqual([r.inline, r.clay, r.deep], ['', before.clay, before.deep], `${name}: Reset is Orange as it was`);
    assert.equal(await page.$eval('[data-accent-level-reset]', el => el.hidden), true);

    // Custom opens the browser's colour picker, and a colour chosen there applies at once.
    await page.click('.accent-controls button[data-accent="custom"]');
    assert.equal(await page.evaluate(() => window.__pickerOpened), 1, `${name}: Custom opens the colour picker`);
    r = await reading(page); assert.equal(r.accent, 'custom'); readable(r, `${name} first custom colour`);
    await pickColour(page, '#00c2ff'); r = await reading(page);
    assert.equal(await page.$eval('.accent-controls button[data-accent="custom"]', el => el.getAttribute('aria-pressed')), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('pc-accent-custom')), '"#00C2FF"');
    readable(r, `${name} custom`); await shot(page, `${name}-dark-custom`);
    // Hard cases: every one stays readable at every step, in both colour modes, on the rendered page.
    for (const mode of ['dark', 'light']) {
      await page.select('#s-theme', mode);
      for (const hex of ['#ffe600', '#101060', '#ffffff', '#000000', '#ff0080', '#35a99b', '#7a7a7a'])
        for (const n of [-5, -2, 0, 3, 5]) { await pickColour(page, hex); await setRange(page, n); r = await reading(page); assert.equal(r.mode, mode); readable(r, `${name} ${mode} ${hex} at ${n}`); }
    }
    // The three presets move with Brightness too, in light mode.
    for (const key of ['clay', 'blue', 'purple']) for (const n of [-5, 5]) { await page.click(`.accent-controls button[data-accent="${key}"]`); await setRange(page, n); r = await reading(page); readable(r, `${name} light ${key} at ${n}`); }
    await pickColour(page, '#00c2ff'); await setRange(page, 3); await shot(page, `${name}-light-custom-up`);
    await page.select('#s-theme', 'dark');

    // Saved on this browser: a reload shows the same colour before the app starts, and the conversation uses it.
    const kept = await reading(page);
    await page.goto(base + '/#/chat/' + started.id); await page.reload(); await page.waitForSelector('.m-user');
    r = await reading(page); assert.deepEqual([r.accent, r.clay, r.deep], ['custom', kept.clay, kept.deep], `${name}: kept across a reload`);
    const bubble = await page.$eval('.m-user', el => { const c = getComputedStyle(el); return [c.backgroundColor, c.color]; });
    assert.deepEqual(bubble.map(c => c.match(/\d+/g).slice(0, 3).join()), [r.deep, r.bubble], `${name}: your own message wears the tint and its text`);
    await shot(page, `${name}-dark-custom-chat`);
    await page.evaluate(() => PocketTheme.setPreference('light')); await shot(page, `${name}-light-custom-chat`);
    await page.evaluate(() => { PocketTheme.setLevel(0); PocketTheme.setAccent('clay'); PocketTheme.setPreference('dark'); });
    r = await reading(page); assert.deepEqual([r.inline, r.clay], ['', '217,119,87'], `${name}: back on Orange nothing is left behind`);

    // Agents: Default model and effort.
    await page.goto(base + '/#/'); await page.waitForSelector('#settings');
    await clickControl(page, '#settings'); await page.waitForSelector('[data-settings-category=agents]'); await openSettingsPage(page, 'agents');
    await page.waitForFunction(() => !document.querySelector('#s-default-claude-model').disabled);
    const options = id => page.$eval(id, el => [...el.options].map(o => o.textContent));
    assert.equal((await options('#s-default-claude-model'))[0], 'Set on the server: Opus 5.5');
    assert.ok((await options('#s-default-claude-model')).includes('Sonnet 5.5'));
    assert.deepEqual(await options('#s-default-claude-effort'), ['Set on the server: High', 'Max', 'X-High', 'High', 'Medium', 'Low']);
    assert.deepEqual(await options('#s-default-codex-model'), ['Set on the server: GPT-6.1 Sol', 'GPT-6.1 Sol', 'GPT-6 Astra']);
    assert.deepEqual(await options('#s-default-codex-effort'), ["Codex's own setting", 'Ultra', 'Max', 'X-High', 'High', 'Medium', 'Low']);
    assert.deepEqual(await options('#s-default-antigravity-model'), ["Antigravity's own setting (Gemini 4 Neon)", 'Gemini 4 Neon', 'Gemini 3.8 Flash', 'Claude Opus 5.5']);
    assert.deepEqual(await options('#s-default-antigravity-effort'), ["The model's own setting (Medium)", 'X-High', 'High', 'Medium', 'Low']);
    assert.deepEqual(await page.$$eval('#s-defaults .voice-field', els => els.map(e => [e.firstChild.textContent, e.offsetHeight > 0])), ['Claude model', 'Claude effort', 'Codex model', 'Codex effort', 'Antigravity model', 'Antigravity effort'].map(x => [x, true]));
    await page.$eval('#s-defaults', el => el.scrollIntoView({ block: 'start' })); await shot(page, `${name}-agents-defaults`);
    const choose = async (id, value) => { await page.select(id, value); await page.waitForFunction(id => !document.querySelector(id).disabled, {}, id); };
    await choose('#s-default-claude-model', 'claude-sonnet-5-5'); await choose('#s-default-claude-effort', 'medium');
    assert.deepEqual((await api('/settings')).agentDefaults?.claude, { model: 'claude-sonnet-5-5', effort: 'medium' }, `${name}: saved on the server`);
    const models = await api('/claude/models'); assert.deepEqual([models.defaultLabel, models.defaultEffort], ['Sonnet 5.5', 'medium'], `${name}: Default now runs it`);
    assert.match(await page.$eval('#s-defaults-note', el => el.textContent), /^Chosen here, for every device\./);
    // A Codex model without Ultra does not offer Ultra as its default effort.
    await choose('#s-default-codex-model', 'gpt-6-astra');
    assert.deepEqual(await options('#s-default-codex-effort'), ["Codex's own setting", 'Max', 'X-High', 'High', 'Medium', 'Low']);
    await choose('#s-default-codex-effort', 'high');
    assert.deepEqual((await api('/codex/models')).defaultModel, 'gpt-6-astra');
    // Antigravity: a new model without the saved effort clears it and says so; a model with no levels has nothing to choose.
    await choose('#s-default-antigravity-effort', 'xhigh'); await choose('#s-default-antigravity-model', 'gemini-3.8-flash');
    assert.equal(await page.$eval('#s-default-antigravity-effort', el => el.value), '', `${name}: Flash has no X-High`);
    assert.ok(await page.evaluate(() => document.body.innerText.includes('That model has no X-High effort')), `${name}: the message says the effort was cleared`);
    assert.deepEqual(await options('#s-default-antigravity-effort'), ["The model's own setting (Low)", 'High', 'Medium', 'Low']);
    await choose('#s-default-antigravity-model', 'claude-opus-5-5');
    assert.deepEqual(await page.$eval('#s-default-antigravity-effort', el => [el.disabled, el.options[0].textContent, el.options.length]), [true, 'This model has no effort setting', 1]);
    await choose('#s-default-antigravity-model', 'gemini-3.8-flash'); await choose('#s-default-antigravity-effort', 'high');
    assert.deepEqual((await api('/settings')).agentDefaults?.antigravity, { model: 'gemini-3.8-flash', effort: 'high' }, `${name}: saved on the server`);
    await page.$eval('#s-defaults', el => el.scrollIntoView({ block: 'start' })); await shot(page, `${name}-agents-defaults-chosen`);
    // New on Antigravity names what Default now runs, without a reload.
    await page.evaluate(() => localStorage.setItem('pc-provider', 'antigravity')); await page.evaluate(() => { location.hash = '#/new'; });
    await page.waitForFunction(() => /Gemini 3\.8 Flash/.test(document.querySelector('#c-model')?.textContent || ''));
    const mp = modelPanel(page);
    assert.equal((await mp.modelRows())[0], 'Default | Gemini 3.8 Flash · Pocket default'); assert.match(await mp.effortNote(), /^High · Pocket default\./);
    await shot(page, `${name}-new-antigravity`); await mp.close();
    await page.evaluate(() => localStorage.setItem('pc-provider', 'claude'));
    await page.goto(base + '/#/'); await page.waitForSelector('#settings'); await clickControl(page, '#settings'); await page.waitForSelector('[data-settings-category=agents]'); await openSettingsPage(page, 'agents');
    await page.waitForFunction(() => !document.querySelector('#s-default-claude-model').disabled);
    // Signed out: the two lists cannot be changed, and the note says why.
    fs.writeFileSync(path.join(dir, 'signed-out'), ''); await api('/antigravity/models?fresh=1');
    await page.reload(); await page.waitForSelector('#settings'); if (!await page.$('#s-default-claude-model')) { await clickControl(page, '#settings'); await page.waitForSelector('[data-settings-category=agents]'); await openSettingsPage(page, 'agents'); }
    await page.waitForFunction(() => /Antigravity is not signed in on this server/.test(document.querySelector('#s-defaults-note')?.textContent || ''));
    assert.deepEqual(await page.$$eval('[data-default^="antigravity."]', els => els.map(e => e.disabled)), [true, true]);
    await page.$eval('#s-defaults', el => el.scrollIntoView({ block: 'start' })); await shot(page, `${name}-agents-defaults-signed-out`);
    fs.rmSync(path.join(dir, 'signed-out')); await api('/antigravity/models?fresh=1');
    await page.reload(); await page.waitForSelector('#settings'); if (!await page.$('#s-default-claude-model')) { await clickControl(page, '#settings'); await page.waitForSelector('[data-settings-category=agents]'); await openSettingsPage(page, 'agents'); }
    await page.waitForFunction(() => document.querySelector('#s-default-antigravity-model')?.disabled === false);
    // The first choice in each list goes back to the server's value.
    for (const id of ['#s-default-claude-model', '#s-default-claude-effort', '#s-default-codex-model', '#s-default-codex-effort', '#s-default-antigravity-model', '#s-default-antigravity-effort']) await choose(id, '');
    assert.equal((await api('/settings')).agentDefaults, null, `${name}: nothing is saved once every list is back on the server's`);
    assert.match(await page.$eval('#s-defaults-note', el => el.textContent), /^Nothing is chosen here/);
    await page.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('appearance-defaults-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
