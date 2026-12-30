// Antigravity in the app, end to end: the real server.mjs with the engine on, pointed at the stand-in for `agy acp`
// (test/fake-agy.mjs), driven in Chrome at phone size. New conversation offers Antigravity only where the server has it
// on, with the models the signed-in Google plan lists and each model's own thinking levels; signed out it names the
// command to run on the server and Check again reads the sign-in afresh; a reply asks before its command; and a message
// sent while a reply runs goes into that reply, with no queue to choose (a person sends each message).
// POCKET_AGY_BROWSER_OUT: screenshots of the views. POCKET_AGY_BROWSER_HOLD=<view>: stop at that view (new, signed-out,
// reply) and keep Chrome open on port POCKET_AGY_BROWSER_CDP so a design scanner can read the page as shown.
import { clickControl } from './ui-controls.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { modelPanel } from './model-panel.mjs';
import { InboxStore } from '../inbox.mjs';
import { StartStore } from '../starts.mjs';
import { noteContext } from '../conversation-notes.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-browser-'));
const home = path.join(dir, 'home'), cwd = path.join(home, 'work'); fs.mkdirSync(cwd, { recursive: true });
const store = path.join(dir, 'agy-store'), signedOut = path.join(dir, 'signed-out');
const secret = 'agy-browser-secret', port = await freePort();
const out = process.env.POCKET_AGY_BROWSER_OUT, hold = process.env.POCKET_AGY_BROWSER_HOLD, cdp = Number(process.env.POCKET_AGY_BROWSER_CDP) || 0;
const [vw, vh] = (process.env.POCKET_AGY_BROWSER_VIEWPORT || '390x844').split('x').map(Number);

const data = path.join(dir, 'data');
const briefing = new StartStore(path.join(data, 'starts.json')).add({ text: 'do the thing', directory: cwd });
const alert = new InboxStore(path.join(data, 'inbox.json')).add({ title: 'Inbox session test', url: '/#/start/' + briefing.id });
fs.writeFileSync(path.join(data, 'pocket-settings.json'), JSON.stringify({ inbox: true }));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|GEMINI|GOOGLE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
  POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_INBOX_RUNNER: '0', POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
  POCKET_AGY_ENABLE: '1', POCKET_AGY_CMD: path.join(repo, 'test/fake-agy.mjs'), FAKE_AGY_STORE: store, FAKE_AGY_SIGNED_OUT: signedOut,
} });
let logs = ''; server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d);
const base = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { } if (i > 200) throw new Error('server did not start: ' + logs); await sleep(30); }

