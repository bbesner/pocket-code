// Pocket for Chrome (chrome-extension/): the client that talks to the browser bridge, and the toolbar badge's rules.
// Pure functions and the storage and call paths with a stand-in chrome.storage and fetch. The extension in a real
// Chromium against a real Pocket is chrome-extension/tools/e2e.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { cleanBase, readAnswer, statusModel, noteAsTask, pageOf, pocketUrl, call, getPocket, setPocket, clearPocket, peekStatus, fetchStatus, sendToPocket, attachToConversation, conversationTitle, getInclude, setInclude, pickPocketTab, chatIdOf, openInPocket, openConversation, STATUS_MAX_AGE } from '../chrome-extension/lib/pocket.js';
import { visibleText, shotSize, fitShot, pageWith, missedAfter, missedNote, capturePage, SHOT_LADDER, SHOT_MAX, TEXT_MAX } from '../chrome-extension/lib/capture.js';
import { badgeFor, sendFlash, countWords, COLORS, FLASH_MS } from '../chrome-extension/lib/badge.js';
import { hostOf, sitePattern, parseNever, onNeverList, blockedFor, tabRows, patternInUse, getNever, attachOfTab, sessionGet, ATTACH_KEY, NEVER_KEY } from '../chrome-extension/lib/tabs.js';

const TOKEN = 'pbt_' + 'a'.repeat(43);
const area = () => {
  const data = {};
  return {
    data,
    get: async k => (k in data ? { [k]: data[k] } : {}),
    set: async o => { Object.assign(data, structuredClone(o)); },
    remove: async k => { delete data[k]; },
  };
};
function fakeChrome({ access = null } = {}) {
  const local = area(), session = area(), sync = area();
  globalThis.chrome = { storage: { local, session, sync }, ...(access ? { permissions: { contains: async ({ origins }) => access(origins) } } : {}) };
  return { local, session, sync };
}
const answer = (status, json, type = 'basic') => ({ type, status, json: async () => { if (json === undefined) throw new Error('not json'); return json; } });
const status = data => ({ ok: true, data: { counts: { running: 0, waiting: 0, approvals: 0, questions: 0 }, waiting: [], tasks: null, inbox: null, paused: false, ...data } });

test('cleanBase takes an https address, or a Pocket on this computer, and nothing else', () => {
  assert.deepEqual(cleanBase(' claude.example.com/ '), { base: 'https://claude.example.com', pattern: 'https://claude.example.com/*' });
  assert.deepEqual(cleanBase('https://pocket.example.com/#/tasks?x=1'), { base: 'https://pocket.example.com', pattern: 'https://pocket.example.com/*' });
  assert.deepEqual(cleanBase('http://localhost:3610'), { base: 'http://localhost:3610', pattern: 'http://localhost/*' });
  assert.deepEqual(cleanBase('http://127.0.0.1:3610/x'), { base: 'http://127.0.0.1:3610', pattern: 'http://127.0.0.1/*' });
  for (const bad of ['', '   ', 'http://claude.example.com', 'ftp://x.example', 'javascript:alert(1)', 'https://user:pw@x.example', 'https://']) assert.throws(() => cleanBase(bad), Error, bad);
});

test('readAnswer turns every answer into one shape', () => {
  assert.deepEqual(readAnswer({ type: 'basic', status: 200, json: { ok: true, counts: {} } }), { ok: true, data: { ok: true, counts: {} } });
  // The sign-in wall in front of Pocket answers with a redirect.
  assert.equal(readAnswer({ type: 'opaqueredirect', status: 0, json: null }).reason, 'signin');
  assert.equal(readAnswer({ type: 'basic', status: 302, json: null }).reason, 'signin');
  assert.equal(readAnswer({ type: 'basic', status: 401, json: { code: 'bad_token', error: 'x' } }).reason, 'unpaired');
  assert.equal(readAnswer({ type: 'basic', status: 401, json: { code: 'no_token' } }).reason, 'unpaired');
  assert.equal(readAnswer({ type: 'basic', status: 403, json: { code: 'bridge_off', error: 'off' } }).reason, 'off');
  assert.equal(readAnswer({ type: 'basic', status: 404, json: null }).reason, 'off', 'an older Pocket, or the bridge switched off');
  assert.equal(readAnswer({ type: 'basic', status: 429, json: { code: 'rate_limited', error: 'Wait a little.' } }).message, 'Wait a little.');
  assert.deepEqual(readAnswer({ type: 'basic', status: 409, json: { code: 'tasks_off', error: 'Tasks is off on this Pocket.' } }), { ok: false, reason: 'refused', message: 'Tasks is off on this Pocket.' });
  assert.equal(readAnswer({ type: 'basic', status: 503, json: null }).reason, 'unreachable');
  assert.equal(readAnswer({ type: 'basic', status: 200, json: null }).reason, 'unreachable', 'a page that is not Pocket');
});

