// Pocket for Chrome (chrome-extension/): the client that talks to the browser bridge, and the toolbar badge's rules.
// Pure functions and the storage and call paths with a stand-in chrome.storage and fetch. The extension in a real
// Chromium against a real Pocket is chrome-extension/tools/e2e.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { cleanBase, readAnswer, countsOf, noteAsTask, pageOf, pocketUrl, call, getPocket, setPocket, clearPocket, peekStatus, fetchStatus, sendToPocket, attachToConversation, conversationTitle, getInclude, setInclude, pickPocketTab, chatIdOf, openInPocket, openConversation, getTarget, setTarget, targetOrder, targetConversation, findTarget, noControlOf, recentConversations, olderThan, LIST_SINCE, TARGET_KEY, STATUS_MAX_AGE } from '../chrome-extension/lib/pocket.js';
import { visibleText, shotSize, fitShot, pageWith, missedAfter, missedNote, capturePage, SHOT_LADDER, SHOT_MAX, TEXT_MAX } from '../chrome-extension/lib/capture.js';
import { badgeFor, sendFlash, countWords, COLORS, FLASH_MS } from '../chrome-extension/lib/badge.js';
import { hostOf, sitePattern, parseSites, onSiteList, EVERY_SITE, sitesOnly, isWide, blockedFor, tabRows, patternInUse, getNever, getLook, attachOfTab, wideAttaches, sessionGet, ATTACH_KEY, NEVER_KEY, LOOK_KEY, LISTS_KEY, ALL } from '../chrome-extension/lib/tabs.js';