const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(cdp ? ['--remote-debugging-port=' + cdp] : [])] });
const errors = [];
let held = false, page = null;
try {
  page = await browser.newPage(); page.setDefaultTimeout(10000);
  await page.setBypassCSP(true); // inject axe in the local synthetic browser fixture
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width: vw, height: vh, isMobile: vw < 700, hasTouch: vw < 700 });
  const exp = String(Date.now() + 3600_000);
  await page.setCookie({ name: 'pc_auth', value: exp + '.' + createHmac('sha256', secret).update(exp).digest('hex'), url: base });
  await page.evaluateOnNewDocument(() => { if (!localStorage.getItem('agy-browser-init')) { localStorage.setItem('agy-browser-init', '1'); localStorage.setItem('pc-provider', 'antigravity'); } });
  const mp = modelPanel(page);
  const closeSheet = () => page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 5000 }).catch(() => { });
  const shot = async name => { if (out) { fs.mkdirSync(out, { recursive: true }); await sleep(300); await page.screenshot({ path: path.join(out, `${name}-${vw}.png`) }); } };
  // POCKET_AGY_BROWSER_HOLD: leave this view up for a scanner on the DevTools port, until the process is stopped
  const view = async name => { await shot(name); if (hold === name) { held = true; console.log(JSON.stringify({ holding: name, cdp, viewport: `${vw}x${vh}` })); await new Promise(() => { }); } };

  console.log('Antigravity: New offers it where the server has it on, with the plan\'s models and each model\'s levels');
  await page.goto(base + '/#/inbox');
  const inboxRow = '#inbox-main [data-item="' + alert.id + '"]';
  await page.locator(inboxRow + ' [data-inbox-open]').click();
  assert.equal(await page.$(inboxRow + ' .inbox-chat'), null);
  await page.locator('.inbox-sheet [data-more]').click(); // 1.190: the draft is behind More options
  await page.waitForSelector('#apick [data-a="antigravity"]:not([hidden])');
  await page.waitForFunction(() => /Gemini 4 Neon/.test(document.querySelector('#c-model')?.textContent || ''));
  assert.equal((await mp.chosen()).agent, 'antigravity', 'Antigravity is the agent');
  assert.equal((await mp.agents()).includes('acp'), false, 'OpenRouter is off on this server, so the panel does not offer it');
  await mp.close();
  assert.equal(await page.$eval('#first', e => e.placeholder), 'What should Antigravity work on?');
  assert.equal(await page.$eval('#agy-note', e => e.hidden), true, 'signed in: no sign-in note');
  assert.deepEqual(await mp.modelRows(),
    ['Default | Gemini 4 Neon · Antigravity default', 'Gemini 4 Neon', 'Gemini 3.8 Flash', 'Claude Opus 5.5'], 'the models the plan lists');
  assert.deepEqual(await mp.efforts(), ['default', 'xhigh', 'high', 'medium', 'low'], 'Gemini 4 Neon: its own levels, strongest first');
  assert.match(await mp.effortNote(), /^Medium · the model's own default\./);
  await mp.effort('xhigh');
  assert.match(await mp.chip(), /X-High$/);
  // a level the next model lacks goes back to Default; a model with no levels offers none
  await mp.model('gemini-3.8-flash');
  assert.equal((await mp.chosen()).effort, 'default', 'X-High is not one of Flash\'s levels');
  assert.deepEqual(await mp.efforts(), ['default', 'high', 'medium', 'low']);
  await mp.close();
  await mp.model('claude-opus-5-5');
  assert.deepEqual(await mp.efforts(), [], 'Claude Opus 5.5 lists no levels, so none is offered');
  await mp.close();
  await mp.model('gemini-3.8-flash');
  await mp.effort('high');
  await clickControl(page, '#c-approval'); await page.waitForSelector('.sheet .opt[data-v="review"]');
  assert.match(await page.$eval('.sheet .opt[data-v="review"]', e => e.textContent), /Ask before each command and file edit/);
  await page.keyboard.press('Escape'); await closeSheet();
  await page.$eval('#new-setup', e => { e.open = true; });
  await view('new');

  console.log('Antigravity: signed out, New names the command to run on the server, and Check again reads it afresh');
  fs.writeFileSync(signedOut, '');
  await page.evaluate(() => fetch('/api/antigravity/models?fresh=1').then(r => r.json()));
  await page.reload();
  await page.waitForSelector('#agy-note:not([hidden])');
  assert.equal(await page.$eval('#new-setup', e => e.open), true, 'the setup opens so the note is seen');
  assert.equal(await page.$eval('#agy-note p', e => e.textContent), 'Antigravity is not signed in to Google. On this server, run agy acp --login and follow the link it prints, then check again.');
  assert.equal(await page.$eval('#agy-note code', e => e.textContent), 'agy acp --login');
  assert.deepEqual(await mp.efforts(), [], 'no levels to offer signed out');
  assert.deepEqual(await mp.modelRows(), ['Not signed in | On this server, run agy acp --login']);
  await mp.close();
  await view('signed-out');
  fs.rmSync(signedOut);
  await page.click('#agy-recheck');
  await page.waitForFunction(() => document.querySelector('#agy-note')?.hidden === true);
  await page.waitForFunction(() => /Gemini 3.8 Flash/.test(document.querySelector('#c-model')?.textContent || ''), { timeout: 5000 });
  assert.match(await mp.chip(), /Gemini 3\.8 Flash · High$/, 'the picks made before are still there');

  console.log('Antigravity: the reply asks before its command, Allow runs it, and it ran on the picked model and level');
  assert.equal(await page.$eval('#first', el => el.value), briefing.text);
  await page.click('#start');
  await page.waitForFunction(() => location.hash.startsWith('#/chat/agy%3A') || location.hash.startsWith('#/chat/agy:'), { timeout: 15000 });
  const id = decodeURIComponent(await page.evaluate(() => location.hash.slice('#/chat/'.length)));
  await page.waitForSelector('#approvals-open:not([hidden]) [data-act]', { timeout: 15000 });
  assert.match(await page.$eval('#approvals-open', e => e.textContent), /echo AGY_OK/, 'the banner names the command');
  assert.equal(await page.$('#queue-open'), null, 'no Queue on a conversation where a person sends each message');
  await view('reply');
  await page.evaluate(() => [...document.querySelectorAll('#approvals-open [data-act]')].find(b => /^Allow/.test(b.textContent.trim())).click());
  await page.waitForFunction(() => [...document.querySelectorAll('#msgs .m-asst')].some(e => /ran it; heard: do the thing/.test(e.textContent)), { timeout: 15000 });
  const ran = JSON.parse(fs.readFileSync(path.join(store, `session-${id.slice(4)}.json`), 'utf8')).ranOn;
  assert.deepEqual(ran, { model: 'gemini-3.8-flash', effort: 'high', mode: 'default' }, 'the reply ran on the picked model and level');
  await page.waitForSelector('#tbar', { timeout: 10000 }); // the composer is back once the reply has ended
  assert.ok(await page.$('#c-mode'), 'Plan first is offered');
  assert.equal(await page.$eval('#side-open', e => e.hidden), true, 'no Side chat'); assert.equal(await page.$eval('#branch-open', e => e.hidden), true, 'no Branch');

  await page.locator('#ctx-ring').click();
  await page.waitForSelector('.usage-sheet #usage-body .meter');
  const usage = await page.$eval('.usage-sheet #usage-body', el => el.textContent);
  assert.match(usage, /Antigravity · Gemini Models/);
  assert.match(usage, /Weekly used29%/);
  assert.match(usage, /5-hour used0%/);
  assert.doesNotMatch(usage, /Claude|Codex|1970/);
  await view('usage');
  await page.keyboard.press('Escape');
  await closeSheet();

  await page.goto(base + '/?check=inbox#/inbox');
  const sessionIcon = inboxRow + ' .inbox-chat';
  await page.waitForSelector(sessionIcon, { visible: true });
  assert.equal(await page.$eval(sessionIcon, el => el.hash), '#/chat/' + id);
  await view('inbox-session');
  await page.locator(sessionIcon).click();
  await page.waitForFunction(id => decodeURIComponent(location.hash) === '#/chat/' + id, {}, id);
  await page.waitForSelector('#ctx-ring');

  // Some Pocket links escape the provider separator; follow one directly, as on a fresh page.
  await page.goto(base + '/?usage=deep-link#/chat/' + encodeURIComponent(id));
  await page.waitForSelector('#ctx-ring');
  await page.locator('#ctx-ring').click();
  await page.waitForSelector('.usage-sheet #usage-body .meter');
  assert.match(await page.$eval('#usage-body h3', el => el.textContent), /Antigravity · Gemini Models/);
  await page.keyboard.press('Escape');
  await closeSheet();
  await page.goto(base + '/#/chat/' + id);
  await page.waitForSelector('#ctx-ring');

  fs.writeFileSync(signedOut, '');
  await page.locator('#ctx-ring').click();
  await page.waitForSelector('.usage-sheet #usage-body .usage-empty');
  assert.match(await page.$eval('#usage-body', el => el.textContent), /Antigravity.*could not read/);
  assert.equal(await page.$('#usage-body .meter'), null);
  fs.unlinkSync(signedOut);
  await page.keyboard.press('Escape');
  await closeSheet();

  console.log('Antigravity: a message sent while a reply runs goes into it; there is no After this reply');
  const send = async text => { await sleep(400); await page.waitForSelector('#box:not([disabled])'); await page.$eval('#box', (e, v) => { e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, text); await page.$eval('#send', e => e.click()); };
  await clickControl(page, '#c-approval'); await page.waitForSelector('.sheet .opt[data-v="full"]'); await page.click('.sheet .opt[data-v="full"]'); await closeSheet();
  await send('a long look __HANG__');
  await page.waitForSelector('#stopb', { timeout: 10000 });
  assert.equal(await page.$('.send-mode'), null, 'no Steer / After this reply choice');
  assert.equal(await page.$eval('#box', e => e.placeholder), "Add to what it's doing…");
  await send('and the tests too');
  await page.waitForFunction(() => /Sent to the running reply/.test(document.querySelector('.delivery-status')?.textContent || ''), { timeout: 10000 });
  await page.waitForFunction(() => [...document.querySelectorAll('#msgs .m-asst')].some(e => /ran it; heard: and the tests too/.test(e.textContent)), { timeout: 15000 });
  const prompts = JSON.parse(fs.readFileSync(path.join(store, `session-${id.slice(4)}.json`), 'utf8')).prompts;
  assert.equal(prompts.length, 3, 'three prompts reached agy: the start, the long one, and the message sent into it');

  console.log('Antigravity: the conversation list names the agent');
  // The test's folder is under /tmp, and the list leaves such conversations out unless they are running or pinned.
  assert.equal(await page.evaluate(id => fetch(`/api/session/${encodeURIComponent(id)}/pin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true }) }).then(r => r.status), id), 200);
  await page.goto(base + '/#/'); await page.waitForSelector('.row .meta');
  assert.ok((await page.$$eval('.row .meta', es => es.map(e => e.textContent))).some(t => /Antigravity/.test(t)), 'the row says Antigravity');

  // The final decision stays in Attention after another browser opens it. Both
  // browsers must then lose the card when one dismisses it.
  await page.goto(base + '/#/chat/' + id);
  await send('Pick a release option __CHOICES__');
  await page.waitForSelector('[data-reply-at] [data-choice]', { visible: true });
  await page.reload();
  await page.waitForSelector('[data-reply-at] [data-choice]', { visible: true });
  const desktop = await browser.createBrowserContext();
  try {
    const other = await desktop.newPage();
    other.on('pageerror', e => errors.push(e.message));
    await other.setViewport({ width: 1440, height: 900 });
    await desktop.setCookie({ name: 'pc_auth', value: exp + '.' + createHmac('sha256', secret).update(exp).digest('hex'), domain: '127.0.0.1', path: '/' });
    await other.goto(base + '/#/chat/' + id);
    try { await other.waitForSelector('[data-reply-at] [data-choice]', { visible: true, timeout: 12000 }); }
    catch (err) { console.error('Second browser', await other.evaluate(() => [location.hash, document.body.innerText.slice(-1000), document.querySelector('[data-choices]')?.outerHTML])); throw err; }
    await page.bringToFront();
    await page.goto(base + '/#/');
    // Each viewport has its own filter bar. Select the visible button after the list binds its handler.
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('[data-filter="attention"]')].find(b => b.offsetWidth && b.onclick);
      if (!button) return false;
      button.click();
      return true;
    });
    await page.waitForFunction(id => [...document.querySelectorAll('.row')].some(r =>
      r.dataset.id === id && r.textContent.includes('Needs your answer')), {}, id);
    await other.bringToFront();
    await other.locator('[data-reply-at] .choice-x').click();
    await other.waitForFunction(() => !document.querySelector('[data-reply-at] [data-choice]'));
    await page.bringToFront();
    await page.waitForFunction(id => ![...document.querySelectorAll('.row')].some(r => r.dataset.id === id), { timeout: 20000 }, id);
  } finally { await desktop.close(); }
  await page.goto(base + '/#/chat/' + id);
  await send('Finish the release __DONE__');
  await page.waitForSelector('.done-card[data-reply-at]', { visible: true });
  await page.reload();
  await page.waitForSelector('.done-card[data-reply-at]', { visible: true });
  await view('complete');
  await page.click('.done-card[data-reply-at]');
  await page.waitForFunction(id => !location.hash.endsWith(id), {}, id);

  // A peer note automatically accompanies the next ordinary Gemini message.
  const sender = await page.evaluate(async ({ cwd, recipient }) => {
    const post = async (route, body) => {
      const r = await fetch('/api' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw Error('Fixture request failed: ' + r.status);
      return r.json();
    };
    await post('/session/' + encodeURIComponent(recipient) + '/pin', { pinned: true });
    const { id } = await post('/new', { provider: 'antigravity', cwd, text: 'Release review __NOASK__', approvalMode: 'full' });
    await post('/session/' + encodeURIComponent(id) + '/pin', { pinned: true });
    return id;
  }, { cwd, recipient: id });
  await page.goto(base + '/#/chat/' + sender);
  await page.waitForFunction(() => typeof document.querySelector('#chatmore')?.onclick === 'function');
  await page.locator('#chatmore').click();
  await page.locator('#so-peer-notes').click();
  await page.waitForFunction(id => [...document.querySelectorAll('.peer-notes-sheet form option')].some(o => o.value === id), {}, id);
  // 1.152.1: from the options menu nothing is chosen for you, and the box is labelled as a new note.
  assert.equal(await page.$eval('.peer-notes-sheet form select', s => s.value), '');
  assert.match(await page.$eval('.peer-notes-sheet textarea', t => t.closest('label').textContent), /^New note/);
  await page.select('.peer-notes-sheet form select', id);
  await page.type('.peer-notes-sheet textarea', 'The release fixture passed.');
  const checkNotes = async (name, selector) => {
    if (!await page.evaluate(() => Boolean(window.axe))) await page.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    // A sheet fades in for .18 s, and half faded its text has too little contrast: scan it once it is still.
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => { }))));
    const issues = await page.evaluate(async target => (await axe.run(target, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) })), selector);
    assert.deepEqual(issues, []);
    if (out) {
      const snapshot = await page.evaluate(() => {
        const html = document.documentElement.cloneNode(true);
        html.querySelectorAll('script, link, base').forEach(el => el.remove());
        const css = document.createElement('style');
        css.textContent = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules].map(r => r.cssText)).join('\n');
        html.querySelector('head').append(css);
        return '<!doctype html>' + html.outerHTML;
      });
      fs.writeFileSync(path.join(out, name + '-' + vw + '.html'), snapshot);
    }
    await view(name);
  };
  await checkNotes('peer-note-compose', '.peer-notes-sheet');
  await page.locator('.peer-notes-sheet form button').click();
  await page.waitForSelector('.peer-notes-sheet', { hidden: true });
  const card = '#msgs > .peer-note';
  await page.waitForSelector(card + ' summary', { visible: true });
  assert.match(await page.$eval(card + ' summary', e => e.textContent), /^To .+Antigravity/);
  assert.equal(await page.$eval(card, el => el.open), false);
  assert.equal(await page.$('.composerwrap #conversation-notes'), null);
  assert.equal(await page.$('#chatmore[data-note-unconfirmed]'), null);
  await page.locator(card + ' summary').click();
  assert.match(await page.$eval(card + ' .peer-note-body', e => e.innerText), /The release fixture passed\.[\s\S]*Waiting/);
  assert.equal(await page.$eval(card + ' a', e => decodeURIComponent(e.hash)), '#/chat/' + id);
  assert.equal(await page.$eval(card, el => el.previousElementSibling?.classList.contains('m-asst')), true, 'an outgoing note follows older untimed history');

  await page.goto(base + '/#/chat/' + id);
  await page.waitForSelector(card + ' summary', { visible: true });
  await page.waitForSelector('#toast.show', { hidden: true, timeout: 15000 });
  assert.match(await page.$eval(card + ' summary', e => e.textContent), /^From .+Antigravity/);
  assert.equal(await page.$eval(card, el => el.open), false);
  await checkNotes('peer-note-collapsed-phone', card);
  await page.locator(card + ' summary').click();
  assert.equal(await page.$eval(card, el => el.open), true);
  assert.equal(await page.$eval(card + ' summary', el => el.getBoundingClientRect().height >= 44), true);
  await checkNotes('peer-note-expanded-phone', card);
  await page.locator(card + ' button').click();
  await page.waitForFunction(sender => document.querySelector('.peer-notes-sheet form select')?.value === sender, {}, sender);
  assert.equal(await page.$eval('.peer-notes-sheet textarea', t => t.value), '');
  await page.keyboard.press('Escape');
  await closeSheet();

  await send('Continue the release __NOASK__');
  await page.waitForFunction(() => document.querySelector('.peer-note small')?.textContent.includes('Delivered'));
  await page.waitForSelector('template[data-note-context]');
  const userMessages = await page.$$eval('#msgs > .m-user', rows => rows.map(e => e.textContent));
  assert.equal(userMessages.filter(text => text === 'Continue the release __NOASK__').length, 1);
  assert.ok(!userMessages.some(text => text.includes('quoted information from other conversations')));
  const placement = await page.$eval(card, el => [...el.parentNode.children].slice([...el.parentNode.children].indexOf(el) + 1).some(e => e.matches('.m-user') && e.textContent === 'Continue the release __NOASK__'));
  assert.ok(placement, 'the note appears before the later user message');
  assert.equal(await page.$eval(card, el => el.open), true, 'a delivery update preserves the open card');
  assert.equal(await page.$$eval(card, cards => cards.length), 1);

  // A provider transcript can contain a standalone injection as well as the message with an appended note.
  // Repaint through the same event rendering functions to check both deduplication and an older evicted note.
  const note = await page.$eval(card, el => el.note);
  const evicted = { ...note, id: 'd240c578-d4fb-4801-8d6d-43be54300689', text: 'An older note remains readable.' };
  const echo = noteContext([note, evicted], () => note.peer);
  await page.evaluate(({ id, echo, ts }) => {
    const msgs = document.querySelector('#msgs');
    msgs.insertAdjacentHTML('beforeend', msgHTML({ role: 'user', text: echo, ts }));
    ConversationNotesUI.paint(id, msgs);
  }, { id, echo, ts: new Date().toISOString() });
  assert.equal(await page.$$eval(card, cards => cards.length), 2, 'a standalone echo adds only the evicted note');
  assert.deepEqual(await page.$$eval('#msgs > .m-user', rows => rows.map(e => e.textContent)), userMessages);
  assert.equal(await page.$eval(card + '[data-note-id="' + evicted.id + '"] p', e => e.textContent), evicted.text);

  // Simulate an older unconfirmed delivery beside a newer successful note, then restore the confirmed response.
  await page.setViewport({ width: 1280, height: 900, isMobile: false, hasTouch: false });
  await page.waitForSelector(card + ' summary', { visible: true });
  await page.evaluate(({ id, note, evicted }) => {
    const nativeFetch = window.fetch;
    window.restoreNotesFetch = () => { window.fetch = nativeFetch; };
    const timeline = '/api/conversation-notes/' + encodeURIComponent(id) + '?timeline=1';
    window.fetch = (url, opts) => url === timeline
      ? Promise.resolve(Response.json({ notes: [{ ...evicted, at: note.at - 100, status: 'unconfirmed' }, note] }))
      : nativeFetch(url, opts);
    ConversationNotesUI.refresh(id);
  }, { id, note, evicted });
  await page.waitForSelector('#chatmore[data-note-unconfirmed]');
  await checkNotes('peer-note-desktop', card);
  await page.locator('#chatmore').click();
  await page.waitForSelector('#so-peer-notes [data-note-alert]', { visible: true });
  await page.keyboard.press('Escape');
  await page.evaluate(id => { window.restoreNotesFetch(); ConversationNotesUI.refresh(id); }, id);
  await page.waitForSelector('#chatmore[data-note-unconfirmed]', { hidden: true });
  const inputs = JSON.parse(fs.readFileSync(path.join(store, 'session-' + id.slice(4) + '.json'), 'utf8')).prompts;
  assert.ok(inputs.some(text => text.startsWith('Continue the release') && text.includes('release fixture passed')));
  assert.equal(inputs.filter(text => text.includes('The release fixture passed.')).length, 1);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, antigravity: { agentRow: true, planModels: true, ownLevels: true, signedOutNote: true, checkAgain: true, approvalBanner: true, modelAndLevelApplied: true, steerNoQueue: true, listLabel: true } }));
} catch (e) {
  console.error('Page errors:', errors); console.error('Server log tail:', logs.slice(-2000));
  // what was on screen and what the stand-in CLI recorded, so a failed wait says which side it stopped on
  const shown = await page.evaluate(() => ({ hash: location.hash, msgs: document.querySelector('#msgs')?.innerText.slice(-600), approvals: document.querySelector('#approvals-open')?.innerText, delivery: document.querySelector('.delivery-status')?.textContent, stop: !!document.querySelector('#stopb'), view: document.querySelector('#app, main, body')?.innerText.slice(0, 400), rows: document.querySelectorAll('.row').length })).catch(err => String(err));
  const stored = fs.existsSync(store) ? fs.readdirSync(store).filter(f => f.startsWith('session-')).map(f => { try { const s = JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')); return { cwd: s.cwd, title: s.title, updatedAt: s.updatedAt, prompts: s.prompts, permission: s.permission, ranOn: s.ranOn, last: (s.updates || []).slice(-4).map(u => u.sessionUpdate + (u.status ? ':' + u.status : '') + (u.content?.text ? ' ' + u.content.text.slice(0, 60) : '')) }; } catch { return f; } }) : [];
  const listed = await page.evaluate(() => fetch('/api/sessions').then(r => r.json()).then(j => ({ n: j.sessions?.length, ids: (j.sessions || []).map(x => x.id), warnings: j.warnings }))).catch(err => String(err));
  console.error('The list now:', JSON.stringify(listed));
  console.error('On screen:', JSON.stringify(shown)); console.error('Stand-in CLI:', JSON.stringify(stored));
  throw e;
} finally {
  if (!held) { await browser.close(); server.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