test('statusModel: nothing when not connected, the counts that matter when connected', () => {
  assert.equal(statusModel(null), null);
  assert.deepEqual(statusModel(status({})), { tone: 'quiet', items: [{ text: 'All quiet', path: '/' }] });
  const busy = statusModel(status({ counts: { running: 2, waiting: 1 }, waiting: [{ title: 'Yamato quote', path: '/#/chat/abc' }], tasks: { open: 9, due: 1 }, inbox: { new: 4 } }));
  assert.equal(busy.tone, 'attention');
  assert.deepEqual(busy.items, [
    { text: '1 waiting for you', path: '/#/chat/abc', strong: true, hint: 'Yamato quote', list: [{ title: 'Yamato quote', path: '/#/chat/abc' }] }, // one waiting: straight to it
    { text: '2 running', path: '/' },
    { text: '1 task due', path: '/#/tasks', strong: true },
    { text: '4 new in Inbox', path: '/#/inbox' },
  ]);
  const two = statusModel(status({ counts: { running: 0, waiting: 2 }, waiting: [{ title: 'A', path: '/#/chat/a' }, { title: 'B', path: '/#/chat/b' }], tasks: { open: 3, due: 0 } }));
  assert.deepEqual(two.items, [{ text: '2 waiting for you', path: '/', strong: true, hint: 'A · B', list: [{ title: 'A', path: '/#/chat/a' }, { title: 'B', path: '/#/chat/b' }] }]);
  assert.equal(statusModel(status({ counts: { running: 1, waiting: 0 } })).tone, 'quiet');
  assert.deepEqual(statusModel(status({ tasks: { open: 5, due: 3 } })).items, [{ text: '3 tasks due', path: '/#/tasks', strong: true }]);
  const paused = statusModel(status({ paused: true }));
  assert.deepEqual([paused.tone, paused.items[0].text, paused.items[0].paused], ['paused', 'Paused', true]);
  assert.deepEqual(statusModel({ ok: false, reason: 'signin' }), { tone: 'problem', items: [{ text: 'Sign in to Pocket', path: '/' }] });
  assert.deepEqual(statusModel({ ok: false, reason: 'unpaired' }), { tone: 'problem', items: [{ text: 'This browser is no longer paired', settings: true }] });
  assert.deepEqual(statusModel({ ok: false, reason: 'access' }).items[0].settings, true);
  assert.equal(statusModel({ ok: false, reason: 'unreachable' }).items[0].text, 'Pocket is not answering');
});

test('a waiting conversation whose link would leave Pocket is not linked', () => {
  const m = statusModel(status({ counts: { waiting: 3 }, waiting: [{ title: 'ok', path: '/#/chat/a' }, { title: 'x', path: '//evil.example/' }, { title: 'y', path: '@evil.example/' }] }));
  assert.deepEqual(m.items[0].list, [{ title: 'ok', path: '/#/chat/a' }]);
  assert.equal(pocketUrl('https://p.example', '/#/tasks'), 'https://p.example/#/tasks');
  for (const bad of ['//evil.example/x', '@evil.example', 'javascript:alert(1)', '', null]) assert.equal(pocketUrl('https://p.example', bad), 'https://p.example/', String(bad));
});

test('noteAsTask: the title, then the text', () => {
  assert.equal(noteAsTask('  Call   Dana ', 'about the quote\r\n\r\n\r\n\r\nbefore Friday '), 'Call Dana\nabout the quote\n\nbefore Friday');
  assert.equal(noteAsTask('', ' Just the text '), 'Just the text');
  assert.equal(noteAsTask('', 'Call Dana\nabout the quote'), 'Call Dana\nabout the quote', 'a quick note: its first line is the task');
  assert.equal(noteAsTask('Only a title', ''), 'Only a title');
  assert.equal(noteAsTask('', ''), '');
  assert.equal(noteAsTask('', 'x'.repeat(5000)).length, 2000);
});

test('pageOf: only a web page can be sent', () => {
  assert.deepEqual(pageOf({ title: 'Example', url: 'https://example.com/a?b=1' }), { title: 'Example', url: 'https://example.com/a?b=1' });
  assert.deepEqual(pageOf({ url: 'http://localhost:3000/' }), { title: '', url: 'http://localhost:3000/' });
  for (const tab of [null, {}, { url: 'chrome://newtab/' }, { url: 'chrome-extension://abc/popup.html' }, { url: 'file:///etc/passwd' }, { title: 'No address, no activeTab' }]) assert.equal(pageOf(tab), null, JSON.stringify(tab));
  assert.equal(pageOf({ title: 'x'.repeat(400), url: 'https://e.example/' }).title.length, 300);
});

test('the address and token are kept in local storage only, never sync', async () => {
  const c = fakeChrome();
  assert.equal(await getPocket(), null);
  await setPocket({ base: 'https://p.example', token: TOKEN, name: 'Office' });
  assert.deepEqual(await getPocket(), { base: 'https://p.example', token: TOKEN, name: 'Office' });
  assert.deepEqual(c.sync.data, {});
  assert.ok(!JSON.stringify(c.session.data).includes(TOKEN));
  c.local.data.pocket.token = 'not-a-token';
  assert.equal(await getPocket(), null, 'a stored value that is not a token is no connection');
  await clearPocket();
  assert.deepEqual(c.local.data, {});
});

test('call sends the token as a header, with the sign-in cookie, and never follows a redirect', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return answer(200, { ok: true, counts: {} }); };
  const r = await call({ base: 'https://p.example', token: TOKEN }, '/api/bridge/send', { method: 'POST', body: { kind: 'task', note: 'x' }, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(seen.url, 'https://p.example/api/bridge/send');
  assert.equal(seen.init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.deepEqual([seen.init.credentials, seen.init.redirect, seen.init.method], ['include', 'manual', 'POST']);
  assert.ok(!seen.url.includes(TOKEN), 'the token is never in the address');
  assert.equal(seen.init.body, '{"kind":"task","note":"x"}');
  assert.equal((await call({ base: 'https://p.example', token: TOKEN }, '/x', { fetchImpl: async () => answer(0, undefined, 'opaqueredirect') })).reason, 'signin');
  assert.equal((await call({ base: 'https://p.example', token: TOKEN }, '/x', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } })).reason, 'unreachable');
  assert.equal((await call({ base: 'https://p.example', token: TOKEN }, '/x', { fetchImpl: async () => answer(200, undefined) })).reason, 'unreachable', 'HTML, not Pocket');
});