const TOKEN = 'pbt_' + 'a'.repeat(43);
const area = () => {
  const data = {};
  return {
    data,
    // chrome.storage takes one key or a list of keys (lib/tabs.js carryLists reads two at once).
    get: async k => Object.fromEntries([].concat(k).filter(x => x in data).map(x => [x, structuredClone(data[x])])),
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

test('countsOf: nothing unless connected and answered, else the four counts, each a place in Pocket', () => {
  assert.equal(countsOf(null), null);
  assert.equal(countsOf(undefined), null);
  for (const reason of ['signin', 'unpaired', 'access', 'unreachable']) assert.equal(countsOf({ ok: false, reason }), null, reason);
  // Waiting and Running always; Tasks due and Inbox only when Pocket sent them (it sends null for a feature that is off).
  assert.deepEqual(countsOf(status({})), [
    { key: 'waiting', n: 0, label: 'Waiting', path: '/', strong: false },
    { key: 'running', n: 0, label: 'Running', path: '/', strong: false },
  ]);
  assert.deepEqual(countsOf(status({ tasks: null, inbox: null })).map(c => c.key), ['waiting', 'running']);
  const busy = countsOf(status({ counts: { running: 2, waiting: 1 }, waiting: [{ title: 'Adatum quote', path: '/#/chat/abc' }], tasks: { open: 9, due: 1 }, inbox: { new: 4 } }));
  assert.deepEqual(busy, [
    { key: 'waiting', n: 1, label: 'Waiting', path: '/#/chat/abc', strong: true, hint: 'Adatum quote', list: [{ title: 'Adatum quote', path: '/#/chat/abc' }] }, // one waiting: straight to it
    { key: 'running', n: 2, label: 'Running', path: '/', strong: false },
    { key: 'tasks', n: 1, label: 'Task due', path: '/#/tasks', strong: true },
    { key: 'inbox', n: 4, label: 'Inbox', path: '/#/inbox', strong: false },
  ]);
  const two = countsOf(status({ counts: { running: 0, waiting: 2 }, waiting: [{ title: 'A', path: '/#/chat/a' }, { title: 'B', path: '/#/chat/b' }], tasks: { open: 3, due: 0 }, inbox: { new: 0 } }));
  assert.deepEqual(two[0], { key: 'waiting', n: 2, label: 'Waiting', path: '/', strong: true, hint: 'A · B', list: [{ title: 'A', path: '/#/chat/a' }, { title: 'B', path: '/#/chat/b' }] });
  // A zero is still shown (dimmed in the popup), and is not marked.
  assert.deepEqual(two.slice(2), [{ key: 'tasks', n: 0, label: 'Tasks due', path: '/#/tasks', strong: false }, { key: 'inbox', n: 0, label: 'Inbox', path: '/#/inbox', strong: false }]);
  assert.deepEqual(countsOf(status({ tasks: { open: 5, due: 3 } }))[2], { key: 'tasks', n: 3, label: 'Tasks due', path: '/#/tasks', strong: true });
  // Paused is the strip at the top of the popup, not a count.
  assert.deepEqual(countsOf(status({ paused: true })).map(c => c.n), [0, 0]);
  // A count that is not a whole number above zero reads as none.
  assert.deepEqual(countsOf(status({ counts: { running: -1, waiting: '3' }, tasks: { due: 1.5 }, inbox: { new: NaN } })).map(c => [c.n, c.strong]), [[0, false], [0, false], [0, false], [0, false]]);
});

test('a waiting conversation whose link would leave Pocket is not linked', () => {
  const m = countsOf(status({ counts: { waiting: 3 }, waiting: [{ title: 'ok', path: '/#/chat/a' }, { title: 'x', path: '//evil.example/' }, { title: 'y', path: '@evil.example/' }] }));
  assert.deepEqual(m[0].list, [{ title: 'ok', path: '/#/chat/a' }]);
  assert.equal(m[0].path, '/', 'three waiting: Pocket’s home');
  // One waiting whose only link is unsafe: Pocket's home, never the link.
  assert.equal(countsOf(status({ counts: { waiting: 1 }, waiting: [{ title: 'x', path: '//evil.example/' }] }))[0].path, '/');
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
  for (const [reason, words] of [['signin', 'Sign in to Pocket'], ['unpaired', 'This browser is no longer connected'], ['unreachable', 'Pocket is not answering'], ['off', 'Connected browsers is off in Pocket'], ['rate', 'Pocket is busy'], ['refused', 'Pocket refused the request'], ['access', 'Chrome is not allowed to reach Pocket'], ['whatever', 'Pocket is not answering']]) {
    const b = badgeFor({ ok: false, reason, message: 'Details.' });
    assert.deepEqual([b.text, b.color, b.title], ['!', COLORS.problem, `Pocket: ${words}. Details.`], reason);
  }
});

test('badge: a right-click send flashes its result, then the status comes back', () => {
  const now = 1_000_000;
  const okTask = sendFlash({ ok: true }, 'task', now), okStart = sendFlash({ ok: true }, 'start', now), refused = sendFlash({ ok: false, message: 'Tasks is off on this Pocket.' }, 'task', now);
  assert.deepEqual(okTask, { text: '✓', title: 'Added to your Pocket tasks', tone: 'ok', until: now + FLASH_MS });
  assert.equal(okStart.title, 'Start card opened in Pocket');
  assert.equal(sendFlash({ ok: true, data: { existing: true } }, 'task', now).title, 'Already in your Pocket tasks', 'it went to a task already open');
  assert.deepEqual([refused.text, refused.title, refused.tone], ['!', 'Not added to Pocket: Tasks is off on this Pocket.', 'problem']);
  assert.equal(sendFlash({ ok: false, message: 'Only web pages can be attached.' }, 'attach', now).title, 'Not attached: Only web pages can be attached.');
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

test('the manifest asks for storage, alarms, the menu, activeTab and scripting, for a Pocket site only when you connect, (0.3.0) for tabs only when you allow it, and (0.4.0) for all sites only when you lend all of Chrome', () => {
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.version, '0.10.0');
  // scripting only works in a tab activeTab has given; it adds no install warning and no site.
  // 0.9.0: declarativeNetRequest stops a tracking picture in Gmail before Chrome asks for it. Chrome does not let it be
  // optional. Its rules are made only for Gmail tabs, after the owner turns the blocker on and allows Gmail's site; it
  // cannot read a page or a request (that would be declarativeNetRequestFeedback or webRequest, which are not asked for).
  assert.deepEqual(m.permissions, ['storage', 'alarms', 'contextMenus', 'activeTab', 'scripting', 'declarativeNetRequest']);
  assert.doesNotMatch(JSON.stringify(m), /declarativeNetRequestFeedback|declarativeNetRequestWithHostAccess|webRequest|declarative_net_request/, 'no reading of requests, and no rule that ships with the extension');
  // 0.4.0: all sites is optional, asked for when the owner lends all of Chrome or an agent browser, never at install.
  assert.deepEqual(m.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', '<all_urls>']);
  // The owner's stop from the keyboard.
  assert.deepEqual(m.commands, { 'take-back': { suggested_key: { default: 'Alt+Shift+K' }, description: 'Take back control of Chrome from Pocket' },
    // 0.5.0: a picture of the tab into the conversation used last.
    'attach-screenshot': { suggested_key: { default: 'Alt+Shift+S' }, description: 'Attach a screenshot of this tab to Pocket' },
    // 0.7.0: in Gmail, the conversation onto the Pocket Inbox.
    'add-to-inbox': { suggested_key: { default: 'Alt+Shift+M' }, description: 'In Gmail: add the conversation to your Pocket Inbox' } });
  // Chrome never gives an extension a key it uses itself: 0.4.0 asked for Alt+Shift+P (new tab group on Windows and Linux)
  // and the shortcut was never bound. Chrome's own Alt+Shift letters, from chrome/browser/ui/accelerator_table.cc (2026-12-02).
  for (const name of Object.keys(m.commands)) {
    const key = /^Alt\+Shift\+([A-Z])$/.exec(m.commands[name].suggested_key.default);
    assert.ok(key && !'ABCDINPRTWXZ'.includes(key[1]), name + ': the suggested key is one Chrome does not keep for itself');
  }
  assert.equal(new Set(Object.values(m.commands).map(c => c.suggested_key.default)).size, 3, 'each shortcut has its own key');
  // 0.7.0: the script that runs in Gmail is registered when the owner turns it on in Options, never listed here.
  assert.equal(m.content_scripts, undefined, 'no content script at install');
  assert.equal(m.host_permissions, undefined, 'no site is granted up front');
  assert.equal(m.chrome_url_overrides, undefined, 'no New Tab override');
  for (const size of ['16', '32', '48', '128']) assert.ok(fs.existsSync(path.join(dir, m.icons[size])), m.icons[size]);
  for (const f of [m.background.service_worker, m.action.default_popup, m.options_ui.page]) assert.ok(fs.existsSync(path.join(dir, f)), f);
  // Nothing in the shipped files reaches anywhere but the paired Pocket: no remote script, style or font.
  const shipped = ['background.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'pocket.css', 'lib/pocket.js', 'lib/badge.js', 'lib/dom.js', 'lib/capture.js', 'lib/tabs.js', 'lib/gmail.js', 'gmail.js', 'gmail-trackers.js', 'gmail-block.js', 'gmail-track.js'];
  // Every file that ships is in that list (tools/ never ships).
  const all = fs.readdirSync(dir, { recursive: true }).filter(f => /\.(js|mjs|html|css)$/.test(f) && !f.startsWith('tools')).sort();
  assert.deepEqual(all, [...shipped].sort());
  for (const f of shipped) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /(?:src|href)=["']https?:|@import|url\(\s*["']?https?:|importScripts|eval\(|new Function/, f);
    assert.doesNotMatch(text, /storage\.sync/, f + ' never uses synced storage');
    assert.doesNotMatch(text, /\bdebugger\b/, f + ' never asks for the debugger');
    // Every site is named in one place only (lib/tabs.js ALL); everything else uses that name.
    assert.equal((text.match(/<all_urls>/g) || []).length, f === 'lib/tabs.js' ? 1 : 0, f + ' names every site only through ALL');
  }
  assert.equal(ALL, '<all_urls>');
  // 0.10.0: Chrome's notifications (someone opened an email you sent) are asked for when the owner turns tracking on.
  assert.deepEqual(m.optional_permissions, ['tabs', 'notifications'], 'listing tabs and showing notifications are asked for when you allow them, never at install');
  assert.doesNotMatch(JSON.stringify({ ...m, optional_permissions: undefined, optional_host_permissions: undefined }), /debugger|<all_urls>|"tabs"|notifications/);
});

test('the function that runs in the page reads what the page shows, never a form field', () => {
  const src = visibleText.toString();
  assert.match(src, /document\.body\?\.innerText/);
  assert.doesNotMatch(src, /\.value\b|querySelector|getElementsBy|elements|FormData|\binput\b|textarea|getSelection/i);
  // chrome.scripting sends only its source: it uses nothing from the module around it.
  assert.doesNotMatch(src, /TEXT_MAX|SHOT|pageOf|chrome\./);
  // popup.js and the rest run nothing in a page; background.js only in a lent tab (0.3.0) or a tab of a wide attach
  // (0.4.0), through one call each that runs the read, click and type functions of lib/tabs.js, and (0.4.0, `back`)
  // the page's own history.back(), and nothing else.
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  for (const f of ['popup.js', 'options.js', 'lib/pocket.js', 'lib/badge.js', 'lib/tabs.js', 'lib/gmail.js', 'gmail.js', 'gmail-trackers.js', 'gmail-block.js', 'gmail-track.js']) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /executeScript/, f);
  const bg = fs.readFileSync(path.join(dir, 'background.js'), 'utf8');
  // 0.7.0: and gmail.js, a file of the extension's own, into the Gmail tabs that are open when the owner turns it on.
  // 0.9.0: and the blocker's two files, the same way.
  // 0.10.0: the blocker's files once more, into a Gmail tab it is not running in (a tab open across an update), and the
  // tracker's one file, the same two ways.
  assert.equal(bg.match(/executeScript\(/g).length, 7, 'one run() for a lent tab, one for a wide attach, one that puts gmail.js into open Gmail tabs, two that put the blocker there, two that put the tracker there');
  assert.equal(bg.match(/executeScript\(\{ target: \{ tabId: t\.id \}, files: \['gmail\.js'\] \}\)/g).length, 1, 'the third runs a file, never a function with arguments');
  assert.equal(bg.match(/executeScript\(\{ target: \{ tabId: t\.id \}, files: BLOCK_FILES \}\)/g).length, 2, 'the blocker: the extension\'s own two files');
  assert.equal(bg.match(/executeScript\(\{ target: \{ tabId: t\.id \}, files: TRACK_FILES \}\)/g).length, 2, 'the tracker: the extension\'s own file');
  assert.equal(bg.match(/files: /g).length, 5);
  assert.equal(bg.match(/const run = async/g).length, 2);
  const ran = [...bg.matchAll(/\brun\((?:tab\.id, )?([^,]+),/g)].map(x => x[1]);
  // Every call of run() is one of these (none slips past the pattern with another first argument).
  assert.equal(ran.length, bg.match(/\brun\(/g).length);
  assert.deepEqual([...new Set(ran)].sort(), ['() => { history.back(); }', 'pageClick', 'pageRead', 'pageType']);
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
  assert.deepEqual(missedAfter(['text'], { shot: 'x' }, { dropped: ['shot'], data: { existing: true } }), [], 'a task already open has the page: nothing is missed');
  assert.equal(missedNote(['shot']), 'It went without a screenshot.');
  assert.equal(missedNote(['text']), 'It went without the page\'s text.');
  // The badge after a right-click send (or a popup send that closed as Pocket came forward).
  assert.equal(sendFlash({ ok: true, missed: ['shot'] }, 'start', 0).title, 'Start card opened in Pocket. It went without a screenshot.');
  assert.equal(sendFlash({ ok: true, missed: ['text', 'shot'] }, 'task', 0).title, 'Added to your Pocket tasks. This page can\'t be read, so only its address went.');
  assert.equal(sendFlash({ ok: true }, 'attach', 0).title, 'Attached to your conversation in Pocket');
  assert.equal(sendFlash({ ok: true, data: { title: 'Fabrikam camera outage' }, missed: ['shot'] }, 'attach', 0).title, 'Attached to Fabrikam camera outage in Pocket. It went without a screenshot.');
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
    if (url.endsWith('/api/bridge/conversation/' + id)) return answer(200, { ok: true, session: id, title: 'Fabrikam camera outage' });
    if (url.includes('/api/bridge/conversation/')) return answer(404, { error: 'There is no such conversation in Pocket.', code: 'no_conversation' });
    return answer(201, { ok: true, session: id, title: 'Fabrikam camera outage', path: '/#/chat/' + id, files: [{ name: 'page-e.example.md' }] });
  };
  assert.equal((await conversationTitle(id)).data.title, 'Fabrikam camera outage');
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
  assert.deepEqual(await openConversation(base), { tabId: 3, windowId: 4, session: 'bbbbbb-2', at: 20 });
  globalThis.chrome.tabs.query = async () => { throw new Error('no access'); };
  assert.equal(await openConversation(base), null);
});

// ---------- 0.5.0: the conversation Attach and Give control go to ----------

test('the chosen conversation is kept for this Chrome session only, and only when it is a conversation id', async t => {
  const { local, session, sync } = fakeChrome();
  t.after(() => { delete globalThis.chrome; });
  assert.equal(await getTarget(), null);
  await setTarget({ session: 'aaaaaa-1', title: 'T'.repeat(300) }, 77);
  assert.deepEqual(session.data[TARGET_KEY], { session: 'aaaaaa-1', title: 'T'.repeat(120), at: 77 });
  assert.deepEqual(await getTarget(), { session: 'aaaaaa-1', title: 'T'.repeat(120), at: 77 });
  assert.deepEqual([local.data, sync.data], [{}, {}], 'never on disk, never synced');
  session.data[TARGET_KEY] = { session: '../../etc', title: 'x', at: 1 };
  assert.equal(await getTarget(), null, 'something that is not an id is not a conversation');
  session.data[TARGET_KEY] = 'junk';
  assert.equal(await getTarget(), null);
  // A Chrome with no session storage (or one that fails): nothing chosen, nothing thrown.
  globalThis.chrome = { storage: { session: { get: async () => { throw new Error('quota'); }, set: async () => { throw new Error('quota'); } } } };
  assert.equal(await getTarget(), null);
  await setTarget({ session: 'aaaaaa-1', title: 'x' });
  globalThis.chrome = { storage: {} };
  assert.equal(await getTarget(), null);
  await setTarget({ session: 'aaaaaa-1', title: 'x' });
});

test('targetOrder: the conversation used last, between the one open in Pocket and the one chosen', () => {
  const open = { session: 'open-00001', tabId: 3, windowId: 4, at: 50 }, chosen = { session: 'chosen-001', title: 'C', at: 60 };
  assert.deepEqual(targetOrder(null, null), []);
  assert.deepEqual(targetOrder(open, null), [open]);
  assert.deepEqual(targetOrder(null, chosen), [chosen]);
  assert.deepEqual(targetOrder(open, chosen), [chosen, open], 'chosen after the Pocket tab was last looked at');
  assert.deepEqual(targetOrder({ ...open, at: 60 }, chosen), [{ ...open, at: 60 }, chosen], 'a tie goes to what is on screen');
  assert.deepEqual(targetOrder({ ...open, at: 90 }, chosen), [{ ...open, at: 90 }, chosen]);
  assert.deepEqual(targetOrder({ ...open, at: undefined }, chosen), [chosen, { ...open, at: undefined }], 'a tab Chrome gives no time for');
});

test('targetConversation: the one used last that Pocket still has; none is null, and trouble is not “none”', async t => {
  const { session } = fakeChrome();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; delete globalThis.chrome; });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  const base = 'https://p.example', OPEN = 'open-00001', CHOSEN = 'chosen-001';
  let tabs = [], gone = new Set(), down = false;
  const asked = [];
  globalThis.chrome.tabs = { query: async () => tabs };
  globalThis.fetch = async url => {
    const id = decodeURIComponent(String(url).split('/').pop());
    asked.push(id);
    if (down) return answer(503, null);
    return gone.has(id) ? answer(404, { error: 'That conversation is not on this Pocket.', code: 'no_conversation' }) : answer(200, { ok: true, session: id, title: 'Title of ' + id });
  };
  const pocketTab = at => [{ id: 3, windowId: 4, url: base + '/#/chat/' + OPEN, lastAccessed: at }];

  assert.equal(await targetConversation(base), null, 'nothing open, nothing chosen');
  assert.deepEqual(asked, [], 'and Pocket is not asked');

  tabs = pocketTab(50);
  assert.deepEqual(await targetConversation(base), { session: OPEN, title: 'Title of ' + OPEN, tabId: 3, windowId: 4 });

  await setTarget({ session: CHOSEN, title: 'old title' }, 60);
  assert.deepEqual(await targetConversation(base), { session: CHOSEN, title: 'Title of ' + CHOSEN }, 'chosen later: it wins, with Pocket\'s title for it and no tab');
  tabs = pocketTab(90);
  assert.equal((await targetConversation(base)).session, OPEN, 'the Pocket tab was looked at since');

  // The newer one is gone from Pocket: the other one, not nothing.
  tabs = pocketTab(50); gone = new Set([CHOSEN]); asked.length = 0;
  assert.deepEqual(await targetConversation(base), { session: OPEN, title: 'Title of ' + OPEN, tabId: 3, windowId: 4 });
  assert.deepEqual(asked, [CHOSEN, OPEN]);
  gone = new Set([CHOSEN, OPEN]);
  assert.equal(await targetConversation(base), null);

  // The chosen one is the one open in Pocket: its tab comes with it.
  gone = new Set(); session.data[TARGET_KEY] = { session: OPEN, title: 'x', at: 99 };
  assert.deepEqual(await targetConversation(base), { session: OPEN, title: 'Title of ' + OPEN, tabId: 3, windowId: 4 });

  // Pocket not answering is not "no conversation": undefined, so the popup shows neither a list nor a name.
  down = true; asked.length = 0;
  assert.equal(await targetConversation(base), undefined);
  assert.equal(asked.length, 1, 'and the second one is not tried');
  // findTarget is the same answer with the trouble kept, for the shortcut to say.
  const found = await findTarget(base);
  assert.deepEqual(Object.keys(found), ['problem']); assert.equal(found.problem.ok, false); assert.equal(typeof found.problem.message, 'string');
  down = false;
  assert.deepEqual(await findTarget(base), { target: { session: OPEN, title: 'Title of ' + OPEN, tabId: 3, windowId: 4 } });
  gone = new Set([CHOSEN, OPEN]);
  assert.deepEqual(await findTarget(base), { target: null });
});

test('a conversation that can\'t control Chrome says why, in Pocket\'s words, and anything else says nothing', async t => {
  assert.deepEqual(noControlOf({ noControl: ' OpenRouter conversations can\'t control Chrome. ' }), { noControl: 'OpenRouter conversations can\'t control Chrome.' });
  assert.deepEqual(noControlOf({ noControl: 'x'.repeat(500) }), { noControl: 'x'.repeat(200) });
  for (const v of [undefined, null, {}, { noControl: '' }, { noControl: '   ' }, { noControl: true }, { noControl: { a: 1 } }, { noControl: 7 }]) assert.deepEqual(noControlOf(v), {});
  const { session } = fakeChrome();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; delete globalThis.chrome; });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  globalThis.chrome.tabs = { query: async () => [] };
  session.data[TARGET_KEY] = { session: 'acp:ses_0001', title: 'x', at: 5 };
  globalThis.fetch = async () => answer(200, { ok: true, session: 'acp:ses_0001', title: 'On OpenRouter', noControl: 'OpenRouter conversations can\'t control Chrome.' });
  assert.deepEqual(await targetConversation('https://p.example'), { session: 'acp:ses_0001', title: 'On OpenRouter', noControl: 'OpenRouter conversations can\'t control Chrome.' });
});

test('olderThan: a Pocket older than the one that lists conversations, and never a version it cannot read', () => {
  assert.equal(LIST_SINCE, '1.142.0');
  for (const v of ['1.137.0', '1.140.1', '1.140.99', '1.141.0', '0.999.999', '1.9.0', '1.140.1-beta']) assert.equal(olderThan(v, LIST_SINCE), true, v);
  for (const v of ['1.142.0', '1.142.1', '1.143.0', '2.0.0', '10.0.0', '1.142.0-beta']) assert.equal(olderThan(v, LIST_SINCE), false, v);
  for (const v of [undefined, null, '', 'junk', '1.140', 'v1.140.1', '1.140.x', {}, 1.14, '1.2.3.4']) assert.equal(olderThan(v, LIST_SINCE), false, String(v));
  assert.equal(olderThan('1.0.0', 'junk'), false);
});

test('recentConversations: asks this Pocket with the device token, and only when connected and allowed', async t => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; delete globalThis.chrome; });
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push([url, init.method || 'GET', init.headers?.authorization || init.headers?.Authorization || '']); return answer(200, { ok: true, conversations: [{ session: 'aaaaaa-1', title: 'One', running: true }] }); };
  fakeChrome();
  assert.equal((await recentConversations()).reason, 'unpaired');
  assert.equal(seen.length, 0);
  await setPocket({ base: 'https://p.example', token: TOKEN });
  const res = await recentConversations();
  assert.deepEqual(res.data.conversations, [{ session: 'aaaaaa-1', title: 'One', running: true }]);
  assert.deepEqual(seen, [['https://p.example/api/bridge/conversations', 'GET', 'Bearer ' + TOKEN]]);
  // The site permission for Pocket was taken away in Chrome: not asked at all.
  fakeChrome({ access: () => false });
  await setPocket({ base: 'https://p.example', token: TOKEN });
  const no = await recentConversations();
  assert.equal(no.ok, false);
  assert.equal(seen.length, 1);
});

