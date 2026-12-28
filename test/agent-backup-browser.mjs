// The backup model on the agent screens (docs/plans/agent-backup-model.md, 6): T50 with the switch on, T51 with it off.
// The profile form, the agent page, Settings and the run rows of a failed run with its finished backup use the real routes
// with the fake CLIs and fresh data. The other run and assignment states (modelLabel, backupOf, backupNote, backup,
// lastFailure, backupPending) come from a stubbed answer of GET /api/specialists/:agent, all on one page at once.
// POCKET_AGENT_BACKUP_SHOTS=<dir> saves screenshots; POCKET_DESIGN_SCANNER_BIN adds a design scan of each.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { clickControl, showSetting } from './ui-controls.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const shots = process.env.POCKET_AGENT_BACKUP_SHOTS;
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(key)));
const levels = ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort }));
const CODEX_LIST = [{ id: 'gpt-6-astra', displayName: 'GPT-6 Astra', supportedReasoningEfforts: levels },
  { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', supportedReasoningEfforts: levels }];
const secret = 'local-agent-backup-browser-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');

async function until(check, what) {
  for (let i = 0; i < 300; i++) { const result = await check(); if (result) return result; await sleep(50); }
  throw Error('Timed out waiting for ' + what);
}
// One server with its own data; `work` gets its address and an owner call. It is stopped before its folder is deleted.
async function withServer(env, work) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-agent-backup-browser-'));
  const dir = name => { const d = path.join(temp, name); fs.mkdirSync(d); return d; };
  const data = dir('data'), base = 'http://127.0.0.1:' + await freePort();
  const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv,
    HOME: dir('home'), PORT: new URL(base).port, POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_CLI_UPDATES: '0', POCKET_UPDATE_CHECK: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: dir('sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: dir('documents'),
    POCKET_TEST_CALLS: path.join(temp, 'calls'), POCKET_ACP_STORE: path.join(temp, 'acp-store'), POCKET_SPECIALISTS: '1', POCKET_SPECIALIST_TICK_MS: '150', POCKET_JOB_SETTLE_BOOT_MS: '600', POCKET_APPROVAL_MODE: 'review',
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), FAKE_CODEX_MODELS: JSON.stringify(CODEX_LIST), ...env } });
  const exited = new Promise(resolve => server.once('exit', resolve));
  let log = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log += chunk; });
  const call = async (route, body) => {
    const res = await fetch(base + '/api' + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body && JSON.stringify(body) });
    const answer = await res.json();
    assert.ok(res.ok, route + ' ' + res.status + ' ' + JSON.stringify(answer));
    return answer;
  };
  try {
    await until(() => fetch(base + '/api/health').then(res => res.ok).catch(() => false), 'the test server');
    await work({ base, call });
  } catch (error) {
    console.error(log.slice(-3000));
    throw error;
  } finally {
    server.kill('SIGKILL');
    await exited;
    killStrays(data);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

const PHONE = { width: 390, height: 844, touch: true }, DESKTOP = { width: 1440, height: 1000, touch: false };
const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, defaultViewport: null, args: ['--no-sandbox'] });
const errors = [];
async function openPage(base) {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.setBypassCSP(true); // axe is test-only and injected by Puppeteer.
  await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await page.emulateTimezone('America/New_York');
  // Straight over CDP: page.setViewport reloads the page when touch changes, and an unsaved form with it.
  const cdp = await page.createCDPSession();
  const size = async ({ width, height, touch }) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch, ...(touch && { maxTouchPoints: 1 }) });
    await page.waitForFunction((width, touch) => innerWidth === width && matchMedia('(pointer: coarse)').matches === touch, {}, width, touch);
  };
  await size(DESKTOP);
  // A stubbed answer for one agent's page, set with page.stub(id, change).
  let stubbed = null;
  page.stub = async (id, change) => { stubbed = { id, change }; await page.setRequestInterception(true); };
  page.on('request', async request => {
    if (!stubbed) return;
    if (request.method() !== 'GET' || new URL(request.url()).pathname !== '/api/specialists/' + stubbed.id) return request.continue();
    const answer = await fetch(request.url(), { headers: { cookie: 'pc_auth=' + cookie } }).then(res => res.json());
    await request.respond({ contentType: 'application/json', body: JSON.stringify(stubbed.change(answer)) });
  });
  const go = async (hash, selector) => { await page.goto('about:blank'); await page.goto(base + '/' + hash); await page.waitForSelector(selector); };
  const text = selector => page.$eval(selector, element => element.innerText);
  const waitForText = (selector, value) => page.waitForFunction((selector, value) => document.querySelector(selector)?.innerText.includes(value), {}, selector, value);
  const scan = async selector => {
    if (!await page.evaluate(() => Boolean(window.axe))) await page.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    const violations = await page.evaluate(async selector => (await axe.run(selector)).violations
      .map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target) })), selector);
    assert.deepEqual(violations, [], 'axe ' + selector);
  };
  // The named view at both widths, with the element that matters in sight.
  const shoot = async (name, selector) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (const [device, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
      await size(viewport);
      await page.$eval(selector, element => element.scrollIntoView({ block: 'center' }));
      await sleep(150);
      const { data } = await cdp.send('Page.captureScreenshot'); // page.screenshot puts Puppeteer's own viewport back
      fs.writeFileSync(path.join(shots, `${name}-${device}.png`), Buffer.from(data, 'base64'));
      const detector = process.env.POCKET_DESIGN_SCANNER_BIN;
      if (!detector) continue;
      const result = spawnSync(detector, ['detect', '--cdp', new URL(browser.wsEndpoint()).port, '--target', base, '--json'], { encoding: 'utf8' });
      if (result.error || result.status === 1) throw result.error || Error(result.stderr);
      fs.writeFileSync(path.join(shots, `design-${name}-${device}.json`), result.stdout);
    }
    await size(DESKTOP);
  };
  return { page, size, go, text, waitForText, scan, shoot };
}
const main = '#specialists-main', fields = main + ' .agent-backup';
const field = name => main + ` [name=${name}]`;
const backupSwitch = '[data-auto-key="agentBackup"]';
async function openBackupSetting(page, go) {
  await go('#/', '#settings');
  await clickControl(page, '#settings');
  await showSetting(page, backupSwitch);
}
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