test('fetchStatus reuses a fresh answer and asks again when it is old or forced', async t => {
  const c = fakeChrome();
  let calls = 0;
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => { calls++; return answer(200, { ok: true, counts: { running: calls } }); };
  assert.equal(await fetchStatus(), null, 'not connected: no call');
  assert.equal(await peekStatus(), null);
  assert.equal(calls, 0);
  await setPocket({ base: 'https://p.example', token: TOKEN });
  assert.equal(await peekStatus(), null, 'nothing read yet');
  assert.equal((await fetchStatus()).data.counts.running, 1);
  assert.equal((await fetchStatus()).data.counts.running, 1, 'from the copy');
  assert.equal(calls, 1);
  assert.equal((await fetchStatus({ force: true })).data.counts.running, 2);
  c.session.data.pocketStatus.at -= STATUS_MAX_AGE + 1;
  assert.equal((await peekStatus()).result.data.counts.running, 2, 'peek reads the copy at any age, without a call');
  assert.equal(calls, 2);
  assert.equal((await fetchStatus()).data.counts.running, 3);
  assert.ok(!JSON.stringify(c.session.data).includes(TOKEN), 'the copy never holds the token');
  // Sending drops the copy, so the status is read fresh afterwards.
  globalThis.fetch = async () => answer(201, { ok: true, kind: 'start', id: 'abc', path: '/#/start/abc' });
  const sent = await sendToPocket({ kind: 'start', note: 'x' });
  assert.equal(sent.url, 'https://p.example/#/start/abc');
  assert.equal(c.session.data.pocketStatus, undefined);
  globalThis.fetch = async () => answer(201, { ok: true, kind: 'start', id: 'abc', path: '//evil.example/' });
  assert.equal((await sendToPocket({ kind: 'start', note: 'x' })).url, 'https://p.example/', 'an answer cannot send the tab off Pocket');
  await clearPocket();
  assert.equal((await sendToPocket({ kind: 'task', note: 'x' })).reason, 'unpaired');
});

test('a copy for an address that is no longer paired is not used, and a read that ends after Disconnect keeps nothing', async t => {
  const c = fakeChrome();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  c.session.data.pocketStatus = { at: Date.now(), base: 'https://old.example', result: status({}) };
  assert.equal(await peekStatus(), null);
  let release;
  globalThis.fetch = () => new Promise(r => { release = () => r(answer(200, { ok: true, counts: {} })); });
  const pending = fetchStatus({ force: true });
  await new Promise(r => setTimeout(r, 10));
  await clearPocket();
  release();
  assert.equal(await pending, null);
  assert.equal(c.session.data.pocketStatus, undefined);
});

test('without Chrome\'s access to the Pocket site nothing is called, and the answer says why', async t => {
  fakeChrome({ access: origins => origins[0] === 'https://ok.example/*' });
  let calls = 0;
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => { calls++; return answer(200, { ok: true, counts: {} }); };
  await setPocket({ base: 'https://p.example', token: TOKEN });
  assert.deepEqual([(await fetchStatus({ force: true })).reason, (await sendToPocket({ kind: 'task', note: 'x' })).reason, calls], ['access', 'access', 0]);
  await setPocket({ base: 'https://ok.example', token: TOKEN });
  assert.equal((await fetchStatus({ force: true })).ok, true);
  assert.equal(calls, 1);
});

// ---- the toolbar badge ----

test('badge: not paired, not read yet, and quiet show no badge; the title says which', () => {
  assert.deepEqual(badgeFor(null), { text: '', title: 'Pocket for Chrome: not connected. Click to connect.', color: COLORS.paused, textColor: COLORS.ink });
  assert.deepEqual([badgeFor(undefined).text, badgeFor(undefined).title], ['', 'Pocket: checking…']);
  assert.deepEqual([badgeFor(status({})).text, badgeFor(status({})).title], ['', 'Pocket: all quiet']);
  const busy = badgeFor(status({ counts: { running: 2 }, inbox: { new: 4 }, tasks: { open: 3, due: 0 } }));
  assert.deepEqual([busy.text, busy.title], ['', 'Pocket: 2 running, 4 new in Inbox'], 'running and Inbox are in the title, not the number');
});

test('badge: the number is conversations waiting plus tasks due, never approvals or questions on top', () => {
  const b = badgeFor(status({ counts: { running: 1, waiting: 2, approvals: 3, questions: 1 }, tasks: { open: 9, due: 1 }, inbox: { new: 5 } }));
  assert.deepEqual(b, { text: '3', title: 'Pocket: 2 waiting for you, 1 task due, 1 running, 5 new in Inbox', color: COLORS.attention, textColor: COLORS.ink });
  assert.equal(badgeFor(status({ counts: { waiting: 1 } })).text, '1');
  assert.equal(badgeFor(status({ tasks: { open: 4, due: 2 } })).text, '2');
  assert.equal(badgeFor(status({ tasks: { open: 1, due: 1 } })).title, 'Pocket: 1 task due');
  assert.equal(badgeFor(status({ counts: { waiting: 120 } })).text, '99+');
  assert.equal(badgeFor(status({ counts: { waiting: 60 }, tasks: { due: 40 } })).text, '99+', '100 reads 99+');
  assert.equal(badgeFor(status({ counts: { waiting: 60 }, tasks: { due: 39 } })).text, '99');
});

test('badge: paused wins over a number and still gives the counts', () => {
  assert.deepEqual(badgeFor(status({ paused: true })), { text: '||', title: 'Pocket is paused', color: COLORS.paused, textColor: COLORS.ink });
  assert.equal(badgeFor(status({ paused: true, counts: { waiting: 2 } })).title, 'Pocket is paused. 2 waiting for you');
  assert.equal(badgeFor(status({ paused: true, counts: { waiting: 2 } })).text, '||');
});