// ---------- 0.3.0: control of a tab (lib/tabs.js) ----------

test('tabs: a site and its Chrome permission pattern; only web pages, http only on this computer', () => {
  assert.equal(hostOf('https://Cams.Example.com:8443/p?q=1'), 'cams.example.com');
  for (const bad of ['chrome://extensions', 'file:///etc/passwd', 'javascript:alert(1)', 'nope', '']) assert.equal(hostOf(bad) === '' || sitePattern(bad) === '', true, bad);
  assert.equal(sitePattern('https://a.example.com:8443/x'), 'https://a.example.com/*');
  assert.equal(sitePattern('http://localhost:3000/'), 'http://localhost/*');
  assert.equal(sitePattern('http://example.com/'), '', 'plain http off this computer is not lent');
});

// 0.4.0: parseNever/onNeverList became parseSites/onSiteList. A line is a site, *.site, or (new) a page and what is under it.
test('tabs: the block list as typed; a site covers its subdomains; a path is that page and below', () => {
  const text = 'secure.chase.com\n\n*.BankOfAmerica.com  # every branch\nhttps://www.paypal.com/signin\nexample.com:8443/x\nnot a site\n*.\nsecure.chase.com';
  const { rules, bad } = parseSites(text);
  // An address pasted whole keeps its path now (scheme, port, query and #… dropped): it names that page.
  assert.deepEqual(rules, ['secure.chase.com', '*.bankofamerica.com', 'www.paypal.com/signin', 'example.com/x']);
  assert.deepEqual(bad, ['not a site', '*.']);
  const on = (host, r = rules) => onSiteList(`https://${host}/`, r);
  assert.equal(on('bankofamerica.com'), true);
  assert.equal(on('login.bankofamerica.com'), true);
  assert.equal(on('evilbankofamerica.com'), false);
  assert.equal(on('chase.com'), false, 'a listed host does not cover its parent');
  assert.equal(on('x.secure.chase.com'), true, 'it covers its subdomains, with or without *. (Brad, 2026-12-02)');
  assert.equal(on('a.b.secure.chase.com'), true);
  assert.equal(on('notsecure.chase.com'), false, 'at a dot only');
  assert.equal(on('secure.chase.com.evil.test'), false, 'and only from the end');
  assert.equal(on('SECURE.Chase.com'), true, 'host in any case');
  assert.equal(onSiteList('', rules), false);
  // A list Chrome could not give us (getNever and getLook answer [EVERY_SITE]) is every web page, and nothing else.
  assert.equal(EVERY_SITE, '*');
  assert.equal(onSiteList('https://anything.test/a?b', [EVERY_SITE]), true);
  assert.equal(onSiteList('chrome://settings', [EVERY_SITE]), false);
  assert.equal(blockedFor('https://anything.test/', { never: [EVERY_SITE] }), 'never');
  assert.deepEqual(parseSites('*').rules, [], 'and no line a person types becomes that rule');
  for (const notWeb of ['chrome://settings', 'file:///secure.chase.com', 'ftp://secure.chase.com/', 'javascript:alert(1)']) assert.equal(onSiteList(notWeb, ['secure.chase.com']), false, notWeb);
  assert.equal(onSiteList('http://secure.chase.com/', rules), true, 'http and https alike');
  assert.equal(onSiteList('https://secure.chase.com:8443/x', rules), true, 'any port');
  // page rules
  assert.equal(onSiteList('https://www.paypal.com/signin', rules), true);
  assert.equal(onSiteList('https://www.paypal.com/signin/', rules), true);
  assert.equal(onSiteList('https://www.paypal.com/signin/step2?x=1#y', rules), true, 'below the page');
  assert.equal(onSiteList('https://www.paypal.com/SignIn', rules), true, 'path in any case');
  assert.equal(onSiteList('https://www.paypal.com/signinx', rules), false, 'a prefix only at a / boundary');
  assert.equal(onSiteList('https://www.paypal.com/', rules), false, 'the rest of the site is not on the list');
  assert.equal(onSiteList('https://paypal.com/signin', rules), false, 'nor another host');
  assert.equal(onSiteList('https://m.www.paypal.com/signin/step2', rules), true, 'the same page on a subdomain');
  assert.equal(onSiteList('https://m.www.paypal.com/', rules), false);
  assert.equal(onSiteList('https://example.com:8443/x/y', rules), true);
  assert.equal(onSiteList('https://example.com/', rules), false);
  // a wildcard with a page
  const wp = parseSites('*.corp.com/admin/').rules;
  assert.deepEqual(wp, ['*.corp.com/admin']);
  assert.equal(onSiteList('https://a.corp.com/admin/users', wp), true);
  assert.equal(onSiteList('https://corp.com/admin', wp), true);
  assert.equal(onSiteList('https://a.corp.com/home', wp), false);
  // A trailing slash alone is the whole site; parseSites of nothing is nothing.
  assert.deepEqual(parseSites('shop.com/\nhttps://shop.com\n\n# only a note').rules, ['shop.com']);
  assert.deepEqual(parseSites(null), { rules: [], bad: [] });
  assert.equal(onSiteList('https://x.com/', null), false);
  // Not a web address: refused, as typed.
  assert.deepEqual(parseSites('ftp://files.example.com\n  bad_host.com  ').bad, ['ftp://files.example.com', 'bad_host.com']);
});

