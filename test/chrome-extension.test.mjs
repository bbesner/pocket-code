// Pocket for Chrome (chrome-extension/): the client that talks to the browser bridge, and the toolbar badge's rules.
// Pure functions and the storage and call paths with a stand-in chrome.storage and fetch. The extension in a real
// Chromium against a real Pocket is chrome-extension/tools/e2e.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { cleanBase, readAnswer, statusModel, noteAsTask, pageOf, pocketUrl, call, getPocket, setPocket, clearPocket, peekStatus, fetchStatus, sendToPocket, STATUS_MAX_AGE } from '../chrome-extension/lib/pocket.js';
import { badgeFor, sendFlash, countWords, COLORS, FLASH_MS } from '../chrome-extension/lib/badge.js';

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

test('the manifest asks for storage, alarms, the menu and activeTab, and for a Pocket site only when you connect', () => {
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.permissions, ['storage', 'alarms', 'contextMenus', 'activeTab']);
  assert.deepEqual(m.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
  assert.equal(m.host_permissions, undefined, 'no site is granted up front');
  assert.equal(m.chrome_url_overrides, undefined, 'no New Tab override');
  for (const size of ['16', '32', '48', '128']) assert.ok(fs.existsSync(path.join(dir, m.icons[size])), m.icons[size]);
  for (const f of [m.background.service_worker, m.action.default_popup, m.options_ui.page]) assert.ok(fs.existsSync(path.join(dir, f)), f);
  // Nothing in the shipped files reaches anywhere but the paired Pocket: no remote script, style or font.
  const shipped = ['background.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'pocket.css', 'lib/pocket.js', 'lib/badge.js', 'lib/dom.js'];
  for (const f of shipped) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /(?:src|href)=["']https?:|@import|url\(\s*["']?https?:|importScripts|eval\(|new Function/, f);
    assert.doesNotMatch(text, /storage\.sync/, f + ' never uses synced storage');
  }
});