test('badge: every problem is "!" in red, and the title names it', () => {
  for (const [reason, words] of [['signin', 'Sign in to Pocket'], ['unpaired', 'This browser is no longer paired'], ['unreachable', 'Pocket is not answering'], ['off', 'The browser bridge is off in Pocket'], ['rate', 'Pocket is busy'], ['refused', 'Pocket refused the request'], ['access', 'Chrome is not allowed to reach Pocket'], ['whatever', 'Pocket is not answering']]) {
    const b = badgeFor({ ok: false, reason, message: 'Details.' });
    assert.deepEqual([b.text, b.color, b.title], ['!', COLORS.problem, `Pocket: ${words}. Details.`], reason);
  }
});

test('badge: a right-click send flashes its result, then the status comes back', () => {
  const now = 1_000_000;
  const okTask = sendFlash({ ok: true }, 'task', now), okStart = sendFlash({ ok: true }, 'start', now), refused = sendFlash({ ok: false, message: 'Tasks is off on this Pocket.' }, 'task', now);
  assert.deepEqual(okTask, { text: '✓', title: 'Added to your Pocket tasks', tone: 'ok', until: now + FLASH_MS });
  assert.equal(okStart.title, 'Start card opened in Pocket');
  assert.deepEqual([refused.text, refused.title, refused.tone], ['!', 'Not sent to Pocket: Tasks is off on this Pocket.', 'problem']);
  const busy = status({ counts: { waiting: 2 } });
  assert.deepEqual(badgeFor(busy, { flash: okTask, now: now + 1000 }), { text: '✓', title: 'Added to your Pocket tasks', color: COLORS.ok, textColor: COLORS.ink });
  assert.equal(badgeFor(busy, { flash: refused, now: now + 1000 }).color, COLORS.problem);
  assert.equal(badgeFor(busy, { flash: okTask, now: now + FLASH_MS }).text, '2', 'after the flash, the status');
  assert.equal(badgeFor(null, { flash: okTask, now }).text, '', 'disconnected: no flash');
});

test('countWords lists what there is, in the badge title\'s order', () => {
  assert.equal(countWords(null), '');
  assert.equal(countWords({ counts: { waiting: 1, running: 3 }, tasks: { due: 2 }, inbox: { new: 1 } }), '1 waiting for you, 2 tasks due, 3 running, 1 new in Inbox');
});

// ---- the package ----