test('tabs: a list saved before 0.4.0 reads as whole sites (sitesOnly)', () => {
  const text = 'secure.chase.com\n\n*.BankOfAmerica.com  # every branch\nhttps://www.paypal.com/signin\nexample.com:8443/x\nnot a site\n*.\nsecure.chase.com';
  assert.equal(sitesOnly(text), 'secure.chase.com\n*.bankofamerica.com\nwww.paypal.com\nexample.com');
  // What it was for: read by parseSites, the old list still covers every page of those sites.
  const rules = parseSites(sitesOnly(text)).rules;
  assert.deepEqual(rules, ['secure.chase.com', '*.bankofamerica.com', 'www.paypal.com', 'example.com']);
  assert.equal(onSiteList('https://www.paypal.com/anything', rules), true);
  assert.equal(onSiteList('https://example.com/other', rules), true);
  assert.equal(sitesOnly(''), '');
  assert.equal(sitesOnly(null), '');
  assert.equal(sitesOnly(sitesOnly(text)), sitesOnly(text), 'running it twice changes nothing');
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

test('tabs (0.4.0): blockedFor with wide and own, and a page rule on the block list', () => {
  // A single lent tab needs a site Chrome can be asked for (https, or http on this computer); a wide attach takes any web page.
  assert.equal(blockedFor('http://intranet.example.com/', {}), 'page');
  assert.equal(blockedFor('http://intranet.example.com/', { wide: true }), null);
  assert.equal(blockedFor('http://localhost:3000/', {}), null);
  for (const notWeb of ['chrome://settings', 'about:blank', 'file:///etc/passwd', 'chrome-extension://abc/popup.html', '']) assert.equal(blockedFor(notWeb, { wide: true }), 'page', notWeb);
  // own: more host names of the paired Pocket (Pocket sends them with each wide command)
  const own = ['pocket.internal', '127.0.0.1'];
  assert.equal(blockedFor('https://pocket.internal/#/chat/x', { own, wide: true }), 'own');
  assert.equal(blockedFor('http://127.0.0.1:3610/', { own, wide: true }), 'own');
  assert.equal(blockedFor('https://sub.pocket.internal/', { own, wide: true }), null, 'own names hosts exactly');
  assert.equal(blockedFor('https://pocket.internal/', { wide: true }), null, 'without own, another host');
  assert.equal(blockedFor('https://pocket.internal/', { own: null, wide: true }), null, 'own may be missing');
  assert.equal(blockedFor('http://pocket.example.com:8080/x', { pocketBase: 'https://pocket.example.com', wide: true }), 'own', 'the paired host at any port or scheme');
  // own wins over the block list; a page rule blocks only that page
  assert.equal(blockedFor('https://pocket.internal/', { own, never: ['pocket.internal'], wide: true }), 'own');
  const never = parseSites('bank.com/transfers').rules;
  assert.equal(blockedFor('https://bank.com/transfers/new', { never, wide: true }), 'never');
  assert.equal(blockedFor('https://bank.com/statements', { never, wide: true }), null);
  assert.equal(blockedFor('https://team.cloudflareaccess.com/', { wide: true }), 'own');
  assert.equal(blockedFor('https://docs.example.com/'), null, 'no options at all');
});

test('tabs (0.4.0): isWide is all of Chrome or the agent browser, nothing else', () => {
  assert.equal(isWide({ mode: 'chrome' }), true);
  assert.equal(isWide({ mode: 'agent' }), true);
  for (const a of [{ mode: 'tab' }, {}, { mode: 'CHROME' }, { mode: '' }, null, undefined, 0, 'chrome']) assert.equal(isWide(a), false, JSON.stringify(a));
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
  // 0.4.0: the look-only list reads the same way; a wide attach is never "of" a tab.
  assert.deepEqual(await getLook(), []);
  local.data[LOOK_KEY] = 'docs.example.com/admin\n*.wiki.example.com\n!!';
  assert.deepEqual(await getLook(), ['docs.example.com/admin', '*.wiki.example.com']);
  local.data[ATTACH_KEY] = { ta_1: { id: 'ta_1', mode: 'chrome', tabId: 5 }, ta_2: { id: 'ta_2', mode: 'tab', tabId: 5 }, ta_3: { id: 'ta_3', mode: 'agent', tabId: 7 }, ta_4: { id: 'ta_4', tabId: 7 } };
  assert.equal((await attachOfTab(5)).id, 'ta_2');
  assert.equal((await attachOfTab(7)).id, 'ta_4', 'an attach from before 0.4.0 has no mode: a single tab');
  assert.deepEqual((await wideAttaches()).map(a => a.id).sort(), ['ta_1', 'ta_3']);
  local.data[ATTACH_KEY] = { ta_3: { id: 'ta_3', mode: 'agent', tabId: 7 } };
  assert.equal(await attachOfTab(7), null);
});

test('tabs (0.4.0): a block list saved before 0.4.0 is carried over once as whole sites; a new install is left alone', async () => {
  // carryLists runs once per module instance (a page or the worker), so each case loads its own copy of lib/tabs.js.
  const fresh = async n => import(`../chrome-extension/lib/tabs.js?carry=${n}`);
  // an old list
  let { local } = fakeChrome();
  local.data[NEVER_KEY] = 'https://www.paypal.com/signin\nexample.com:8443/x\n*.Bank.com # note\nnot a site';
  let T = await fresh(1);
  assert.deepEqual(await T.getNever(), ['www.paypal.com', 'example.com', '*.bank.com'], 'whole sites, as the old version read them');
  assert.equal(local.data[LISTS_KEY], 2);
  assert.equal(local.data[NEVER_KEY], 'www.paypal.com\nexample.com\n*.bank.com');
  // Once: a page rule the owner adds after the carry stays a page rule, in this instance and the next.
  local.data[NEVER_KEY] += '\nbank.com/transfers';
  assert.deepEqual(await T.getNever(), ['www.paypal.com', 'example.com', '*.bank.com', 'bank.com/transfers']);
  T = await fresh(2);
  assert.deepEqual(await T.getNever(), ['www.paypal.com', 'example.com', '*.bank.com', 'bank.com/transfers']);
  // a new install: no list, nothing written but the marker
  ({ local } = fakeChrome());
  T = await fresh(3);
  assert.deepEqual(await T.getNever(), []);
  assert.deepEqual(local.data, { [LISTS_KEY]: 2 });
  // already carried (marker set): a page rule is never widened
  ({ local } = fakeChrome());
  local.data[LISTS_KEY] = 2; local.data[NEVER_KEY] = 'bank.com/transfers';
  T = await fresh(4);
  assert.deepEqual(await T.getNever(), ['bank.com/transfers']);
  assert.equal(local.data[NEVER_KEY], 'bank.com/transfers');
  // The look-only list is new in 0.4.0: never rewritten.
  ({ local } = fakeChrome());
  local.data[LOOK_KEY] = 'docs.example.com/admin';
  T = await fresh(5);
  assert.deepEqual(await T.getLook(), ['docs.example.com/admin']);
  assert.equal(local.data[LOOK_KEY], 'docs.example.com/admin');
});

test('tabs (0.4.0): the carry-over runs under the extension\'s one lock when the browser has Web Locks', async () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const held = [];
  let inLock = false;
  const locks = { request: async (name, fn) => { held.push(name); inLock = true; try { return await fn(); } finally { inLock = false; } } };
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true, writable: true });
  try {
    const { local } = fakeChrome();
    local.data[NEVER_KEY] = 'https://www.paypal.com/signin';
    const realSet = local.set;
    let setInLock = null;
    local.set = async (...a) => { setInLock = inLock; return realSet.apply(local, a); };
    const T = await import('../chrome-extension/lib/tabs.js?carry=locks');
    assert.deepEqual(await T.getNever(), ['www.paypal.com']);
    assert.deepEqual(held, ['pocket-lists'], 'one request, on the shared lock name');
    assert.equal(setInLock, true, 'the rewrite happened while the lock was held');
    await T.getNever(); await T.carryLists();
    assert.equal(held.length, 1, 'once per instance');
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
  }
});