try {
  await withServer({}, async ({ base, call }) => {
    const models = { claude: (await call('/claude/models')).models, codex: (await call('/codex/models')).models };
    const named = (engine, re) => models[engine].find(m => re.test(m.id));
    const astra = named('codex', /astra/), sol = named('codex', /sol/), opus = named('claude', /opus/);
    const { id } = await call('/specialists', { name: 'Mira', avatar: 'M', duty: 'Inventory checks', instructions: 'Count the sample shelves.', engine: 'claude', effort: 'high' });
    const settings = `#/agents/${id}?view=settings`;
    const profile = async () => (await call('/specialists/' + id)).profile;
    const { page, size, go, text, waitForText, scan, shoot } = await openPage(base);

    // ---- T51: with the switch off nothing on these pages mentions a backup ----
    await call(`/specialists/${id}/assignments`, { type: 'task', task: 'Count the first shelf.', repeat: 'now' });
    await until(async () => (await call('/specialists/' + id)).assignments[0].runs[0]?.status === 'done', 'a finished run');
    for (const [view, ready] of [['settings', '[data-archive-agent]'], ['dashboard', '.agent-dash-facts'], ['assignments', '.specialist-run'], ['history', '.specialist-run']]) {
      await go(`#/agents/${id}?view=${view}`, ready);
      await sleep(200);
      assert.doesNotMatch(await page.$eval(main, element => element.outerHTML), /backup/i, `T51: ${view} mentions a backup`);
    }
    await go(settings, '[data-archive-agent]');
    await shoot('off-form', field('engine'));
    await page.click('main [type=submit]');
    await page.waitForFunction(() => document.body.innerText.includes('Settings saved'));
    await go(`#/agents/${id}`, '.agent-dash-facts');
    await shoot('off-agent-page', '.agent-dash-facts');
    await go('#/agents', '[data-create-agent]');
    await page.click('[data-create-agent]');
    await page.waitForSelector('.specialist-sheet form');
    assert.equal(await page.$('.specialist-sheet .agent-backup'), null, 'T51: the create form');
    console.log('ok T51: with the switch off, the form, the agent page and the run rows show nothing about a backup');

    // ---- T50: the switch in Settings, then the form ----
    await openBackupSetting(page, go);
    await page.evaluate(() => loadSpecialistRoster(true)); // an answer from before the switch must not be reused
    await page.click(backupSwitch);
    await page.waitForSelector(backupSwitch + '[aria-pressed="true"]');
    assert.equal(await page.evaluate(() => loadSpecialistRoster().then(roster => roster.backupOn)), true);
    assert.equal(await page.$('[data-backup-engines]'), null, 'both engines: no extra line');
    await go(settings, fields);
    const options = name => page.$eval(field(name), select => [...select.options].map(option => option.text));
    const shown = name => page.$eval(field(name), select => !select.disabled && select.getClientRects().length > 0);
    const details = ['backupEngine', 'backupModel', 'backupEffort'];
    const save = async () => {
      await page.evaluate(() => document.querySelectorAll('.toast').forEach(toast => toast.remove()));
      const saved = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/profile'));
      await page.click('main [type=submit]');
      return saved;
    };
    await waitForText(field('backup'), `Default (${astra.label}, high)`);
    assert.deepEqual(await options('backup'), [`Default (${astra.label}, high)`, 'Choose a model', 'Off']);
    for (const name of details) assert.equal(await shown(name), false, name + ' waits for Choose a model');
    assert.equal(await page.$eval(fields + ' [data-backup-access]', note => note.hidden), true);
    await scan(fields);
    await shoot('form-default', field('backup'));
    // Default follows the engine and the level above it
    await page.select(field('effort'), 'low');
    await waitForText(field('backup'), `Default (${astra.label}, low)`);
    // the new words are also in a live line that is read out and not seen
    const live = () => page.$eval(fields + ' [data-backup-note]', note => [note.getAttribute('aria-live'), note.textContent, [...note.childNodes].every(node => node.className === 'vh')]);
    assert.deepEqual(await live(), ['polite', `Default backup: ${astra.label}, low.`, true]);
    await page.select(field('engine'), 'codex');
    await waitForText(field('backup'), `Default (${opus.label}`);
    assert.ok((await live())[1].startsWith(`Default backup: ${opus.label}, `));
    await go(settings, fields);
    // Full access is said
    if (await page.$(field('approvalMode') + ' option[value=full]')) {
      await page.select(field('approvalMode'), 'full');
      assert.match(await text(fields), /The backup also runs with Full access\./);
      await page.select(field('approvalMode'), '');
    }

    // Choose a model, with the keyboard only: the three selects follow in tab order
    await page.focus(field('backup'));
    await page.keyboard.type('Choose');
    await page.waitForFunction(selector => document.querySelector(selector).value === 'custom', {}, field('backup'));
    const reached = [];
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); reached.push(await page.evaluate(() => document.activeElement.name)); }
    assert.deepEqual(reached, details);
    assert.equal(await page.$eval(field('backupEngine'), select => select.value), 'codex', 'starts on the other engine');
    assert.deepEqual(await options('backupEngine'), ['Claude Code', 'Codex']);
    await page.waitForSelector(field('backupModel') + ` option[value="${sol.id}"]`);
    assert.equal((await options('backupModel'))[0], 'Newest');
    assert.deepEqual(await options('backupEffort'), ['Same as the agent', 'Low', 'Medium', 'High'], "the newest Astra's own levels");
    await page.select(field('backupModel'), sol.id);
    await page.select(field('backupEffort'), 'medium');
    await scan(fields);
    await shoot('form-choose', field('backupModel'));
    // 44px on touch, no sideways scroll
    await size(PHONE);
    for (const name of ['backup', ...details]) assert.ok((await page.$eval(field(name), select => select.getBoundingClientRect().height)) >= 44, name + ' is 44px on touch');
    assert.ok(await fits(page), 'the form fits a phone');
    await size(DESKTOP);
    assert.equal((await save()).status(), 200);
    let saved = await profile();
    assert.deepEqual([saved.backup, saved.backupEngine, saved.backupModel, saved.backupEffort], ['custom', 'codex', sol.id, 'medium']);
    await go(settings, fields);
    await page.waitForSelector(field('backupModel') + ` option[value="${astra.id}"]`);
    assert.deepEqual(await page.$$eval(fields + ' select', all => all.map(select => select.value)), ['custom', 'codex', sol.id, 'medium']);
    await go(`#/agents/${id}`, '.agent-dash-facts');
    await waitForText('.agent-dash-facts', `${sol.label}, medium`);
    // the same model as the agent's own is refused in the form
    await go(settings, fields);
    await page.select(field('backupEngine'), 'claude');
    await page.waitForSelector(field('backupModel') + ` option[value="${opus.id}"]`);
    await page.waitForSelector(field('model') + ` option[value="${opus.id}"]`);
    await page.select(field('model'), opus.id);
    await page.select(field('backupModel'), opus.id);
    assert.equal((await save()).status(), 400);
    await waitForText('main [role=alert]', "Choose a backup that differs from the agent's own model.");
    // a saved model that is no longer offered stays in the list and says so
    await call(`/specialists/${id}/profile`, { backup: 'custom', backupEngine: 'codex', backupModel: 'retired-model', backupEffort: '' });
    await go(settings, fields);
    await waitForText(field('backupModel'), 'retired-model (unavailable)');
    assert.equal(await page.$eval(field('backupModel'), select => select.value), 'retired-model');

    // Off
    await page.select(field('backup'), 'off');
    assert.match(await text(fields), /If a run fails, Pocket tells you and doesn't try another model\./);
    for (const name of details) assert.equal(await shown(name), false);
    assert.equal((await save()).status(), 200);
    saved = await profile();
    assert.deepEqual([saved.backup, saved.backupEngine, saved.backupModel], ['off', '', '']);
    await go(settings, fields);
    assert.equal(await page.$eval(field('backup'), select => select.value), 'off');
    await go(`#/agents/${id}`, '.agent-dash-facts');
    const backupFact = () => page.$$eval('.agent-dash-facts > div', rows => rows.map(row => [...row.children].map(cell => cell.innerText)).find(([label]) => label === 'Backup')?.[1]);
    assert.equal(await backupFact(), 'Off');
    // and back to Default
    await go(settings, fields);
    await page.select(field('backup'), '');
    assert.equal((await save()).status(), 200);
    assert.equal((await profile()).backup, '');
    await go(`#/agents/${id}`, '.agent-dash-facts');
    assert.equal(await backupFact(), `${astra.label}, high (default)`);
    assert.deepEqual((await page.$$eval('.agent-dash-facts dt', all => all.map(term => term.innerText))).slice(2, 4), ['Reasoning', 'Backup']);
    await scan('.agent-dash-facts');
    await shoot('agent-page', '.agent-dash-facts');

    // ---- the run rows of a real event: its run fails on Claude and its backup finishes on Codex ----
    const real = (await call('/specialists', { name: 'Odo', avatar: 'O', duty: 'Shelf checks', instructions: 'Count the sample shelves.', engine: 'claude' })).id;
    await call(`/specialists/${real}/assignments`, { type: 'task', task: 'Count the back shelf. __APIERR__', repeat: 'now' });
    const event = await until(async () => {
      const { runs } = (await call('/specialists/' + real)).assignments[0];
      return runs.length === 2 && runs.every(run => ['done', 'failed'].includes(run.status)) && runs;
    }, 'the failed run and its finished backup');
    const ran = event.find(run => run.backupOf), broke = event.find(run => !run.backupOf);
    assert.deepEqual([broke.status, broke.engine, ran.status, ran.engine, ran.backupOf], ['failed', 'claude', 'done', 'codex', broke.run]);
    assert.ok(broke.modelLabel && ran.conversation && ran.conversation !== broke.conversation);
    await go(`#/agents/${real}?view=history`, '.agent-backup-link');
    const row = status => text(`.specialist-run[data-run-status="${status}"]`);
    const backupRow = await row('done'), failedRow = await row('failed');
    assert.match(backupRow, new RegExp(`Completed · .+ · Backup: ${astra.label}`));
    assert.ok(backupRow.includes(`Ran on the backup because ${broke.modelLabel} failed: the model returned an error.`), backupRow);
    assert.match(failedRow, new RegExp(`Failed · .+ · ${broke.modelLabel}`));
    assert.ok(failedRow.includes('The model returned an error. The backup took over.'), failedRow);
    assert.doesNotMatch(failedRow, /API Error|Internal server error/, "the engine's own text is not on the row");
    await scan('[data-agent-rows]');
    await page.click('.agent-backup-link');
    await page.waitForFunction(id => decodeURIComponent(location.hash) === '#/chat/' + id, {}, ran.conversation);
    await page.waitForFunction(() => /^Count the back shelf\..*\(backup\)$/.test(document.querySelector('#ctitle')?.innerText));
    console.log('ok a real failed run and its real backup: the rows name the models and say why, and the link opens the backup run');

    // ---- T50: the labels of 6.3 and 6.4, from a stubbed answer: the states that are hard to produce ----
    const run = (n, more) => ({ run: 'run-' + n, status: 'done', outcome: 'done', conversation: 'conversation-' + n, engine: 'claude', startedAt: `2026-12-0${n}T14:00:00Z`, endedAt: `2026-12-0${n}T14:05:00Z`,
      summary: '', modelLabel: opus.label, ...more });
    const failed = { status: 'failed', outcome: 'error', summary: 'raw engine text' };
    const daily = (n, task, runs, more) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, type: 'task', task, repeat: 'daily', next: '2027-01-02T14:00:00Z', timeZone: 'America/New_York', paused: false, queued: 0, runs, ...more });
    const none = 'Usage limit reached. No backup ran: the backup is off for this agent.';
    const lastFailure = `Last run failed: usage limit reached on ${opus.label}. No backup ran: the backup is off for this agent.`;
    await page.stub(id, answer => ({ ...answer, chats: [], assignments: [
      daily(1, 'Count the sample shelves.', [
        run(4, { modelLabel: astra.label, engine: 'codex', backupOf: 'run-3', backupNote: `Ran on the backup because ${opus.label} failed: usage limit reached.`, summary: 'Counted 12 sample shelves.' }),
        run(3, { ...failed, backupNote: 'Usage limit reached. The backup took over.', backup: { state: 'started', run: 'run-4' } })]),
      daily(2, 'Check the sample totals.', [run(2, { ...failed, backupNote: none, backup: { state: 'none', run: null } })], { lastFailure }),
      daily(3, 'Tidy the sample list.', [run(1, { ...failed, backupNote: 'Usage limit reached. The backup is about to start.', backup: { state: 'pending' } })], { backupPending: true }),
    ] }));
    await go(`#/agents/${id}?view=history`, '.specialist-run');
    const rows = () => page.$$eval('.specialist-run', all => all.map(row => row.innerText));
    const [backup, first, off, waiting] = await rows();
    assert.match(backup, new RegExp(`Completed · Dec 4, 2026, 9:00\\sAM · Backup: ${astra.label}`));
    assert.ok(backup.indexOf('Ran on the backup because') < backup.indexOf('Counted 12 sample shelves.') && backup.includes('Counted 12'), 'the note is above the summary');
    assert.match(first, new RegExp(`Failed · Dec 3, 2026, 9:00\\sAM · ${opus.label}`));
    assert.match(first, /Usage limit reached\. The backup took over\./);
    assert.match(off, /No backup ran: the backup is off for this agent\./);
    assert.match(waiting, /The backup is about to start\./);
    for (const row of [first, off, waiting]) assert.ok(!row.includes('raw engine text'), 'the note replaces the summary of a failed run');
    const links = await page.$$eval('.agent-backup-link', all => all.map(link => [link.innerText, link.hash]));
    assert.deepEqual(links, [['Open the backup run', '#/chat/conversation-4']]);
    await size(PHONE);
    assert.ok((await page.$eval('.agent-backup-link', link => link.getBoundingClientRect().height)) >= 44);
    assert.ok(await fits(page), 'the runs fit a phone');
    // The backup's label does not fit beside the date here: it wraps with its separator, so no line ends in one.
    const wrap = await page.$eval('.specialist-run .agent-run-model', label => {
      const line = document.createRange(); line.selectNodeContents(label.previousSibling);
      return { below: label.getBoundingClientRect().top >= line.getBoundingClientRect().bottom - 1, label: label.innerText, before: label.previousSibling.textContent.trim() };
    });
    assert.deepEqual([wrap.below, wrap.label], [true, `· Backup: ${astra.label}`]);
    assert.doesNotMatch(wrap.before, /·$/);
    await size(DESKTOP);
    await scan('[data-agent-rows]');
    await shoot('runs', '.agent-backup-link');

    await go(`#/agents/${id}?view=assignments`, '.specialist-assignment');
    const item = n => `[data-agent-item$="${n}"]`, button = (n, action) => page.$eval(`${item(n)} [data-agent-action="${action}"]`, b => b.disabled).catch(() => null);
    assert.ok((await text(item(2))).includes(lastFailure));
    assert.deepEqual([await button(2, 'run'), await button(2, 'cancel')], [false, null]);
    assert.match(await text(item(3)), /Backup about to start/);
    assert.deepEqual([await button(3, 'run'), await button(3, 'cancel')], [true, false], 'Run now waits; Cancel run is there');
    await scan('[data-agent-rows]');
    await shoot('assignments', item(2));
    await page.close();
    console.log('ok T50: the three choices save and load, Default names the resolved model, the run and assignment labels appear, and the controls are 44px on touch');
  });

  // ---- no Codex: the extra help line in Settings, and an agent with nothing to fall back to; OpenRouter does not change that ----
  // A catalog without the model OpenCode lists, so a saved backup on it is one the menu no longer offers.
  const catalog = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'example/other', name: 'Other', supported_parameters: ['tools'] }] })); });
  await new Promise(resolve => catalog.listen(0, '127.0.0.1', resolve));
  catalog.unref();
  for (const openRouter of [false, true]) await withServer({ POCKET_OPENROUTER_MODELS_URL: `http://127.0.0.1:${catalog.address().port}/models`, POCKET_CODEX: '0', POCKET_AUTOMATION_AGENT_BACKUP: '1',
    ...(openRouter && { POCKET_ACP_ENABLE: '1', POCKET_ACP_CMD: process.execPath, POCKET_ACP_ARGS: path.join(repo, 'test/fake-acp.mjs') }) }, async ({ base, call }) => {
    const { page, go, text, waitForText, shoot } = await openPage(base);
    assert.deepEqual((await call('/specialists')).engines, openRouter ? ['claude', 'acp'] : ['claude']);
    await go('#/agents/sam-seo?view=settings', fields);
    await waitForText(field('backup'), 'Default (none)');
    assert.match(await text(fields), /No backup: the backup engine is not available\./);
    await openBackupSetting(page, go);
    await page.waitForSelector('[data-backup-engines]');
    assert.match(await text('[data-auto-group="agentBackup"]'), /Codex is not available here, so Claude Code agents have no default backup\./);
    await shoot(openRouter ? 'settings-no-codex' : 'settings-one-engine', '[data-backup-engines]');
    if (openRouter) {
      const gone = 'openrouter/meta-llama/llama-4-scout';
      await call('/acp/models'); // answers once OpenCode's own list was read
      await call('/specialists/sam-seo/profile', { backup: 'custom', backupEngine: 'acp', backupModel: gone });
      await go('#/agents/sam-seo?view=settings', fields);
      await page.waitForSelector(field('backupModel') + ' option[value="openrouter/example/other"]');
      assert.equal(await page.$eval(field('backupModel'), select => select.selectedOptions[0].text), gone + ' (unavailable)');
    }
    await page.close();
  });
  assert.deepEqual(errors, []);
  console.log('Agent backup form, agent page, runs, assignments and settings passed.');
} finally {
  await browser.close();
}