test('the manifest asks for storage, alarms, the menu, activeTab and scripting, for a Pocket site only when you connect, and (0.3.0) for tabs only when you allow it', () => {
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.version, '0.3.1');
  // scripting only works in a tab activeTab has given; it adds no install warning and no site.
  assert.deepEqual(m.permissions, ['storage', 'alarms', 'contextMenus', 'activeTab', 'scripting']);
  assert.deepEqual(m.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
  assert.equal(m.host_permissions, undefined, 'no site is granted up front');
  assert.equal(m.chrome_url_overrides, undefined, 'no New Tab override');
  for (const size of ['16', '32', '48', '128']) assert.ok(fs.existsSync(path.join(dir, m.icons[size])), m.icons[size]);
  for (const f of [m.background.service_worker, m.action.default_popup, m.options_ui.page]) assert.ok(fs.existsSync(path.join(dir, f)), f);
  // Nothing in the shipped files reaches anywhere but the paired Pocket: no remote script, style or font.
  const shipped = ['background.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'pocket.css', 'lib/pocket.js', 'lib/badge.js', 'lib/dom.js', 'lib/capture.js', 'lib/tabs.js'];
  // Every file that ships is in that list (tools/ never ships).
  const all = fs.readdirSync(dir, { recursive: true }).filter(f => /\.(js|mjs|html|css)$/.test(f) && !f.startsWith('tools')).sort();
  assert.deepEqual(all, [...shipped].sort());
  for (const f of shipped) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /(?:src|href)=["']https?:|@import|url\(\s*["']?https?:|importScripts|eval\(|new Function/, f);
    assert.doesNotMatch(text, /storage\.sync/, f + ' never uses synced storage');
    assert.doesNotMatch(text, /\bdebugger\b|<all_urls>/, f + ' never asks for the debugger or every site');
  }
  assert.deepEqual(m.optional_permissions, ['tabs'], 'listing tabs is asked for when you allow it, never at install');
  assert.doesNotMatch(JSON.stringify({ ...m, optional_permissions: undefined }), /debugger|<all_urls>|"tabs"/);
});

test('the function that runs in the page reads what the page shows, never a form field', () => {
  const src = visibleText.toString();
  assert.match(src, /document\.body\?\.innerText/);
  assert.doesNotMatch(src, /\.value\b|querySelector|getElementsBy|elements|FormData|\binput\b|textarea|getSelection/i);
  // chrome.scripting sends only its source: it uses nothing from the module around it.
  assert.doesNotMatch(src, /TEXT_MAX|SHOT|pageOf|chrome\./);
  // popup.js and the rest run nothing in a page; background.js only in a lent tab (0.3.0), through one call that runs
  // the read, click and type functions of lib/tabs.js and nothing else.
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  for (const f of ['popup.js', 'options.js', 'lib/pocket.js', 'lib/badge.js', 'lib/tabs.js']) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /executeScript/, f);
  const bg = fs.readFileSync(path.join(dir, 'background.js'), 'utf8');
  assert.equal(bg.match(/executeScript\(/g).length, 1);
  assert.deepEqual([...bg.matchAll(/await run\((\w+),/g)].map(x => x[1]).sort(), ['pageClick', 'pageRead', 'pageType']);
  assert.doesNotMatch(bg, /world:\s*['"]MAIN/, 'never in the page\'s own world');
  assert.equal(fs.readFileSync(path.join(dir, 'lib/capture.js'), 'utf8').match(/executeScript\(/g).length, 1);
});

// ---- 0.2.0: what is on the page ----

test('visibleText: blank lines run together, cut at the limit, and nothing but innerText', t => {
  t.after(() => { delete globalThis.document; });
  globalThis.document = { body: { innerText: '  Title\r\n\r\n\r\n\r\nFirst line   \n\n\n\nSecond\n  ' } };
  assert.deepEqual(visibleText(TEXT_MAX), { text: 'Title\n\nFirst line\n\nSecond', cut: false });
  globalThis.document = { body: { innerText: 'abcdef\n\n\n\nghij' } };
  assert.deepEqual(visibleText(8), { text: 'abcdef\n\n', cut: true });
  assert.deepEqual(visibleText(11), { text: 'abcdef\n\nghi', cut: true });
  assert.deepEqual(visibleText(12), { text: 'abcdef\n\nghij', cut: false });
  globalThis.document = { body: null };
  assert.deepEqual(visibleText(TEXT_MAX), { text: '', cut: false }, 'a page with no body');
  globalThis.document = { body: { innerText: 'x'.repeat(TEXT_MAX + 5) } };
  const big = visibleText(TEXT_MAX);
  assert.deepEqual([big.text.length, big.cut], [200_000, true]);
});

test('the screenshot ladder: never wider than the tab, smaller each step, null when nothing fits', async () => {
  assert.deepEqual(SHOT_LADDER, [{ width: 1600, quality: 0.7 }, { width: 1600, quality: 0.5 }, { width: 1280, quality: 0.5 }, { width: 1024, quality: 0.4 }]);
  assert.equal(SHOT_MAX, 900_000);
  assert.deepEqual(shotSize(3200, 1800, 1600), { width: 1600, height: 900 }, 'a 2x screen comes down');
  assert.deepEqual(shotSize(1200, 800, 1600), { width: 1200, height: 800 }, 'never upscaled');
  assert.deepEqual(shotSize(2560, 1441, 1024), { width: 1024, height: 576 });
  assert.equal(shotSize(0, 800, 1600), null);
  const tried = [];
  // A picture whose size goes with width x quality; at 2560 wide only the last step fits.
  const encode = async (w, h, q) => { tried.push([w, h, q]); return 'data:image/jpeg;base64,' + 'A'.repeat(Math.round(w * h * q * 2)); };
  const url = await fitShot(2560, 1440, encode);
  assert.deepEqual(tried, [[1600, 900, 0.7], [1600, 900, 0.5], [1280, 720, 0.5], [1024, 576, 0.4]]);
  assert.ok(url.length <= SHOT_MAX && url.startsWith('data:image/jpeg;base64,'));
  tried.length = 0;
  assert.ok(await fitShot(800, 600, encode));
  assert.deepEqual(tried, [[800, 600, 0.7]], 'a small tab fits at once, at its own size');
  assert.equal(await fitShot(9000, 9000, async () => 'data:image/jpeg;base64,' + 'A'.repeat(SHOT_MAX)), null, 'nothing fits: no screenshot');
  assert.equal(await fitShot(100, 100, async () => null), null, 'the encoder failed');
});

test('the page as it goes: include off sends the title and address only; on adds text and screenshot, or says what was missed', () => {
  const page = { title: 'PoE sizing', url: 'https://e.example/poe' };
  const read = { text: 'Hello', cut: false }, shot = 'data:image/jpeg;base64,AAAA';
  assert.deepEqual(pageWith(page, { include: false, read, shot }), { page, missed: [] }, 'off: nothing read goes');
  assert.deepEqual(pageWith(page, { include: true, read, shot }), { page: { ...page, text: 'Hello', shot }, missed: [] });
  assert.deepEqual(pageWith(page, { include: true, read: { text: 'Hel', cut: true }, shot }).page, { ...page, text: 'Hel', textCut: true, shot });
  assert.deepEqual(pageWith(page, { include: true, read: null, shot: null }), { page, missed: ['text', 'shot'] });
  assert.deepEqual(pageWith(page, { include: true, read, shot: null }), { page: { ...page, text: 'Hello' }, missed: ['shot'] });
  assert.deepEqual(pageWith(page, { include: true, read: { text: '', cut: false }, shot }), { page: { ...page, shot }, missed: [] }, 'no text on the page is not a miss');
  const sel = { ...page, selection: 'the bit I chose' };
  assert.equal(pageWith(sel, { include: true, read, shot }).page.selection, 'the bit I chose', 'a selection stays');
  assert.deepEqual(pageWith(null, { include: true, read, shot }), { page: null, missed: [] });
});

test('what did not go, in words', () => {
  const sent = { title: 't', url: 'https://e.example/', text: 'x', shot: 'data:image/jpeg;base64,AA' };
  assert.deepEqual(missedAfter([], sent, { ok: true, data: { carried: { text: true, shot: true } } }), []);
  assert.deepEqual(missedAfter([], sent, { ok: true, dropped: ['shot'], data: { carried: { text: true, shot: false } } }), ['shot']);
  assert.deepEqual(missedAfter([], sent, { ok: true, data: { carried: { text: false, shot: true } } }), ['text'], 'Pocket kept no text');
  assert.deepEqual(missedAfter(['shot', 'text'], { title: 't', url: 'u' }, { ok: true, data: { carried: { text: false, shot: false } } }), ['text', 'shot']);
  assert.deepEqual(missedAfter([], { title: 't', url: 'u' }, { ok: true, data: { carried: { text: false, shot: false } } }), [], 'not sent, not missed (Include off)');
  assert.deepEqual(missedAfter([], sent, { ok: true, data: {} }), [], 'an answer without carried (an attach)');
  assert.equal(missedNote([]), '');
  assert.equal(missedNote(['text', 'shot']), 'This page can\'t be read, so only its address went.');
  assert.equal(missedNote(['shot']), 'It went without a screenshot.');
  assert.equal(missedNote(['text']), 'It went without the page\'s text.');
  // The badge after a right-click send (or a popup send that closed as Pocket came forward).
  assert.equal(sendFlash({ ok: true, missed: ['shot'] }, 'start', 0).title, 'Start card opened in Pocket. It went without a screenshot.');
  assert.equal(sendFlash({ ok: true, missed: ['text', 'shot'] }, 'task', 0).title, 'Added to your Pocket tasks. This page can\'t be read, so only its address went.');
  assert.equal(sendFlash({ ok: true }, 'attach', 0).title, 'Added to your open conversation in Pocket');
});

test('capturePage: include off reads nothing; a page Chrome will not open to scripts sends its address only', async t => {
  t.after(() => { delete globalThis.chrome; });
  const calls = [];
  globalThis.chrome = {
    scripting: { executeScript: async o => { calls.push(['script', o.target]); throw new Error('Cannot access a chrome:// URL'); } },
    tabs: { captureVisibleTab: async w => { calls.push(['shot', w]); throw new Error('no activeTab'); } },
  };
  const tab = { id: 4, windowId: 2, title: 'Store', url: 'https://chromewebstore.google.com/detail/x' };
  assert.deepEqual(await capturePage(tab, { include: false }), { page: { title: 'Store', url: tab.url }, missed: [] });
  assert.deepEqual(calls, [], 'unticked: nothing runs in the page and no screenshot');
  assert.deepEqual(await capturePage(tab, { include: true }), { page: { title: 'Store', url: tab.url }, missed: ['text', 'shot'] });
  assert.deepEqual(calls, [['script', { tabId: 4 }], ['shot', 2]]);
  assert.deepEqual(await capturePage({ id: 5, windowId: 2, url: 'chrome://settings' }, { include: true }), { page: null, missed: [] }, 'not a web page: nothing to send');
  calls.length = 0;
  globalThis.chrome.scripting.executeScript = async o => { calls.push(['script', o]); return [{ result: { text: 'Hi there', cut: false } }]; };
  const got = await capturePage(tab, { include: true, page: { title: 'Store', url: tab.url, selection: 'chosen' } });
  assert.deepEqual(got, { page: { title: 'Store', url: tab.url, selection: 'chosen', text: 'Hi there' }, missed: ['shot'] });
  assert.equal(calls[0][1].func, visibleText);
  assert.deepEqual(calls[0][1].args, [TEXT_MAX]);
});

test('the Include preference is on until it is turned off, and it is local', async () => {
  const c = fakeChrome();
  assert.equal(await getInclude(), true);
  await setInclude(false);
  assert.equal(await getInclude(), false);
  assert.deepEqual(c.local.data, { pocketInclude: false });
  await setInclude(true);
  assert.equal(await getInclude(), true);
  assert.deepEqual(c.sync.data, {});
});

test('a send with the page aboard waits longer, and a 413 goes again once without the screenshot', async t => {
  const c = fakeChrome();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.page.shot) return answer(413, { error: 'request entity too large' });
    return answer(201, { ok: true, kind: 'start', id: 'abc', path: '/#/start/abc', carried: { text: Boolean(body.page.text), shot: false } });
  };
  const page = { title: 't', url: 'https://e.example/', text: 'x'.repeat(10), shot: 'data:image/jpeg;base64,AAAA' };
  const res = await sendToPocket({ kind: 'start', note: 'n', page });
  assert.equal(res.ok, true);
  assert.deepEqual(res.dropped, ['shot']);
  assert.deepEqual(bodies.map(b => Boolean(b.page.shot)), [true, false], 'the second try has no screenshot');
  assert.deepEqual(bodies[1], { kind: 'start', note: 'n', page: { title: 't', url: 'https://e.example/', text: 'x'.repeat(10) } });
  assert.deepEqual(missedAfter([], page, res), ['shot']);
  assert.equal(missedNote(missedAfter([], page, res)), 'It went without a screenshot.');
  assert.equal(c.session.data.pocketStatus, undefined);
  // Without a screenshot a 413 is not tried again: it says the page is too big.
  bodies.length = 0;
  globalThis.fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return answer(413, { error: 'request entity too large' }); };
  const big = await sendToPocket({ kind: 'task', page: { title: 't', url: 'https://e.example/', text: 'y' } });
  assert.deepEqual([big.ok, big.reason, bodies.length], [false, 'too_big', 1]);
  // Twice too big: one retry only, and the answer is the refusal.
  bodies.length = 0;
  const twice = await sendToPocket({ kind: 'start', page });
  assert.deepEqual([twice.ok, twice.reason, bodies.length], [false, 'too_big', 2]);
  assert.equal(readAnswer({ type: 'basic', status: 413, json: null }).reason, 'too_big', 'an HTML 413 from a proxy too');
});

test('call gives up after its timeout', async () => {
  const hang = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
  const t0 = Date.now();
  const r = await call({ base: 'https://p.example', token: TOKEN }, '/x', { fetchImpl: hang, timeout: 30 });
  assert.equal(r.reason, 'unreachable');
  assert.ok(Date.now() - t0 < 2000);
});

test('the conversation open in Pocket: its title, attaching to it, and a conversation Pocket no longer has', async t => {
  fakeChrome();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  const seen = [];
  const id = '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44';
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.method, init.body && JSON.parse(init.body)]);
    if (url.endsWith('/api/bridge/conversation/' + id)) return answer(200, { ok: true, session: id, title: 'Lox Club camera outage' });
    if (url.includes('/api/bridge/conversation/')) return answer(404, { error: 'There is no such conversation in Pocket.', code: 'no_conversation' });
    return answer(201, { ok: true, session: id, title: 'Lox Club camera outage', path: '/#/chat/' + id, files: [{ name: 'page-e.example.md' }] });
  };
  assert.equal((await conversationTitle(id)).data.title, 'Lox Club camera outage');
  assert.equal((await conversationTitle('gone-123456')).reason, 'no_conversation');
  assert.equal((await conversationTitle('../x')).ok, false);
  assert.equal(seen.length, 2, 'an id that is not one is not asked about');
  const page = { title: 't', url: 'https://e.example/' };
  const res = await attachToConversation(id, page);
  assert.deepEqual([res.ok, res.url], [true, 'https://p.example/#/chat/' + id]);
  assert.deepEqual(seen.at(-1), ['https://p.example/api/bridge/attach', 'POST', { session: id, page }]);
  assert.equal((await attachToConversation('', page)).ok, false);
  assert.equal(seen.length, 3);
});