test('tabs: the extension asks only for what it needs: tabs is optional, no debugger, all sites optional (0.4.0)', () => {
  const m = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../chrome-extension/manifest.json'), 'utf8'));
  assert.equal(m.version, '0.10.0');
  assert.deepEqual(m.optional_permissions, ['tabs', 'notifications']);
  assert.ok(!m.permissions.includes('debugger') && !m.permissions.includes('tabs') && !(m.host_permissions || []).length);
  assert.ok(m.permissions.includes('scripting'));
  // All sites is never granted at install: only optional, and never with the other permissions.
  assert.ok(m.optional_host_permissions.includes('<all_urls>'));
  assert.ok(!m.permissions.includes('<all_urls>') && !m.optional_permissions.includes('<all_urls>'));
  assert.equal(m.incognito, undefined, 'Chrome\'s default (spanning): the worker sees the agent browser\'s private window');
});

// ---- 0.7.0: Add to Pocket Inbox in Gmail (lib/gmail.js) ----

test('gmail: only conversation ids and a mailbox address leave Gmail\'s page, and only Gmail\'s own top frame is believed', async () => {
  const { cleanThreads, cleanAccount, fromGmail, gmailSummary, GMAIL_PATTERN, GMAIL_MAX } = await import('../chrome-extension/lib/gmail.js');
  const A = '19b2c3d4e5f60718', B = '19b2c3d4e5f60719';
  assert.equal(GMAIL_PATTERN, 'https://mail.google.com/*'); assert.equal(GMAIL_MAX, 20);
  assert.deepEqual(cleanThreads([A, A, B, 'x', A.toUpperCase(), '', null, 5, { id: A }, '<b>' + A]), [A, B], 'ids only, each once, in order');
  assert.deepEqual(cleanThreads(A), [A]); assert.deepEqual(cleanThreads(undefined), []); assert.deepEqual(cleanThreads('nope'), []);
  assert.equal(cleanAccount(' Owner@Example.com '), 'owner@example.com');
  for (const bad of ['', 'owner', 'owner@', '@example.com', 'a b@example.com', 'owner@example', 'o@e.c', '<owner@example.com>', 'x'.repeat(65) + '@example.com', 5, null, ['owner@example.com']]) assert.equal(cleanAccount(bad), '', String(bad));
  const tab = { id: 7 };
  assert.equal(fromGmail({ tab, frameId: 0, url: 'https://mail.google.com/mail/u/0/#inbox' }), true);
  for (const s of [null, {}, { frameId: 0, url: 'https://mail.google.com/mail/' }, { tab, frameId: 1, url: 'https://mail.google.com/mail/' }, { tab, url: 'https://mail.google.com/mail/' },
    { tab, frameId: 0, url: 'http://mail.google.com/mail/' }, { tab, frameId: 0, url: 'https://mail.google.com.evil.example/' }, { tab, frameId: 0, url: 'https://evil.example/?https://mail.google.com/' },
    { tab, frameId: 0, url: 'https://google.com/mail/' }, { tab, frameId: 0, url: 'not a url' }, { tab, frameId: 0 }]) assert.equal(fromGmail(s), false, JSON.stringify(s));

  // What the notice says for each way it can go.
  const ok = (state, extra = {}) => ({ ok: true, data: { ok: true, state, label: 'Pocket Inbox', path: '/#/inbox', ...extra } });
  const no = message => ({ ok: false, message });
  const soon1 = 'It shows there within a minute or two.', soonN = 'They show there within a minute or two.';
  assert.deepEqual(gmailSummary([A], [ok('requested')]), { tone: 'ok', text: 'Adding to your Pocket Inbox. ' + soon1, path: '/#/inbox', sent: [A] });
  assert.deepEqual(gmailSummary([A], [ok('waiting')]), { tone: 'ok', text: 'Already asked for. Pocket is adding it.', path: '/#/inbox', sent: [A] });
  assert.deepEqual(gmailSummary([A], [ok('listed', { entry: { id: '0123456789ab', path: '/#/inbox/0123456789ab' } })]), { tone: 'ok', text: 'Already in your Pocket Inbox.', path: '/#/inbox/0123456789ab', sent: [A] });
  // A path Pocket did not send in that form is not followed.
  for (const p of ['https://evil.example/', '/#/settings', '/#/inbox/../x', undefined, 5]) assert.equal(gmailSummary([A], [ok('listed', { entry: { path: p } })]).path, '/#/inbox', String(p));
  assert.equal(gmailSummary([A], [ok('requested', { quiet: true })]).text, 'Adding to your Pocket Inbox. Inbox Watch has not reported lately, so it shows there when it next runs.');
  assert.deepEqual(gmailSummary([A], [no('Inbox Watch is off on this Pocket.')]), { tone: 'err', text: 'Inbox Watch is off on this Pocket.', path: '', sent: [] });
  assert.equal(gmailSummary([A], [{ ok: false }]).text, 'Pocket did not take it.');
  assert.equal(gmailSummary([A, B], [ok('requested'), ok('requested')]).text, 'Adding 2 conversations to your Pocket Inbox. ' + soonN);
  assert.equal(gmailSummary([A, B], [ok('requested'), ok('listed')]).text, 'Adding 1 conversation to your Pocket Inbox. 1 was there already. ' + soonN);
  assert.equal(gmailSummary([A, B], [ok('listed'), ok('listed')]).text, 'All 2 are already in your Pocket Inbox.');
  assert.equal(gmailSummary([A, B], [ok('waiting'), ok('listed')]).text, 'All 2 were added already.');
  // One refused part way: it says how many went, and why the rest did not. The rest were never asked for.
  assert.deepEqual(gmailSummary([A, B, '19b2c3d4e5f6071a'], [ok('requested'), no('This browser has sent 60 conversations in ten minutes. Wait a little.')]),
    { tone: 'err', text: 'Added 1 of 3. This browser has sent 60 conversations in ten minutes. Wait a little.', path: '/#/inbox', sent: [A] });
});

// ---- 0.8.0: a conversation's status in Gmail, and Stop showing me these (lib/gmail.js) ----

test('gmail 0.8.0: Gmail\'s page is told ids and a status word only, and a sender is one plain address', async () => {
  const { cleanSender, cleanStatus, muteSummary, GMAIL_STATES } = await import('../chrome-extension/lib/gmail.js');
  const A = '19b2c3d4e5f60718', B = '19b2c3d4e5f60719', C = '19b2c3d4e5f6071a';
  assert.deepEqual(GMAIL_STATES, ['new', 'open', 'working', 'done']);
  assert.equal(cleanSender(' News@Vendor.Example '), 'news@vendor.example');
  assert.equal(cleanSender('first.last+tag@sub.vendor-name.example'), 'first.last+tag@sub.vendor-name.example');
  // Nothing that means something in a Gmail filter or search: a wildcard, a list, a quote, a space, an operator.
  for (const bad of ['', 'vendor.example', '@vendor.example', 'news@vendor', '*@vendor.example', 'a@b.example,c@d.example', 'a@b.example OR is:starred', '{a b}@vendor.example', '"news"@vendor.example', '<news@vendor.example>',
    '-news@vendor.example', 'news@vendor.example\nbcc@x.example', 'n'.repeat(65) + '@vendor.example', 5, null, ['news@vendor.example'], { from: 'news@vendor.example' }]) assert.equal(cleanSender(bad), '', JSON.stringify(bad));

  // What Pocket answered, cut down to what the page may be told.
  const told = cleanStatus({ ok: true, on: true, why: '', label: 'Pocket Inbox', filter: true, filterLabel: ' Pocket Filtered ',
    threads: { [A]: { state: 'new', id: '0123456789ab', title: 'Quote for the pool cameras', from: 'marcus@lindqvist.example' }, [B]: { state: 'done', id: 'not-an-id' }, [C]: { state: 'dismissed', id: '0123456789ac' }, 'not-a-thread': { state: 'new', id: '0123456789ad' }, [A.toUpperCase()]: { state: 'open' } },
    adding: [C, C, 'x', 7], muting: [{ from: 'news@vendor.example', at: '2026-12-18T15:00:00Z' }],
    muted: [{ from: 'News@Vendor.Example', at: '2026-12-18T15:00:00Z', ok: true, moved: 14, why: '', thread: A }, { from: 'nobody', at: '2026-12-18T15:00:00Z', ok: true }, { from: 'x@y.example', ok: true }, { from: 'bad@vendor.example', at: '2026-12-18T15:01:00Z', ok: 'yes', moved: -2, why: 'w'.repeat(300) }],
    entries: [{ title: 'never passed on' }] });
  assert.deepEqual(told, { known: true, on: true, filter: true, filterLabel: 'Pocket Filtered',
    threads: { [A]: { state: 'new', id: '0123456789ab' }, [B]: { state: 'done', id: '' } }, adding: [C],
    muted: [{ from: 'news@vendor.example', at: '2026-12-18T15:00:00Z', ok: true, moved: 14, why: '' }, { from: 'bad@vendor.example', at: '2026-12-18T15:01:00Z', ok: false, moved: 0, why: 'w'.repeat(200) }] });
  assert.doesNotMatch(JSON.stringify(told), /Quote|marcus|never passed on/);
  // An answer that is not one: known, off, and empty.
  for (const odd of [null, undefined, 'x', 5, [], { threads: 'x', adding: 'y', muted: 5 }]) assert.deepEqual(cleanStatus(odd), { known: true, on: false, filter: false, filterLabel: 'Pocket Filtered', threads: {}, adding: [], muted: [] }, JSON.stringify(odd));
  // No more than Gmail could show: two thousand conversations, a hundred on their way, ten results.
  const many = cleanStatus({ on: true, threads: Object.fromEntries(Array.from({ length: 2100 }, (_, i) => ['19b2c3d4e5f7' + String(i).padStart(4, '0'), { state: 'open', id: '0123456789ab' }])),
    adding: Array.from({ length: 150 }, (_, i) => '19b2c3d4e5f8' + String(i).padStart(4, '0')), muted: Array.from({ length: 15 }, (_, i) => ({ from: `s${i}@bulk.example`, at: 'x', ok: true })) });
  assert.deepEqual([Object.keys(many.threads).length, many.adding.length, many.muted.length], [2000, 100, 10]);

  // What the notice says about Stop showing me these.
  const F = 'news@vendor.example';
  assert.deepEqual(muteSummary(F, { ok: true, data: { ok: true, state: 'requested', from: F } }), { tone: 'ok', text: 'Asked. Mail from news@vendor.example skips your inbox within a minute or two.', path: '' });
  assert.equal(muteSummary(F, { ok: true, data: { state: 'requested', quiet: true } }).text, 'Asked. Mail from news@vendor.example skips your inbox once Inbox Watch next runs; it has not reported lately.');
  assert.equal(muteSummary(F, { ok: true, data: { state: 'waiting' } }).text, 'Already asked for. Pocket is making the filter for news@vendor.example.');
  assert.deepEqual(muteSummary(F, { ok: false, message: 'That is your own address. Mail from yourself is not filtered.' }), { tone: 'err', text: 'That is your own address. Mail from yourself is not filtered.', path: '' });
  assert.equal(muteSummary(F, { ok: false }).text, 'Pocket did not take it.');
  assert.equal(muteSummary(F, null).tone, 'err');
});

