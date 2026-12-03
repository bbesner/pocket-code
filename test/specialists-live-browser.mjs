// The owner flows use the real routes and static frontend, with a fake CLI and fresh data.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-agents-browser-'));
const data = path.join(temp, 'data');
const home = path.join(temp, 'home');
const sessions = path.join(temp, 'sessions');
for (const dir of [data, home, sessions]) fs.mkdirSync(dir);
const base = 'http://127.0.0.1:' + await freePort();
const secret = 'local-agents-browser-test';
const expires = String(Date.now() + 3_600_000);
const cookie = expires + '.' + createHmac('sha256', secret).update(expires).digest('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(key)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: new URL(base).port, POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: sessions, POCKET_APPROVAL_MODE: 'review',
  POCKET_DATA_DIR: data, POCKET_TEST_CALLS: path.join(temp, 'calls'), POCKET_UPDATE_CHECK: '0',
  POCKET_CODEX: '0', POCKET_SPECIALISTS: '1', POCKET_SPECIALIST_TICK_MS: '150',
  CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
} });
const serverExit = new Promise(resolve => server.once('exit', resolve));
let serverLog = '';
server.stdout.on('data', chunk => { serverLog += chunk; });
server.stderr.on('data', chunk => { serverLog += chunk; });

const call = async (route, body, headers = { cookie: 'pc_auth=' + cookie }) => {
  const res = await fetch(base + '/api' + route, { method: body ? 'POST' : 'GET', headers: {
    'content-type': 'application/json', ...headers,
  }, body: body ? JSON.stringify(body) : undefined });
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
  throw Error('Timed out waiting for ' + description);
}
const shots = process.env.POCKET_SPECIALIST_BROWSER;
let browser;
try {
  await until(() => fetch(base + '/api/health').then(res => res.ok).catch(() => false), 'fixture server');
  await call('/settings', { inbox: true });
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome',
    headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setBypassCSP(true); // axe is test-only and injected by Puppeteer.
  await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await page.emulateTimezone('America/New_York');
  await page.setViewport({ width: 1440, height: 900 });
  const go = hash => page.goto(base + '/' + hash);
  const dialog = '.specialist-sheet[role="dialog"]';
  const waitForText = (selector, value) => page.waitForFunction((selector, value) =>
    document.querySelector(selector)?.innerText.includes(value), {}, selector, value);
  const fill = (selector, value) => page.$eval(selector, (field, value) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  const valueOf = selector => page.$eval(selector, field => field.value);
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForSelector(dialog, { hidden: true }); };
  const scan = async selector => {
    await page.waitForFunction(selector => document.querySelector(selector)?.getAnimations().every(animation =>
      animation.playState === 'finished'), {}, selector);
    if (!await page.evaluate(() => Boolean(window.axe)))
      await page.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    const violations = await page.evaluate(async selector => (await axe.run(selector)).violations
      .map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target) })), selector);
    assert.deepEqual(violations, [], 'axe ' + selector);
  };
  const shot = async name => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, name + '.png') });
    const detector = process.env.POCKET_DESIGN_SCANNER_BIN;
    if (detector) {
      const port = new URL(browser.wsEndpoint()).port;
      const scan = spawnSync(detector, ['detect', '--cdp', port, '--target', base, '--json'], { encoding: 'utf8' });
      if (scan.error || scan.status === 1) throw scan.error || Error(scan.stderr);
      fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), scan.stdout);
    }
  };

  await go('#/agents');
  await page.waitForSelector('[data-create-agent]');
  await waitForText('#specialists-main', 'Sam');
  await scan('#specialists-main');
  await shot('roster-desktop');
  await page.click('[data-create-agent]');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'name');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  assert.ok(await page.evaluate(() => document.activeElement.matches('.sheet-close')));
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  assert.ok(await page.evaluate(() => document.activeElement.matches('.specialist-sheet [type="submit"]')));
  await close();
  assert.ok(await page.evaluate(() => document.activeElement.matches('[data-create-agent]')));
  await page.click('[data-create-agent]');
  await scan(dialog);
  await shot('create-desktop');
  await fill(dialog + ' [name=name]', 'Mira');
  await fill(dialog + ' [name=duty]', 'Inventory checks');
  await fill(dialog + ' [name=avatar]', '🧭');
  await fill(dialog + ' [name=instructions]', 'Summarize the inventory fixture and cite the source.');
  const model = await page.$eval(dialog + ' [name=model]', select => select.options[1]?.value);
  assert.ok(model, 'an offered Claude model is available');
  await page.select(dialog + ' [name=model]', model);
  await page.select(dialog + ' [name=effort]', 'high');
  await page.click(dialog + ' [type=submit]');
  await waitForText('[data-agent-name]', 'Mira');
  const agentRoute = new URL(page.url()).hash;
  const agent = agentRoute.split('/').at(-1);
  assert.match(agent, /^[a-f\d-]{36}$/);
  const agentApi = '/specialists/' + agent;
  assert.ok(fs.statSync(path.join(data, 'agents', agent)).isDirectory());
  const dashboard = '[data-agent-rows="dashboard"]';
  await waitForText(dashboard, 'No upcoming assignments.');
  await waitForText('.agent-dash-facts', model);
  await waitForText('.agent-dash-facts', 'High');
  await page.click('main a[href$="view=chat"]');
  await page.waitForSelector('.agent-first [name=question]');
  await fill('.agent-first [name=question]', 'Unsent inventory question');
  await page.click('[data-agent-more]');
  await page.click('a[href$="view=settings"]');
  await page.waitForSelector('[data-archive-agent]');
  await fill('main [name=name]', 'Mira Inventory');
  await page.select('main [name=model]', '');
  await page.click('main [type=submit]');
  await waitForText('[data-agent-name]', 'Mira Inventory');
  assert.equal(new URL(page.url()).hash, agentRoute + '?view=settings');
  assert.equal((await call(agentApi)).profile.model, '');

  await go(agentRoute + '?view=chat');
  await page.waitForSelector('.agent-first [name=question]');
  assert.equal(await valueOf('.agent-first [name=question]'), 'Unsent inventory question');
  await fill('.agent-first [name=question]', '');

  const proposal = new URLSearchParams({ assign: '1', agent, task: 'Audit the inventory fixture' });
  const source = (await call('/new', { text: '__FILE__ /#/agents?' + proposal, cwd: home })).id;
  const other = (await call('/new', { text: 'Backup source for this test', cwd: home })).id;
  for (const id of [source, other]) await until(async () => {
    const session = await call('/session/' + id);
    return !session.active && session.messages.some(message => message.role === 'assistant');
  }, 'source fixture conversation to settle');
  // Pocket omits scratch conversations from its source list unless the owner pins them.
  for (const id of [source, other]) await call('/session/' + id + '/pin', { pinned: true });
  await go('#/chat/' + source);
  await page.waitForSelector('#msgs a[href*="assign=1"]', { visible: true });
  await page.evaluate(source => setPrefs(source, { ...getPrefs(source), approvalMode: 'full', approvalModeSource: 'user' }), source);
  await fill('#box', 'Keep this unfinished draft.');
  assert.equal(await page.evaluate(source => loadDraft(source), source), 'Keep this unfinished draft.');
  // Switching horizontal lists keeps the chat, its composer and the tab strip in place.
  await page.click('[data-rail-view="agents"]');
  await waitForText('#rail .rail-agents', 'Mira Inventory');
  assert.equal(await page.$eval('[data-rail-view="agents"]', b => b.getAttribute('aria-pressed')), 'true');
  assert.equal(new URL(page.url()).hash, '#/chat/' + source);
  assert.equal(await valueOf('#box'), 'Keep this unfinished draft.');
  await scan('#rail .rail-agents');
  await shot('agents-list-beside-chat');
  const row = '#rail [data-open-agent="' + agent + '"]';
  const pane = '#panes .split-pane:not([hidden]) iframe';
  const agentPane = async () => (await page.waitForSelector(pane)).contentFrame();
  const newTab = async (selector, opener = page) => {
    const opened = browser.waitForTarget(target => target.type() === 'page' && target.url().startsWith(base + '/?solo=1'), {timeout: 8000});
    await opener.click(selector);
    return (await opened).page();
  };
  await page.click(row);
  const firstPane = await agentPane();
  await firstPane.waitForSelector(dashboard);
  assert.equal(await firstPane.$eval('[data-agent-name] .specialist-avatar', e => e.textContent), '🧭');
  assert.equal(await valueOf('#box'), 'Keep this unfinished draft.');
  await page.click(row);
  assert.equal(await page.$$eval(pane, frames => frames.length), 1);
  await firstPane.click('main a[href*="view=chat"]');
  await firstPane.waitForSelector('.agent-first [name=question]');
  assert.equal(await firstPane.$eval('.agent-first [name=approvalMode]', field => field.value), 'full');
  const explicitTab = await newTab('#rail a[aria-label="Open Mira Inventory in a new browser tab"]');
  await explicitTab.waitForSelector(dashboard);
  await explicitTab.close();
  await firstPane.click('#pane-close');
  await page.waitForSelector(pane, {hidden:true});
  await page.evaluate(() => settingsSheet({category:'agents'}));
  await page.waitForSelector('#s-agents-open', {visible:true});
  await page.select('#s-agents-open','window');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector(row);
  const preferredTab = await newTab(row);
  await preferredTab.waitForSelector(dashboard);
  await preferredTab.close();
  await page.evaluate(() => settingsSheet({category:'agents'}));
  await page.select('#s-agents-open','beside');
  await page.keyboard.press('Escape');
  assert.equal(new URL(page.url()).hash, '#/chat/' + source);
  assert.equal(await valueOf('#box'), 'Keep this unfinished draft.');
  await page.waitForSelector('#msgs a[href*="assign=1"]');
  await page.locator('#msgs a[href*="assign=1"]').click();
  await page.waitForSelector(dialog + ' [name=source]');
  assert.equal(new URL(page.url()).hash, '#/chat/' + source);
  assert.equal(await valueOf(dialog + ' [name=agent]'), agent);
  assert.equal(await valueOf(dialog + ' [name=task]'), 'Audit the inventory fixture');
  assert.equal(await valueOf(dialog + ' [name=source]'), source);
  assert.equal(await valueOf(dialog + ' [name=approvalMode]'), 'full');
  await page.waitForSelector(dialog + ' [name=source] option[value="' + other + '"]');
  await page.select(dialog + ' [name=source]', other);
  assert.equal(await valueOf(dialog + ' [name=approvalMode]'), 'review');
  await page.select(dialog + ' [name=approvalMode]', 'full');
  await page.select(dialog + ' [name=source]', source);
  await page.select(dialog + ' [name=repeat]', 'schedule');
  await page.select(dialog + ' [name=timeZone]', 'America/New_York');
  await waitForText(dialog + ' [data-agent-preview]', '9:00 AM every day');
  await page.click(dialog + ' [data-add-time]');
  await fill(dialog + ' [data-pattern="times"] .agent-time:last-child [data-time]', '17:30');
  await waitForText(dialog + ' [data-agent-preview]', '9:00 AM and 5:30 PM every day');
  await scan(dialog);
  await shot('schedule-desktop');
  await page.select(dialog + ' [name=repeat]', 'inbox');
  await fill(dialog + ' [name=eventMatch]', 'Inventory fixture 17');
  await scan(dialog);
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog, { hidden: true });
  await waitForText('[data-specialist-source]', 'Waiting for a matching Inbox Watch entry');
  assert.equal(await valueOf('#box'), 'Keep this unfinished draft.');
  const inboxAssignment = (await call(agentApi)).assignments[0];
  assert.equal(inboxAssignment.source, source);
  assert.equal(inboxAssignment.approvalMode, 'full');

  // The linked source stays on screen while the new chat and the event-triggered run use independent native conversations.
  const token = fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
  const entry = { title: 'Inventory fixture 17 from the watcher', text: 'Read-only fixture mail. __HANG__', kind: 'alert',
    source: 'inbox-monitor', story: 'fixture-inventory', dedupe: 'fixture-inventory-17', gmail: 'https://mail.google.com/mail/u/0/#all/abc123', push: false };
  await call('/inbox', entry, { authorization: 'Bearer ' + token });
  const run = await until(async () => (await call(agentApi)).assignments[0].runs.find(run => run.status === 'working'),
    'the event-triggered background conversation');
  assert.equal((await call('/inbox', entry, { authorization: 'Bearer ' + token })).duplicate, true);

  await page.click('#chatmore');
  await waitForText('#so-specialist', 'Ask an agent');
  await page.click('#so-specialist');
  await page.waitForSelector(dialog + ' [data-open-agent="' + agent + '"]');
  await page.click(dialog + ' [data-open-agent="' + agent + '"]');
  const frame = await agentPane();
  await frame.waitForSelector('.agent-first [name=question]');
  assert.equal(await frame.$eval('.agent-first [name=approvalMode]', el => el.value), 'full');
  await frame.type('.agent-first [name=question]', 'What are you working on?');
  await frame.click('.agent-first [type=submit]');
  await frame.waitForSelector('#box');
  const chat = (await call(agentApi)).chats[0];
  assert.notEqual(chat.id, run.conversation);
  assert.equal(new URL(page.url()).hash, '#/chat/' + source);
  await waitForText('[data-specialist-source]', 'Running');
  await shot('agent-panel-desktop');
  await frame.waitForSelector('.agent-chat-identity');
  assert.equal(await frame.$eval('.agent-chat-identity .specialist-avatar', e => e.textContent), '🧭');
  await frame.click('#chatmore');
  const popout = await newTab('.sheet a[target="_blank"][href*="solo=1#/chat/"]', frame);
  await popout.waitForSelector('.agent-chat-identity');
  assert.equal(new URL(popout.url()).hash, '#/chat/' + chat.id);
  await popout.close();
  await frame.focus('.sheet-close');
  await page.keyboard.press('Escape');
  await frame.click('#pane-close');
  await page.waitForSelector(pane, {hidden:true});
  await go(agentRoute);
  await waitForText(dashboard, 'Active runs');
  await waitForText(dashboard, 'Waiting for a matching Inbox Watch entry');
  await waitForText(dashboard, 'What are you working on?');
  await page.click('main a[href$="view=chat"]');
  await page.waitForFunction(id => location.hash === '#/chat/' + id && document.querySelector('#box'), {}, chat.id);
  await shot('agent-native-chat');

  await go('#/chat/' + source);
  await page.waitForFunction(() => document.querySelector('#box')?.value === 'Keep this unfinished draft.');

  await go(agentRoute + '?view=assignments');
  const assignment = '[data-agent-item="' + inboxAssignment.id + '"]';
  await waitForText(assignment, 'Running');
  await page.click(assignment + ' [data-agent-action="cancel"]');
  await until(async () => (await call(agentApi)).assignments[0].runs[0].status === 'failed', 'cancelled run to settle');
  await page.click(assignment + ' [data-agent-action="pause"]');
  await waitForText(assignment, 'Paused');
  assert.equal((await call(agentApi)).assignments[0].runs.length, 1);
  await page.click(assignment + ' [data-agent-action="resume"]');
  await page.waitForSelector(assignment + ' [data-agent-action="run"]:enabled');
  await page.click(assignment + ' [data-agent-action="run"]');
  await waitForText(assignment, 'Completed');
  assert.equal((await call(agentApi)).assignments[0].runs.length, 2);
  await page.click('[data-agent-assign]');
  await page.waitForSelector(dialog + ' [name=task]', { visible: true });
  await fill(dialog + ' [name=task]', 'Check inventory counts each morning.');
  await page.select(dialog + ' [name=repeat]', 'schedule');
  await page.select(dialog + ' [name=timeZone]', 'America/Chicago');
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog, { hidden: true });
  await waitForText('[data-agent-rows]', 'America/Chicago');
  const morning = (await call(agentApi)).assignments[1];
  assert.equal(morning.repeat, 'schedule');
  assert.deepEqual(morning.schedule.cron, ['0 9 * * *']);

  // 1.131: Edit turns it into working-hours intervals on weekdays; the preview follows each change.
  const morningRow = '[data-agent-item="' + morning.id + '"]';
  await page.click(morningRow + ' [data-agent-action="edit"]');
  await page.waitForSelector(dialog + ' [name=pattern]', { visible: true });
  assert.equal(await valueOf(dialog + ' [name=task]'), 'Check inventory counts each morning.');
  await page.select(dialog + ' [name=pattern]', 'interval');
  await fill(dialog + ' [name=every]', '2');
  await page.select(dialog + ' [name=unit]', 'hour');
  await fill(dialog + ' [name=from]', '08:00');
  await fill(dialog + ' [name=to]', '18:00');
  for (const day of [6, 0]) await page.click(dialog + ' [data-pattern="interval"] [data-day="' + day + '"]');
  await waitForText(dialog + ' [data-agent-preview]', 'Every 2 hours, 8:00 AM to 6:00 PM, weekdays');
  await scan(dialog);
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog, { hidden: true });
  await waitForText(morningRow, 'Every 2 hours');
  const edited = (await call(agentApi)).assignments[1];
  assert.equal(edited.id, morning.id);
  assert.deepEqual([edited.schedule.every, edited.schedule.unit, edited.schedule.days], [2, 'hour', [1, 2, 3, 4, 5]]);

  // Editing only the task preserves an exact cutoff supplied by a proposal.
  const cutoff = new Date(Date.parse(edited.next) + 9 * 86400000);
  cutoff.setUTCHours(12, 0, 0, 0);
  await call(agentApi + '/assignments/' + edited.id, { action: 'update', task: edited.task, repeat: 'schedule',
    next: edited.next, timeZone: edited.timeZone, every: 2, unit: 'hour', until: cutoff.toISOString() });
  await page.reload();
  await page.waitForSelector(morningRow);
  await page.click(morningRow + ' [data-agent-action="edit"]');
  await page.waitForSelector(dialog + ' [name=until]', { visible: true });
  await fill(dialog + ' [name=task]', 'Review revised inventory totals.');
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog, { hidden: true });
  assert.equal((await call(agentApi)).assignments.find(a => a.id === edited.id).schedule.until, cutoff.toISOString());

  // An email rule and a webhook, whose address is shown once and starts a run when called.
  await page.click('[data-agent-assign]');
  await page.waitForSelector(dialog + ' [name=task]', { visible: true });
  await fill(dialog + ' [name=task]', 'File the supplier invoice.');
  await page.select(dialog + ' [name=repeat]', 'email');
  await fill(dialog + ' [name=mailFrom]', 'billing@example.com, ap@example.com');
  await page.click(dialog + ' [name=mailAttachment]');
  await scan(dialog);
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog, { hidden: true });
  await waitForText('[data-agent-rows]', 'Email from “billing@example.com” or “ap@example.com” · with an attachment');
  await page.click('[data-agent-assign]');
  await page.waitForSelector(dialog + ' [name=task]', { visible: true });
  await fill(dialog + ' [name=task]', 'Summarise the deploy that just finished.');
  await page.select(dialog + ' [name=repeat]', 'webhook');
  await page.click(dialog + ' [type=submit]');
  await page.waitForSelector(dialog + ' [data-hook-url]');
  const hookUrl = await valueOf(dialog + ' [data-hook-url]');
  assert.match(hookUrl, /^http:\/\/127\.0\.0\.1:\d+\/api\/agent-hooks\/[\w-]{32}$/);
  await scan(dialog);
  await shot('webhook-desktop');
  await page.click(dialog + ' [data-agent-cancel]');
  await page.waitForSelector(dialog, { hidden: true });
  await waitForText('[data-agent-rows]', 'When its webhook is called');
  const hooked = await fetch(hookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"note":"deploy 42"}' });
  assert.equal(hooked.status, 202);
  await until(async () => (await call(agentApi)).assignments[3].runs.length === 1, 'the webhook run');
  await page.click('[data-agent-more]');
  await page.click('a[href$="view=history"]');
  await waitForText('[data-agent-rows]', 'What are you working on?');
  await waitForText('[data-agent-rows]', 'Audit the inventory fixture');
  assert.ok(await page.$('a[href="#/chat/' + run.conversation + '"]'));
  assert.equal((await call('/specialists/sam')).assignments.length, 0);

  // Wait for any earlier test runs (e.g. the webhook run above) to finish so our active count is exact.
  await until(async () => (await call('/specialists')).activeRuns === 0, 'prior test runs settled');
  // Active-run per-agent indicators in the Agents rail & roster, and agent-managed tab & chat-row styling.
  const hang = await call(agentApi + '/assignments', { type: 'task', repeat: 'now', task: 'Monitor live inventory queue __HANG__' });
  const hangRun = await until(async () => {
    const cur = (await call(agentApi)).assignments.find(a => a.id === hang.id);
    const live = cur?.runs?.find(r => r.status === 'working' && r.conversation);
    return live || false;
  }, 'running agent assignment');
  const rosterWhileActive = await call('/specialists');
  assert.equal(rosterWhileActive.activeRuns, 1, 'total activeRuns reflects the running assignment');
  assert.equal(rosterWhileActive.agents.find(a => a.id === agent)?.activeRuns, 1, 'running agent reports activeRuns=1');
  assert.equal(rosterWhileActive.agents.find(a => a.id === 'sam-seo')?.activeRuns, 0, 'idle agent reports activeRuns=0');
  const sessionsWhileActive = await call('/sessions');
  const agentRowData = sessionsWhileActive.sessions.find(s => s.id === hangRun.conversation);
  assert.equal(agentRowData?.agent?.id, agent, '/api/sessions attaches agent identity on agent conversations');
  assert.equal(agentRowData?.agent?.name, 'Mira Inventory');
  assert.equal(sessionsWhileActive.sessions.find(s => s.id === source)?.agent, undefined, 'user conversations have no agent identity');

  // Open both the user chat and the running agent assignment chat so both appear in the top tab strip.
  await page.evaluate(() => PocketTheme.setPreference('dark'));
  await go('#/chat/' + source);
  await page.waitForSelector('#box');
  await go('#/chat/' + hangRun.conversation);
  await page.waitForSelector('.agent-chat-identity');
  // Switch rail to Agents and verify the top-left badge and per-agent badge match.
  await page.click('[data-rail-view="agents"]');
  await page.waitForSelector('#rail .rail-agents .agent-active .specialist-run-badge');
  const railActive = await page.evaluate((agentId) => ({
    navBadge: document.querySelector('[data-specialist-badge]')?.textContent,
    navHidden: document.querySelector('[data-specialist-badge]')?.hidden,
    runningBadge: document.querySelector(`#rail [data-open-agent="${agentId}"] .specialist-run-badge`)?.textContent,
    runningText: document.querySelector(`#rail [data-open-agent="${agentId}"] .specialist-active`)?.textContent,
    idleBadge: document.querySelector('#rail [data-open-agent="sam-seo"] .specialist-run-badge'),
  }), agent);
  assert.equal(railActive.navHidden, false);
  assert.equal(railActive.navBadge, '1');
  assert.equal(railActive.runningBadge, '1');
  assert.equal(railActive.runningText, '1 active run');
  assert.equal(railActive.idleBadge, null);
  await scan('#rail .rail-agents');
  await shot('rail-agents-active-dark');

  // Switch rail back to Chats and verify both the top tab strip and the Chats list distinguish agent vs user sessions.
  await page.click('[data-rail-view="sessions"]');
  await page.waitForSelector('#rail .session-item.agent-session .session-agent');
  await page.waitForSelector('#open-sessions .open-session.agent-tab .tab-agent');
  const tabsAndChats = await page.evaluate((userId, agentConvId, agentId) => {
    const userTab = document.querySelector(`#open-sessions .open-session[data-tab="${userId}"]`);
    const agentTab = document.querySelector(`#open-sessions .open-session[data-tab="${agentConvId}"]`);
    const userRow = document.querySelector(`#rail .session-item[data-item="${userId}"]`);
    const agentRow = document.querySelector(`#rail .session-item[data-item="${agentConvId}"]`);
    return {
      userTabIsAgent: userTab?.classList.contains('agent-tab'),
      userTabHasIcon: Boolean(userTab?.querySelector('.tab-agent')),
      agentTabIsAgent: agentTab?.classList.contains('agent-tab'),
      agentTabHasIcon: Boolean(agentTab?.querySelector('.tab-agent')),
      agentTabTitle: agentTab?.querySelector('a')?.getAttribute('title') || '',
      userRowIsAgent: userRow?.classList.contains('agent-session'),
      agentRowIsAgent: agentRow?.classList.contains('agent-session'),
      agentRowBadge: agentRow?.querySelector('.session-agent')?.textContent || '',
      agentRowMetaHasUuid: (agentRow?.querySelector('.meta')?.textContent || '').includes(agentId),
      headerCprojHasUuid: (document.querySelector('#cproj')?.textContent || '').includes(agentId),
    };
  }, source, hangRun.conversation, agent);
  assert.equal(tabsAndChats.userTabIsAgent, false, 'user tab is not marked as an agent tab');
  assert.equal(tabsAndChats.userTabHasIcon, false);
  assert.equal(tabsAndChats.agentTabIsAgent, true, 'agent tab is marked with .agent-tab');
  assert.equal(tabsAndChats.agentTabHasIcon, true, 'agent tab shows the agent icon');
  assert.match(tabsAndChats.agentTabTitle, /Agent: Mira Inventory/);
  assert.equal(tabsAndChats.userRowIsAgent, false, 'user row is not marked as an agent session');
  assert.equal(tabsAndChats.agentRowIsAgent, true, 'agent row is marked with .agent-session');
  assert.equal(tabsAndChats.agentRowBadge, 'Agent · Mira Inventory');
  assert.equal(tabsAndChats.agentRowMetaHasUuid, false, 'agent row meta omits raw agent UUID folder');
  assert.equal(tabsAndChats.headerCprojHasUuid, false, 'chat header omits raw agent UUID folder');
  await scan('#open-sessions');
  await scan('#rail');
  await shot('chats-and-tabs-dark');

  // Check light theme contrast and accessibility for both surfaces.
  await page.evaluate(() => PocketTheme.setPreference('light'));
  await scan('#open-sessions');
  await scan('#rail');
  await shot('chats-and-tabs-light');
  await page.click('[data-rail-view="agents"]');
  await page.waitForSelector('#rail .rail-agents .agent-active .specialist-run-badge');
  await scan('#rail .rail-agents');
  await shot('rail-agents-active-light');

  // Verify All agents roster also shows the per-agent active run badge.
  await go('#/agents');
  await page.waitForSelector('#specialists-main .agent-active .specialist-run-badge');
  await scan('#specialists-main');
  await shot('roster-active-light');
  await page.evaluate(() => PocketTheme.setPreference('dark'));
  await shot('roster-active-dark');

  await go(agentRoute);
  await waitForText(dashboard, 'America/Chicago');
  await waitForText(dashboard, 'Completed');
  await waitForText(dashboard, 'When its webhook is called');
  await waitForText(dashboard, 'Monitor live inventory queue');
  await scan(dashboard);
  await shot('dashboard-desktop');

  // Cancel the hanging run and verify badges clear back to 0.
  await call(agentApi + '/assignments/' + hang.id, { action: 'cancel' });
  await until(async () => (await call('/specialists')).activeRuns === 0, 'activeRuns returns to 0 after cancel');
  assert.equal((await call('/specialists')).agents.find(a => a.id === agent)?.activeRuns, 0);

  await page.setViewport({ width: 344, height: 760, isMobile: true, hasTouch: true });
  for (const theme of ['light', 'dark']) {
    await go(agentRoute);
    await waitForText(dashboard, 'Recent activity');
    await page.evaluate(theme => PocketTheme.setPreference(theme), theme);
    await scan('#specialists-main');
    await shot('dashboard-phone-' + theme);
    assert.ok(await page.$eval(dashboard, el => el.scrollWidth <= el.clientWidth));
    await go('#/agents');
    await page.waitForSelector('[data-create-agent]');
    await page.evaluate(theme => PocketTheme.setPreference(theme), theme);
    await scan('#specialists-main');
    await page.click('[data-create-agent]');
    await scan(dialog);
    await shot('create-phone-' + theme);
    assert.ok(await page.$eval(dialog, el => el.scrollWidth <= el.clientWidth));
    await close();
  }
  await go(agentRoute + '?view=assignments');
  await page.waitForSelector('[data-agent-assign]');
  await page.click('[data-agent-assign]');
  await page.waitForSelector(dialog + ' [name=repeat]', { visible: true });
  await page.select(dialog + ' [name=repeat]', 'schedule');
  await page.select(dialog + ' [name=pattern]', 'monthly');
  await page.select(dialog + ' [name=monthMode]', 'nth');
  await page.select(dialog + ' [name=nth]', '2');
  await page.select(dialog + ' [name=weekday]', '2');
  await waitForText(dialog + ' [data-agent-preview]', 'second Tuesday');
  await scan(dialog);
  await shot('schedule-phone');
  assert.ok(await page.$eval(dialog, el => el.scrollWidth <= el.clientWidth), 'the schedule fields fit at 344px');
  await close();
  await go('#/inbox');
  await page.waitForSelector('.agent-quick', { visible: true });
  await page.click('.agent-quick');
  await page.waitForSelector(dialog + ' [data-open-agent="' + agent + '"]');
  const phoneTab = await newTab(dialog + ' [data-open-agent="' + agent + '"]');
  await phoneTab.waitForSelector('.agent-chat-identity');
  assert.equal(new URL(phoneTab.url()).hash, '#/chat/' + chat.id);
  await phoneTab.close();
  assert.equal(new URL(page.url()).hash, '#/inbox');

  await go(agentRoute + '?view=new');
  await page.waitForSelector('.agent-first [name=question]');
  await scan('.agent-first');
  await fill('.agent-first [name=question]', 'Check the phone inventory.');
  await page.click('.agent-first [type=submit]');
  await page.waitForSelector('.agent-chat-identity', { visible: true });
  await page.waitForSelector('#box');
  assert.notEqual(new URL(page.url()).hash, '#/chat/' + chat.id);
  await waitForText('.agent-chat-identity', 'Mira Inventory');
  await page.click('#chatmore');
  await page.waitForSelector('.sheet a[href$="view=settings"]');
  await page.click('.sheet a[href$="view=settings"]');
  await page.waitForSelector('[data-archive-agent]');

  const photo = await page.$('main input[name=photo]');
  await photo.uploadFile(path.join(repo, 'public/icon-192.png'));
  await page.click('main [type=submit]');
  await page.waitForSelector('[data-agent-name] img.specialist-avatar');
  await go(agentRoute + '?view=chat');
  await page.waitForSelector('.agent-chat-identity img.specialist-avatar');
  assert.ok(await page.$eval('.agent-chat-identity img', image => image.complete && image.naturalWidth === 80));
  assert.ok(await page.$eval('.agent-chat-identity strong', name => name.scrollWidth <= name.clientWidth), 'the configured name fits at 344px');
  await scan('header.bar');
  await shot('phone-chat-avatar');
  await go('#/agents?assign=1&source=' + source + '&property=sc-domain%3Aexample.com&keywords=network%20camera');
  await page.waitForSelector(dialog + ' [name=property]', { visible: true });
  assert.equal(await valueOf(dialog + ' [name=property]'), 'sc-domain:example.com');
  assert.equal(await valueOf(dialog + ' [name=keywords]'), 'network camera');
  assert.equal(await valueOf(dialog + ' [name=agent]'), 'sam-seo');
  await close();
  await go('#/agents?view=assignments');
  await waitForText('[data-agent-name]', 'Sam');
  assert.equal(new URL(page.url()).hash, '#/agents/sam-seo?view=assignments');

  await go(agentRoute + '?view=settings');
  await page.waitForSelector('[data-archive-agent]');
  await page.click('[data-archive-agent]');
  await waitForText('[data-archive-agent]', 'Restore agent');
  await go(agentRoute);
  await waitForText(dashboard, 'Archived');
  await waitForText(dashboard, 'Paused');
  assert.equal(await page.$('main [data-agent-assign]'), null);
  await page.click('a[aria-label="Back to agent roster"]');
  await waitForText('.specialists-view details summary', 'Archived agents (1)');
  const once = await call('/specialists/sam-seo/assignments', { type: 'task', repeat: 'now', task: 'Check a sample total.' });
  const onceRow = () => call('/specialists/sam-seo').then(result => result.assignments.find(a => a.id === once.id));
  await until(async () => (await onceRow())?.next === null, 'one-shot occurrence consumed');
  await call('/specialists/sam-seo/assignments/' + once.id, { action: 'update', type: 'task', repeat: 'now', task: 'Correct the wording.' });
  assert.equal((await onceRow()).next, null, 'a wording edit keeps the completed occurrence consumed');
  assert.deepEqual(errors, []);
  console.log('Agent roster, profile, source proposals, concurrent chat and Inbox run, schedules, edit, email and webhook triggers, history, archive, legacy Sam links and accessibility passed.');
} catch (error) {
  console.error(serverLog.slice(-4000));
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGKILL');
  await serverExit;
  killStrays(data);
  fs.rmSync(temp, { recursive: true, force: true });
}