test('pickPocketTab: this Pocket only, the installed app window first, then the tab used last', () => {
  const origin = 'https://p.example';
  const tabs = [
    { id: 1, windowId: 10, url: 'https://p.example/#/', lastAccessed: 500 },
    { id: 2, windowId: 11, url: 'https://p.example/#/tasks', lastAccessed: 100 },
    { id: 3, windowId: 10, url: 'https://p.example:8443/', lastAccessed: 900 }, // another port: another Pocket
    { id: 4, windowId: 10, url: 'https://evil.example/https://p.example/', lastAccessed: 999 },
    { id: 5, windowId: 10, url: 'not a url', lastAccessed: 1000 },
  ];
  assert.equal(pickPocketTab(tabs, { 10: 'normal', 11: 'app' }, origin).id, 2, 'the app window, though used earlier');
  assert.equal(pickPocketTab(tabs, { 10: 'normal', 11: 'normal' }, origin).id, 1, 'no app window: the one used last');
  assert.equal(pickPocketTab(tabs, {}, origin).id, 1, 'window types unknown');
  assert.equal(pickPocketTab([{ id: 7, windowId: 1, url: 'https://p.example/' }, { id: 8, windowId: 1, url: 'https://p.example/#/x', lastAccessed: 1 }], {}, origin).id, 8, 'no lastAccessed (older Chrome) counts as never');
  assert.equal(pickPocketTab(tabs.slice(2), { 10: 'app' }, origin), null);
  assert.equal(pickPocketTab([], {}, origin), null);
  assert.equal(pickPocketTab(null, null, origin), null);
});