// ---- 0.9.0: Block email trackers (gmail-trackers.js, lib/gmail.js) ----

// gmail-trackers.js is a plain script Chrome runs in Gmail: it leaves one name on the page's global.
function loadTrackers() {
  vm.runInThisContext(fs.readFileSync(path.join(import.meta.dirname, '../chrome-extension/gmail-trackers.js'), 'utf8'));
  const T = globalThis.pocketTrackers;
  delete globalThis.pocketTrackers;
  return T;
}
const PROXY = 'https://ci3.googleusercontent.com/meips/ADKq_NbT4x=s0-d-e1-ft#';

test('trackers: Google\'s proxy address for an email\'s picture is read for the sender\'s own address, and nothing else is one', () => {
  const T = loadTrackers();
  assert.ok(Object.isFrozen(T));
  assert.deepEqual(T.proxied(PROXY + 'https://www.News.Vendor.example/img/hero.png?x=1'),
    { url: PROXY + 'https://www.News.Vendor.example/img/hero.png?x=1', original: 'https://www.News.Vendor.example/img/hero.png?x=1', host: 'news.vendor.example', path: '/img/hero.png', query: '?x=1' });
  // The older shape carries no address: it is still an email's picture.
  assert.deepEqual(T.proxied('https://ci5.googleusercontent.com/proxy/AbCdEf=s0-d'), { url: 'https://ci5.googleusercontent.com/proxy/AbCdEf=s0-d', original: '', host: '', path: '', query: '' });
  // Any Google-hosted picture that carries one.
  assert.equal(T.proxied('https://lh3.googleusercontent.com/x#https://a.example/p.png').host, 'a.example');
  // What it carries is not an address: still the proxy's, with nothing known of the sender.
  assert.deepEqual(T.proxied(PROXY + 'https://')?.host, '');
  for (const not of ['https://lh3.googleusercontent.com/a/avatar=s40', 'https://lh3.googleusercontent.com/x#section', 'http://ci3.googleusercontent.com/meips/x#https://a.example/p.png',
    'https://ci3.googleusercontent.com.evil.example/meips/x#https://a.example/p.png', 'https://evilgoogleusercontent.com/meips/x#https://a.example/p.png', 'https://mail.google.com/mail/u/0/images/cleardot.gif',
    'https://ci3.googleusercontent.com/other/x', 'https://news.vendor.example/img/hero.png', 'data:image/png;base64,AAAA', 'not an address', '', null, undefined, 5]) assert.equal(T.proxied(not), null, String(not));
});

test('trackers: the worker\'s two stop rules and the script\'s reading of an address agree, so nothing is stopped that the script cannot see', async () => {
  const T = loadTrackers();
  const { blockRules } = await import('../chrome-extension/lib/gmail.js');
  const res = blockRules([1]).map(r => new RegExp(r.condition.regexFilter, 'i'));
  const cases = [PROXY + 'https://news.vendor.example/a.png', PROXY + 'http://news.vendor.example/a.png', 'https://ci5.googleusercontent.com/proxy/AbCdEf=s0-d', 'https://CI3.googleusercontent.com/MEIPS/x',
    'https://lh3.googleusercontent.com/x#https://a.example/p.png', 'https://lh3.googleusercontent.com/x?y=1#HTTPS://a.example/p.png',
    'https://lh3.googleusercontent.com/a/avatar=s40', 'https://lh3.googleusercontent.com/x#section', 'https://ci3.googleusercontent.com/other/x', 'https://ci3x.googleusercontent.com/meips/x',
    'https://ci3.googleusercontent.com.evil.example/meips/x#https://a.example/p.png', 'https://evilgoogleusercontent.com/meips/x#https://a.example/p.png', 'https://news.vendor.example/a.png#https://b.example/',
    'https://mail.google.com/mail/u/0/images/cleardot.gif'];
  for (const c of cases) assert.equal(res.some(re => re.test(c)), T.proxied(c) !== null, c);
  assert.equal(cases.filter(c => T.proxied(c)).length, 6);
});

test('trackers: a known open tracker is one by its own address; a mail service\'s ordinary pictures are not', () => {
  const T = loadTrackers();
  const of = url => T.trackerOf(T.proxied(PROXY + url));
  const known = {
    'https://acme.us3.list-manage.com/track/open.php?u=1&id=2&e=3': 'Mailchimp',
    'https://mandrillapp.com/track/open.php?u=1&id=2': 'Mandrill',
    'https://u1234.ct.sendgrid.net/wf/open?upn=AbC': 'SendGrid',
    'https://email.vendor.example/wf/open?upn=AbC': 'SendGrid',
    'https://track.hubspot.com/__ptq.gif?a=1': 'HubSpot',
    'https://t.sidekickopen45.com/e3t/Cto/abc': 'HubSpot',
    'https://email.mg.vendor.example/o/eJwNzMENwCAIAMBpZAsIcZqGYlJjikb2T-p9D8sQhb9N3dLZpH4': 'Mailgun',
    'https://abc.r.us-east-1.awstrack.me/I0/0100/x': 'Amazon SES',
    'https://click.vendor.example/open.aspx?ffcb10-fe=1': 'Salesforce',
    'https://go.vendor.example/r/123/1/456/open/1': 'Salesforce Pardot',
    'https://mkto.vendor.example/trk?t=1&mid=x': 'Marketo',
    'https://trk.klclick.com/o/abc': 'Klaviyo',
    'https://r20.rs6.net/on.jsp?ca=1': 'Constant Contact',
    'https://vendor.createsend1.com/t/y-o-abc-l/o.gif': 'Campaign Monitor',
    'https://r.mail.vendor.example/tr/op/AbCd': 'Brevo',
    'https://vendor.activehosted.com/lt.php?l=open&c=1': 'ActiveCampaign',
    'https://e.customeriomail.com/e/o/eyJlbWFpbF9pZCI6IjEifQ==': 'Customer.io',
    'https://ea.pstmrk.it/open?m=1': 'Postmark',
    'https://mailtrack.io/trace/mail/abc.png': 'Mailtrack',
    'https://www.cloudhq.net/mail_track/abc.gif': 'cloudHQ',
    'https://t.yesware.com/t/abc/def/ping.gif': 'Yesware',
    'https://mailfoogae.appspot.com/t?sid=1': 'Streak',
    'https://www.linkedin.com/emimp/ip_abc.gif': 'LinkedIn',
    'https://pixel.emltrk.com/abc': 'Litmus',
  };
  for (const [url, name] of Object.entries(known)) assert.equal(of(url), name, url);
  for (const plain of ['https://mcusercontent.com/abc/images/hero.png', 'https://acme.us3.list-manage.com/subscribe/logo.png', 'https://cdn.hubspot.com/hubfs/1/logo.png', 'https://static.klaviyo.com/img/a.png',
    'https://mkto.vendor.example/trk?mid=x', 'https://vendor.activehosted.com/lt.php?l=click', 'https://news.vendor.example/open.aspx/more', 'https://notlist-manage.com/track/open.php', 'https://www.linkedin.com/comm/logo.png',
    'https://news.vendor.example/img/wf/open.png']) assert.equal(of(plain), '', plain);
  assert.equal(T.trackerOf(null), ''); assert.equal(T.trackerOf(T.proxied('https://ci5.googleusercontent.com/proxy/x')), '', 'no address to go by');
  assert.ok(T.KNOWN > 50);
});

test('trackers: a picture the email sizes at nothing is stopped; a line, a logo and a spacer are told apart', () => {
  const T = loadTrackers();
  assert.deepEqual(['1', ' 1px ', '0', '2.5', '100%', 'auto', '', null, undefined, '1em', '-1'].map(T.px), [1, 1, 0, 2.5, null, null, null, null, null, null, null]);
  const tiny = [[1, 1], [0, 0], [0, 600], [600, 0], [3, 3], [1, null], [null, 1], [null, 0], [0, null]];
  const not = [[null, null], [600, 1], [1, 600], [4, 4], [3, 4], [2, null], [null, 2], [600, 80], [600, null]];
  for (const [w, h] of tiny) assert.equal(T.tiny(w, h), true, `${w}x${h}`);
  for (const [w, h] of not) assert.equal(T.tiny(w, h), false, `${w}x${h}`);
  const p = url => T.proxied(PROXY + url);
  // Shared by everyone who gets the email: says nothing about who opened it.
  for (const s of ['https://news.vendor.example/img/spacer.gif', 'https://news.vendor.example/images/blank.png', 'https://cdn.vendor.example/e/1x1.gif', 'https://cdn.vendor.example/s.gif', 'https://cdn.vendor.example/top_spacer.gif']) assert.equal(T.spacerLike(p(s)), true, s);
  // Its own for each reader (a "?" or a long code), or not named as one.
  for (const s of ['https://news.vendor.example/img/spacer.gif?u=4711', 'https://news.vendor.example/o/9f8e7d6c5b4a39281706f5e4d3c2b1a0/spacer.gif', 'https://news.vendor.example/img/open.gif', 'https://news.vendor.example/img/hero.png',
    'https://news.vendor.example/' + 'a/'.repeat(50) + 'spacer.gif']) assert.equal(T.spacerLike(p(s)), false, s);
  assert.equal(T.spacerLike(T.proxied('https://ci5.googleusercontent.com/proxy/x')), false);

  const hero = p('https://news.vendor.example/img/hero.png'), mc = p('https://acme.us3.list-manage.com/track/open.php?u=1'), px1 = p('https://t.vendor.example/o/4711.gif'), sp = p('https://news.vendor.example/img/spacer.gif');
  assert.deepEqual(T.judge(hero, { w: 600, h: 240 }), { block: false });
  assert.deepEqual(T.judge(hero), { block: false }, 'no size given: let through, and looked at once it has loaded');
  assert.deepEqual(T.judge(mc, { w: 600, h: 240 }), { block: true, kind: 'tracker', name: 'Mailchimp' }, 'a known tracker at any size');
  assert.deepEqual(T.judge(px1, { w: 1, h: 1 }), { block: true, kind: 'tiny', name: 't.vendor.example' });
  assert.deepEqual(T.judge(sp, { w: 1, h: 1 }), { block: true, kind: 'spacer' });
  assert.deepEqual(T.judge(sp, { w: 20, h: 1 }), { block: false }, 'a spacer that takes up room is drawn');
  assert.deepEqual(T.judge(hero, { w: 600, h: 240, unseen: true }), { block: true, kind: 'unseen', name: 'news.vendor.example' });
  assert.deepEqual(T.judge(T.proxied('https://ci5.googleusercontent.com/proxy/x'), { w: 1, h: 1 }), { block: true, kind: 'tiny', name: '' });
  assert.deepEqual(T.judge(null, { w: 1, h: 1 }), { block: false }, 'not one of an email\'s pictures: never stopped');
});

test('trackers: the addresses in a style and in a srcset, and what the note says', () => {
  const T = loadTrackers();
  assert.deepEqual(T.cssUrls('background:url("https://a.example/1.png") no-repeat, URL( \'https://a.example/2.png\' ); list-style: url(https://a.example/3.png); x: url("a\\)b.png"); y: url()'),
    ['https://a.example/1.png', 'https://a.example/2.png', 'https://a.example/3.png', 'a)b.png']);
  assert.deepEqual(T.cssUrls(''), []); assert.deepEqual(T.cssUrls(null), []);
  assert.equal(T.cssUrls('a{background:url(x.png)}'.repeat(500)).length, 200);
  assert.deepEqual(T.srcsetUrls('https://a.example/1.png 1x, https://a.example/2.png 2x'), ['https://a.example/1.png', 'https://a.example/2.png']);
  assert.deepEqual(T.srcsetUrls('https://a.example/1.png 480w,https://a.example/2.png 960w'), ['https://a.example/1.png', 'https://a.example/2.png']);
  assert.deepEqual(T.srcsetUrls(''), []);

  assert.deepEqual(T.wordsFor([{ kind: 'tracker', name: 'Mailchimp' }]), { count: 1, short: '1 tracker blocked', lines: ['Mailchimp open tracker'] });
  assert.deepEqual(T.wordsFor([{ kind: 'tiny', name: 't.vendor.example' }, { kind: 'tracker', name: 'SendGrid' }, { kind: 'tiny', name: 't.vendor.example' }, { kind: 'unseen', name: '' }]),
    { count: 4, short: '4 trackers blocked', lines: ['Hidden one-pixel picture from t.vendor.example (2)', 'Invisible picture from the sender', 'SendGrid open tracker'] });
  assert.deepEqual(T.wordsFor([]), { count: 0, short: '0 trackers blocked', lines: [] });
});

test('trackers: a tracking link is one through a known click tracker, or one with tracking tags; where it really leads is read from the link', () => {
  const T = loadTrackers();
  // Nothing to block: an ordinary link, and anything that is not a web link.
  for (const plain of ['https://shop.vendor.example/orders/48213', 'https://shop.vendor.example/search?q=cable&page=2', 'https://twitter.com/intent/tweet?url=https://vendor.example/post',
    'https://vendor.example/go?url=https://other.example/', 'https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fvendor.example%2F', 'https://www.google.com/url?q=https://vendor.example/&sa=D',
    'mailto:someone@vendor.example?utm_source=x', 'javascript:alert(1)', 'tel:+15550100', 'data:text/html,hi', 'not an address', '', null, undefined, 5]) assert.equal(T.linkOf(plain), null, String(plain));
  // Tracking tags: the same address without them, and the rest kept letter for letter.
  assert.deepEqual(T.linkOf('https://shop.vendor.example/track?order=48213&utm_source=news&utm_medium=email&mc_eid=9c1e77'),
    { href: 'https://shop.vendor.example/track?order=48213&utm_source=news&utm_medium=email&mc_eid=9c1e77', kind: 'tags', name: '', to: 'https://shop.vendor.example/track?order=48213' });
  assert.equal(T.linkOf('https://vendor.example/a?utm_campaign=dec').to, 'https://vendor.example/a', 'no "?" left behind');
  assert.equal(T.linkOf('https://vendor.example/a?UTM_Source=x&sig=a%2Bb%3D%3D&t=1+2&_hsenc=p2&mkt_tok=abc&fbclid=1&gclid=2#part').to, 'https://vendor.example/a?sig=a%2Bb%3D%3D&t=1+2#part', 'a signed value is not re-written');
  assert.equal(T.linkOf('https://vendor.example/a?utm=1&source=email&id=7&e=x'), null, 'only tags that are tracking and nothing else');
  // A known click tracker that hides where it leads.
  for (const [name, href] of [
    ['Mailchimp', 'https://vendor.us5.list-manage.com/track/click?u=4f1c9a&id=77b2e0&e=5d3310'],
    ['SendGrid', 'https://u2291.ct.sendgrid.net/ls/click?upn=u001.9c1e-2Fabc'], ['SendGrid', 'https://links.vendor.example/ls/click?upn=u001.x'],
    ['HubSpot', 'https://d2x.na1.hubspotlinks.com/Ctc/GE+113/d2x04/VW1'], ['HubSpot', 'https://t.vendor.example/e3t/Ctc/GE+113/d2x04'],
    ['Mailgun', 'https://email.mg.vendor.example/c/eJxUzDFuwyAQheHTQO9i5gGzZQ'],
    ['Salesforce', 'https://click.e.vendor.example/?qs=5a1d0c6f3b7e9a2d4c8b1f0e6a7d3c9b5e2f'],
    ['Klaviyo', 'https://ctrk.klclick.com/l/01HXYZ'], ['Constant Contact', 'https://r20.rs6.net/tn.jsp?f=001abc'],
    ['Substack', 'https://substack.com/redirect/2f7c1b9a?j=eyJ1Ijoi'], ['beehiiv', 'https://link.mail.beehiiv.com/ss/c/u001.abc'],
    ['Postmark', 'https://click.pstmrk.it/3s/vendor.example/abc'], ['Brevo', 'https://r.vendor.example/tr/cl/abcDEF'],
  ]) assert.deepEqual(T.linkOf(href), { href, kind: 'redirect', name, to: '' }, href);
  // One whose link shows where it leads: that address, and without its tags.
  const ses = 'https://x1.r.us-east-1.awstrack.me/L0/https:%2F%2Fshop.vendor.example%2Faccount%3Futm_campaign=dec%26id=7/1/0100/sig';
  assert.deepEqual(T.linkOf(ses), { href: ses, kind: 'redirect', name: 'Amazon SES', to: 'https://shop.vendor.example/account?id=7' });
  assert.equal(T.linkOf('https://mailtrack.io/trace/link/9c1e?url=https%3A%2F%2Fvendor.example%2Fquote.pdf&userId=1').to, 'https://vendor.example/quote.pdf');
  assert.equal(T.linkOf('https://links.vendor.example/CL0/https:%2F%2Fvendor.example%2Fa/1/0100/sig').name, 'Amazon SES');
  // A tracker inside a tracker that hides it: hidden. And what is inside must be a web address with a real host.
  assert.equal(T.linkOf('https://mailtrack.io/trace/link/9c1e?url=' + encodeURIComponent('https://vendor.us5.list-manage.com/track/click?u=1&id=2&e=3')).to, '');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://vendor.example/a', 'https://localhost/a', 'https://user:pw@vendor.example/', '//vendor.example/a', 'vendor.example'])
    assert.equal(T.linkOf('https://mailtrack.io/trace/link/9c1e?url=' + encodeURIComponent(bad)).to, '', bad);
  // Gmail's own wrapper around an email's link is undone first; Google's other redirects are not Gmail's.
  const wrapped = h => 'https://www.google.com/url?q=' + encodeURIComponent(h) + '&source=gmail&ust=1766000000000000&usg=AOvVaw0x';
  assert.deepEqual(T.linkOf(wrapped('https://vendor.us5.list-manage.com/track/click?u=1&id=2&e=3')), { href: 'https://vendor.us5.list-manage.com/track/click?u=1&id=2&e=3', kind: 'redirect', name: 'Mailchimp', to: '' });
  assert.equal(T.linkOf(wrapped('https://vendor.example/a?utm_source=x')).to, 'https://vendor.example/a');
  assert.equal(T.linkOf(wrapped('https://vendor.example/a')), null);
  assert.equal(T.linkOf(wrapped(wrapped(wrapped(wrapped('https://vendor.example/a?utm_source=x'))))), null, 'not without end');
  // What the note and its box say.
  assert.equal(T.noteWords(3, 0), '3 trackers blocked'); assert.equal(T.noteWords(1, 0), '1 tracker blocked');
  assert.equal(T.noteWords(0, 1), '1 tracking link blocked'); assert.equal(T.noteWords(0, 12), '12 tracking links blocked');
  assert.equal(T.noteWords(3, 12), '3 trackers, 12 links blocked'); assert.equal(T.noteWords(1, 1), '1 tracker, 1 link blocked');
  assert.deepEqual(T.linkWords([{ kind: 'redirect', name: 'Mailchimp' }, { kind: 'tags', name: '' }, { kind: 'redirect', name: 'Mailchimp' }, { kind: 'redirect', name: 'Amazon SES' }]),
    { count: 4, lines: ['Mailchimp click tracker (2)', 'Amazon SES click tracker', 'Link with tracking tags'] });
  assert.deepEqual(T.linkWords([]), { count: 0, lines: [] });
  assert.ok(T.CLICKS >= 35);
});