test('chatIdOf: the conversation a Pocket tab shows', () => {
  const o = 'https://p.example';
  assert.equal(chatIdOf('https://p.example/#/chat/5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', o), '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44');
  assert.equal(chatIdOf('https://p.example/#/chat/cx:019a-thread_1/files?x=1', o), 'cx:019a-thread_1');
  assert.equal(chatIdOf('https://p.example/#/chat/acp%3Aabc.def?tab=2', o), 'acp:abc.def', 'decoded');
  for (const bad of ['https://p.example/#/tasks', 'https://p.example/#/chat/', 'https://p.example/#/chat/abc', 'https://p.example/#/chat/a%2Fb%2Fcdefg', 'https://p.example/#/chat/%E0%A4%A', 'https://p.example/#/chat/' + 'a'.repeat(161), 'https://other.example/#/chat/5f0c2a9e-41d7', 'https://p.example:444/#/chat/5f0c2a9e-41d7', 'https://p.example/chat/5f0c2a9e-41d7', 'nonsense']) {
    assert.equal(chatIdOf(bad, o), null, bad);
  }
});

test('openInPocket reuses the Pocket tab (app window first) and opens a new one beside the page only when there is none', async t => {
  t.after(() => { delete globalThis.chrome; });
  const calls = [];
  let tabs = [];
  globalThis.chrome = {
    tabs: {
      query: async q => { calls.push(['query', q]); return tabs; },
      update: async (id, o) => { calls.push(['update', id, o]); return {}; },
      create: async o => { calls.push(['create', o]); return {}; },
    },
    windows: {
      getAll: async o => { calls.push(['getAll', o]); return [{ id: 1, type: 'normal' }, { id: 2, type: 'app' }]; },
      update: async (id, o) => { calls.push(['focus', id, o]); return {}; },
    },
  };
  const base = 'https://p.example', beside = { index: 3, windowId: 1 };
  assert.deepEqual(await openInPocket(base, base + '/#/start/abc', { beside }), { reused: false });
  assert.deepEqual(calls, [['query', { url: 'https://p.example/*' }], ['create', { url: base + '/#/start/abc', index: 4, windowId: 1 }]]);
  calls.length = 0;
  tabs = [{ id: 8, windowId: 1, url: base + '/#/', lastAccessed: 9 }, { id: 9, windowId: 2, url: base + '/#/chat/x', lastAccessed: 1 }, { id: 3, windowId: 1, url: 'https://e.example/', lastAccessed: 99 }];
  assert.deepEqual(await openInPocket(base, base + '/#/start/abc', { beside }), { reused: true, tabId: 9 });
  assert.deepEqual(calls.slice(1), [['getAll', { windowTypes: ['normal', 'popup', 'app'] }], ['update', 9, { active: true, url: base + '/#/start/abc' }], ['focus', 2, { focused: true }]]);
  calls.length = 0;
  await openInPocket(base, base + '/', { stay: true });
  assert.deepEqual(calls[2], ['update', 9, { active: true }], 'Pocket\'s home only brings it forward');
  calls.length = 0;
  await openInPocket(base, base + '/#/chat/x');
  assert.deepEqual(calls[2], ['update', 9, { active: true }], 'the address it already shows is not asked for again (that would reload it)');
  // The tab went away between the query and the update: a new tab after all.
  calls.length = 0;
  globalThis.chrome.tabs.update = async () => { throw new Error('No tab with id: 9.'); };
  assert.deepEqual(await openInPocket(base, base + '/#/start/abc', { beside }), { reused: false });
  assert.deepEqual(calls.at(-1), ['create', { url: base + '/#/start/abc', index: 4, windowId: 1 }]);
});

test('openConversation: the Pocket tab showing a conversation, the one used last', async t => {
  t.after(() => { delete globalThis.chrome; });
  const base = 'https://p.example';
  let tabs = [];
  globalThis.chrome = { tabs: { query: async () => tabs } };
  assert.equal(await openConversation(base), null);
  tabs = [
    { id: 1, windowId: 1, url: base + '/#/tasks', lastAccessed: 50 },
    { id: 2, windowId: 1, url: base + '/#/chat/aaaaaa-1', lastAccessed: 10 },
    { id: 3, windowId: 4, url: base + '/#/chat/bbbbbb-2', lastAccessed: 20 },
    { id: 4, windowId: 1, url: 'https://evil.example/#/chat/cccccc-3', lastAccessed: 99 },
  ];
  assert.deepEqual(await openConversation(base), { tabId: 3, windowId: 4, session: 'bbbbbb-2' });
  globalThis.chrome.tabs.query = async () => { throw new Error('no access'); };
  assert.equal(await openConversation(base), null);
});

// ---------- 0.3.0: a tab lent to a conversation (lib/tabs.js) ----------

test('tabs: a site and its Chrome permission pattern; only web pages, http only on this computer', () => {
  assert.equal(hostOf('https://Cams.Example.com:8443/p?q=1'), 'cams.example.com');
  for (const bad of ['chrome://extensions', 'file:///etc/passwd', 'javascript:alert(1)', 'nope', '']) assert.equal(hostOf(bad) === '' || sitePattern(bad) === '', true, bad);
  assert.equal(sitePattern('https://a.example.com:8443/x'), 'https://a.example.com/*');
  assert.equal(sitePattern('http://localhost:3000/'), 'http://localhost/*');
  assert.equal(sitePattern('http://example.com/'), '', 'plain http off this computer is not lent');
});

test('tabs: the never-touch list as typed; subdomains only with *.', () => {
  const { hosts, bad } = parseNever('secure.chase.com\n\n*.BankOfAmerica.com  # every branch\nhttps://www.paypal.com/signin\nexample.com:8443/x\nnot a site\n*.\nsecure.chase.com');
  assert.deepEqual(hosts, ['secure.chase.com', '*.bankofamerica.com', 'www.paypal.com', 'example.com']);
  assert.deepEqual(bad, ['not a site', '*.']);
  assert.equal(onNeverList('bankofamerica.com', hosts), true);
  assert.equal(onNeverList('login.bankofamerica.com', hosts), true);
  assert.equal(onNeverList('evilbankofamerica.com', hosts), false);
  assert.equal(onNeverList('chase.com', hosts), false, 'a listed host does not cover its parent');
  assert.equal(onNeverList('x.secure.chase.com', hosts), false, 'nor its subdomains without *.');
  assert.equal(onNeverList('', hosts), false);
});

test('tabs: why a page can\'t be lent: not a page, Pocket itself or its sign-in, the owner\'s list', () => {
  const opts = { pocketBase: 'https://pocket.example.com', never: ['*.bank.com'] };
  assert.equal(blockedFor('chrome://settings', opts), 'page');
  assert.equal(blockedFor('https://pocket.example.com/#/chat/x', opts), 'own');
  assert.equal(blockedFor('https://team.cloudflareaccess.com/cdn-cgi/access/login', opts), 'own');
  assert.equal(blockedFor('https://cloudflareaccess.com.evil.net/', opts), null);
  assert.equal(blockedFor('https://online.bank.com/', opts), 'never');
  assert.equal(blockedFor('https://docs.example.com/', opts), null);
});

test('tabs: the picker\'s rows carry a title and a host, never a full address', () => {
  const rows = tabRows([
    { id: 4, windowId: 9, title: 'Specs', url: 'https://cams.example.com/p/123?token=SECRET', active: true },
    { id: 5, windowId: 2, title: 'Pocket', url: 'https://pocket.example.com/' },
    { id: -1, windowId: 2, title: 'devtools', url: 'devtools://x' },
    { id: 6, windowId: 9, title: 'x'.repeat(300), url: 'chrome://newtab' },
  ], { pocketBase: 'https://pocket.example.com', never: [] });
  assert.deepEqual(rows.map(r => [r.tabId, r.window, r.site, r.active, r.blocked]), [[4, 1, 'cams.example.com', true, null], [5, 2, 'pocket.example.com', false, 'own'], [6, 1, '', false, 'page']]);
  assert.equal(rows[2].title.length, 200);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|\/p\/123/);
});

test('tabs: a site\'s permission is given back only when no other lent tab needs it; stored state reads safely', async () => {
  const all = { ta_1: { id: 'ta_1', tabId: 4, pattern: 'https://a.com/*' }, ta_2: { id: 'ta_2', tabId: 5, pattern: 'https://a.com/*' } };
  assert.equal(patternInUse(all, 'https://a.com/*', 'ta_1'), true);
  assert.equal(patternInUse({ ta_1: all.ta_1 }, 'https://a.com/*', 'ta_1'), false);
  const { local } = fakeChrome();
  assert.equal(await attachOfTab(4), null);
  assert.deepEqual(await getNever(), []);
  assert.deepEqual(await sessionGet('pocketAsks'), {});
  local.data[ATTACH_KEY] = all; local.data[NEVER_KEY] = 'secure.chase.com\nbad line';
  assert.equal((await attachOfTab(5)).id, 'ta_2');
  assert.deepEqual(await getNever(), ['secure.chase.com']);
  local.data[ATTACH_KEY] = 'garbage';
  assert.equal(await attachOfTab(5), null);
});

test('tabs: the extension asks only for what 0.3.0 needs: tabs is optional, no debugger, no all-sites grant', () => {
  const m = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../chrome-extension/manifest.json'), 'utf8'));
  assert.equal(m.version, '0.3.1');
  assert.deepEqual(m.optional_permissions, ['tabs']);
  assert.ok(!m.permissions.includes('debugger') && !m.permissions.includes('tabs') && !(m.host_permissions || []).length);
  assert.ok(m.permissions.includes('scripting'));
});