test('gmail 0.9.0: the stop rules name only Gmail tabs that asked; a let-through rule is one Google-hosted picture; the oldest go first', async () => {
  const { blockRules, allowRule, allowedUrl, cleanProxied, planAllow, cleanPause, BLOCK_FILES, BLOCK_PAUSES, ALLOW_BASE, ANYWAY_BASE, ALLOW_MAX, ALLOW_KEEP, ANYWAY_MAX, ANYWAY_KEEP, ALLOW_BATCH } = await import('../chrome-extension/lib/gmail.js');
  assert.deepEqual(BLOCK_FILES, ['gmail-trackers.js', 'gmail-block.js'], 'the list first: the script reads it');
  assert.deepEqual(blockRules([]), []); assert.deepEqual(blockRules(null), []); assert.deepEqual(blockRules(['7', 1.5, NaN]), [], 'no tab: no rule, never one for every tab');
  const rules = blockRules([5, 5, 7, 'x']);
  assert.deepEqual(rules.map(r => [r.id, r.priority, r.action.type, r.condition.tabIds, r.condition.initiatorDomains, r.condition.resourceTypes]),
    [[1, 1, 'block', [5, 7], ['mail.google.com'], ['image']], [2, 1, 'block', [5, 7], ['mail.google.com'], ['image']]]);
  for (const r of rules) assert.deepEqual(Object.keys(r.condition).sort(), ['initiatorDomains', 'isUrlFilterCaseSensitive', 'regexFilter', 'resourceTypes', 'tabIds']);

  const A = PROXY + 'https://news.vendor.example/a.png', B = PROXY + 'https://news.vendor.example/b.png';
  assert.deepEqual(allowRule(1000, A), { id: 1000, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|' + A + '|', isUrlFilterCaseSensitive: true, resourceTypes: ['image'] } });
  assert.equal(allowedUrl(allowRule(1000, A)), A); assert.equal(allowedUrl(rules[0]), ''); assert.equal(allowedUrl(null), '');
  // What Gmail's page may ask to let through: a whole https address on Google's picture hosts, in plain characters.
  assert.deepEqual(cleanProxied([A, A, B, 'https://evil.example/x.png', 'http://ci3.googleusercontent.com/meips/x', 'https://ci3.googleusercontent.com.evil.example/x', 'https://googleusercontent.com/x',
    'https://ci3.googleusercontent.com/meips/a b', 'https://ci3.googleusercontent.com/meips/\u00e9', 'https://ci3.googleusercontent.com/' + 'x'.repeat(6000), 'https://ci3.googleusercontent.com:8443/x', 5, null, [A]]), [A, B]);
  assert.deepEqual(cleanProxied(A), [A]); assert.deepEqual(cleanProxied(null), []);
  assert.equal(cleanProxied(Array.from({ length: 300 }, (_, i) => A + i)).length, ALLOW_BATCH);

  assert.deepEqual(planAllow([], [A, B, A]), { add: [allowRule(ALLOW_BASE, A), allowRule(ALLOW_BASE + 1, B)], remove: [] });
  assert.deepEqual(planAllow([...rules, allowRule(1000, A), allowRule(1007, B)], [A, B, A + '2']), { add: [allowRule(1008, A + '2')], remove: [] }, 'numbered after the newest; the stop rules are not counted');
  // Past the most kept, the oldest go, down to room for a while.
  const full = Array.from({ length: ALLOW_MAX }, (_, i) => allowRule(ALLOW_BASE + i, A + i));
  const plan = planAllow(full, [B]);
  assert.deepEqual(plan.add, [allowRule(ALLOW_BASE + ALLOW_MAX, B)]);
  assert.deepEqual(plan.remove, full.slice(0, ALLOW_MAX + 1 - ALLOW_KEEP).map(r => r.id));
  assert.ok(ALLOW_MAX + ANYWAY_MAX + 2 + ALLOW_BATCH <= 5000, 'never more than Chrome takes in a session');
  // Unblock this email: numbered apart, never mixed with the others, and capped lower.
  assert.deepEqual(planAllow([allowRule(1000, A)], [A, B], { anyway: true }), { add: [allowRule(ANYWAY_BASE, A), allowRule(ANYWAY_BASE + 1, B)], remove: [] });
  assert.deepEqual(planAllow([allowRule(1000, A), allowRule(ANYWAY_BASE + 4, B)], [B, A], { anyway: true }), { add: [allowRule(ANYWAY_BASE + 5, A)], remove: [] });
  assert.deepEqual(planAllow([allowRule(1000, A), allowRule(ANYWAY_BASE, B)], [B]), { add: [allowRule(1001, B)], remove: [] }, 'an ordinary rule is its own');
  const fullAnyway = Array.from({ length: ANYWAY_MAX }, (_, i) => allowRule(ANYWAY_BASE + i, A + i));
  assert.deepEqual(planAllow([...full, ...fullAnyway], [B], { anyway: true }).remove, fullAnyway.slice(0, ANYWAY_MAX + 1 - ANYWAY_KEEP).map(r => r.id));
  assert.ok(ANYWAY_BASE + ANYWAY_MAX < 2 ** 31, 'a rule\'s number fits what Chrome takes');

  assert.deepEqual(BLOCK_PAUSES, [0, 10, 60]);
  assert.deepEqual([0, 10, 60, 5, '10', null, undefined, -10, 1e9].map(cleanPause), [0, 10, 60, 0, 0, 0, 0, 0, 0]);
});

test('gmail 0.9.0: the blocker\'s script never changes an email or a link, and sends nothing anywhere', () => {
  const dir = path.resolve(import.meta.dirname, '../chrome-extension');
  const code = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const block = code('gmail-block.js'), list = code('gmail-trackers.js');
  // The list is plain reading: no page, no chrome, no network.
  assert.doesNotMatch(list, /\bdocument\b|\bwindow\b|chrome\.|fetch\(|XMLHttpRequest|localStorage|sendBeacon|WebSocket/);
  // The script asks nothing of any server: its only words go to the extension's own worker.
  assert.doesNotMatch(block, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|new Image|importScripts|\.open\(/);
  assert.deepEqual([...new Set([...block.matchAll(/type: '(gmailBlock\w+)'/g)].map(m => m[1]))].sort(), ['gmailBlockAllow', 'gmailBlockBye', 'gmailBlockHello', 'gmailBlockPause']);
  // Nothing of an email is rewritten or removed, and this page is never sent anywhere.
  assert.doesNotMatch(block, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\.textContent\s*=\s*['"]{2}|location\.(href|assign|replace)|window\.open/);
  // An email's link is read, never changed. The one address this script sets is on a link of its own, made for the
  // click and never put on the page: that is how a blocked link opens where it really leads.
  assert.equal(block.match(/\.href\s*=[^=]/g).length, 1);
  assert.match(block, /function go\(url\) \{\s+const a = document\.createElement\('a'\);\s+a\.href = url; a\.target = '_blank'; a\.rel = 'noopener noreferrer';\s+a\.click\(\);\s+\}/);
  assert.doesNotMatch(block, /setAttribute\('(href|target|rel|ping|data-saferedirecturl)'|removeAttribute\('(href|target|rel)'\)|\.ping\s*=/);
  assert.equal(block.match(/\.(target|rel)\s*=[^=]/g).length, 2, 'only on that link of its own');
  // A blocked click is stopped before Gmail or Chrome acts on it, and only while blocking is on.
  assert.match(block, /if \(!on \|\| paused\(\) \|\| \(ev\.type === 'auxclick' && ev\.button !== 1\)\) return;/);
  assert.match(block, /ev\.preventDefault\(\); ev\.stopImmediatePropagation\(\);\s+if \(l\.to\) \{ closeAsk\(\); go\(l\.to\); \} else openAsk\(a, l\);/);
  // An email's picture is only ever asked for again at the address it already had.
  for (const m of block.matchAll(/setAttribute\(([^)]*)\)/g)) assert.match(m[1], /^'(src|background|aria-[a-z]+|role|type|id|part|tabindex|title|viewBox|d|data-on)'/, m[0]);
  // Those two are put back as they were read.
  assert.match(block, /const v = el\.getAttribute\('src'\);\s+if \(v !== null\) el\.setAttribute\('src', v\);/);
  assert.match(block, /const b = el\.getAttribute\('background'\);\s+if \(b !== null\) el\.setAttribute\('background', b\);/);
  assert.equal(block.match(/setAttribute\('(src|background)'/g).length, 2);
  assert.doesNotMatch(block, /removeAttribute\('(src|srcset|background|style)'\)|\.src\s*=|\.srcset\s*=/);
  // No storage of its own, and nothing kept between pages.
  assert.doesNotMatch(block, /chrome\.storage|localStorage|sessionStorage|indexedDB|document\.cookie/);
});
