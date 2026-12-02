// The service worker: the toolbar badge, the status refresh, "Send to Pocket" on the right-click menu, and (0.3.0)
// a tab lent to a conversation in Pocket: the long poll, Pocket's asks, and the commands pocket-chrome sends.
// Chrome stops this worker when it is idle, so nothing here lives in memory between events: the pairing is in
// chrome.storage.local, the last status and a send's flash in chrome.storage.session, and the refresh is an alarm.
import { KEY, CACHE_KEY, getPocket, getInclude, fetchStatus, peekStatus, sendToPocket, openInPocket, call, hasAccess, cleanBase, attachToConversation } from './lib/pocket.js';
import { capturePage, missedAfter, shootTab } from './lib/capture.js';
import { badgeFor, sendFlash, paintBadge, FLASH_KEY, COLORS } from './lib/badge.js';
import { ASKS_KEY, MOVED_KEY, ALLOWING_KEY, TAB_NOTE_KEY, READ_MAX, CONTROLS_MAX, BLOCK_WORDS, hostOf, blockedFor, tabRows, patternInUse, getAttaches, setAttaches, attachOfTab, getNever, sessionGet, sessionSet, pageRead, pageClick, pageType } from './lib/tabs.js';

const REFRESH = 'pocket-status';   // about once a minute while paired; no alarm while not paired
const FLASH_END = 'pocket-flash-end';

// ---- the badge ----

async function globalBadge() {
  const pocket = await getPocket();
  const result = pocket ? (await peekStatus())?.result : null;
  const flash = (await chrome.storage.session.get(FLASH_KEY).catch(() => ({})))[FLASH_KEY] || null;
  return badgeFor(result, { flash });
}
async function paint() {
  const b = await globalBadge();
  await paintBadge(b);
  await paintMarked(b); // tabs with their own badge (lent, or asked for) keep it; the rest follow the status
}

async function refresh() {
  await fetchStatus({ force: true }); // writes the session copy; paint() reads it
  await paint();
  pollLoop(); // 0.3.0: started again after Chrome stopped the worker
}

// ---- pairing changes: the menu and the alarm follow it ----

// One at a time: install and a pairing change can arrive together, and two runs would create the menu twice.
let queue = Promise.resolve();
const setup = () => (queue = queue.then(doSetup, doSetup));

async function doSetup() {
  const paired = Boolean(await getPocket());
  await chrome.contextMenus.removeAll();
  if (paired) {
    const contexts = ['page', 'selection', 'link'];
    chrome.contextMenus.create({ id: 'pocket', title: 'Send to Pocket', contexts });
    chrome.contextMenus.create({ id: 'pocket-start', parentId: 'pocket', title: 'Start a conversation about it', contexts });
    chrome.contextMenus.create({ id: 'pocket-task', parentId: 'pocket', title: 'Add as a task', contexts });
    if (!(await chrome.alarms.get(REFRESH))) await chrome.alarms.create(REFRESH, { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear(REFRESH);
    await chrome.alarms.clear(FLASH_END);
    await chrome.storage.session.remove(FLASH_KEY).catch(() => {});
  }
  await refresh();
}

// ---- "Send to Pocket" on the right-click menu ----
// A click sends the page (and the text you selected, or the link you clicked) straight to your Pocket: as a start
// card, which opens in the Pocket window you have open (or beside the page) for you to tap Start, or as a task.
// Selected text comes from Chrome's menu event. With "Include what's on the page" on (the popup's checkbox), the
// page's text and a screenshot go too: the menu click gives this tab to the extension (activeTab) to read them.

async function flash(value) {
  await chrome.storage.session.set({ [FLASH_KEY]: value });
  await chrome.alarms.create(FLASH_END, { when: Date.now() + 30_000 });
  await paint();
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'pocket-start' && info.menuItemId !== 'pocket-task') return;
  const kind = info.menuItemId === 'pocket-task' ? 'task' : 'start';
  // A link you right-clicked is the page to send, by its address only: the page behind it is not the one you are on.
  const captured = info.linkUrl
    ? { page: { title: (info.selectionText || info.linkUrl).slice(0, 300), url: info.linkUrl }, missed: [] }
    : await capturePage(tab, { include: await getInclude(), page: { title: tab?.title || '', url: info.pageUrl || tab?.url || '', selection: info.selectionText || '' } });
  const res = await sendToPocket({ kind, page: captured.page });
  if (res.ok) {
    res.missed = missedAfter(captured.missed, captured.page, res);
    const pocket = await getPocket();
    if (kind === 'start' && pocket) await openInPocket(pocket.base, res.url, { beside: tab });
  }
  await flash(sendFlash(res, kind));
});


// ---- per-tab attach (0.3.0): the long poll, asks, attaches, commands ----
// While paired, the worker keeps one call open to Pocket (GET /api/bridge/poll, held up to 20 s) and handles what comes
// back: the tab list for Pocket's picker, an ask (bring the tab forward and open this popup on it, or mark the toolbar
// button when Chrome can't come forward), a command for a lent tab, the end of an attach. Each answer also lists the
// attaches Pocket still keeps (`live`): any other is dropped here with its site permission, which is how a Pocket
// restart ends them. Chrome stops an idle worker; the one-minute alarm starts the loop again.

let polling = false;
const POLL_WAIT_S = 20;
const POLL_TIMEOUT = (POLL_WAIT_S + 15) * 1000;
const RETRY_MS = 5000;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function pollLoop() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const pocket = await getPocket();
      if (!pocket || !(await hasAccess(pocket))) { await dropAll('unpaired'); return; }
      const res = await call(pocket, `/api/bridge/poll?wait=${POLL_WAIT_S}`, { timeout: POLL_TIMEOUT });
      if ((await getPocket())?.base !== pocket.base) continue; // re-paired meanwhile
      if (!res.ok) {
        // No longer paired, the bridge off, signed out: nothing may stay lent. Not answering: try again shortly.
        if (['unpaired', 'off', 'signin', 'access'].includes(res.reason)) { await dropAll(res.reason); return; }
        await wait(RETRY_MS);
        continue;
      }
      await syncLive(res.data.live || []);
      for (const msg of res.data.msgs || []) handleMsg(pocket, msg).catch(() => {});
    }
  } finally {
    polling = false;
  }
}

async function answer(pocket, id, result) {
  if (!id) return;
  await call(pocket, '/api/bridge/reply', { method: 'POST', body: { id, ...result } });
}

async function handleMsg(pocket, msg) {
  if (msg?.type === 'tabs') return answer(pocket, msg.id, await listTabs(pocket));
  if (msg?.type === 'ask') return onAsk(pocket, msg.request);
  if (msg?.type === 'cancel') return dropAsk(msg.requestId);
  if (msg?.type === 'release') return dropAttach(msg.attachId, { tell: false });
  if (msg?.type === 'do') return answer(pocket, msg.id, await runCommand(msg));
}

// ---- the tab list (Pocket's picker) ----

async function listTabs(pocket) {
  if (!(await chrome.permissions.contains({ permissions: ['tabs'] }).catch(() => false)))
    return { ok: false, code: 'need_tabs_permission', error: 'Pocket for Chrome is not allowed to list your tabs on this computer yet.' };
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  return { ok: true, data: { tabs: tabRows(tabs, { pocketBase: pocket.base, never: await getNever() }) } };
}

// ---- asks: Pocket asked for a tab, a copy, or the tab list; the popup's click answers ----

const popupSeen = new Map(); // request id -> resolve, while the worker waits to hear the popup opened

async function onAsk(pocket, r) {
  if (!r?.id) return;
  const asks = await sessionGet(ASKS_KEY);
  let tab = null;
  if (Number.isInteger(r.tabId)) tab = await chrome.tabs.get(r.tabId).catch(() => null);
  else [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal' }).catch(() => []);
  if (!tab) return reportAsk(pocket, r.id, 'declined');
  asks[r.id] = { ...r, markTab: tab.id, at: Date.now() };
  await sessionSet(ASKS_KEY, asks);
  await markTab(tab.id);
  const shown = await bringForward(tab, r.id);
  await reportAsk(pocket, r.id, shown ? 'shown' : 'fallback');
}

// Bring the tab's window forward, show the tab, and open this popup on it. Chrome refuses a popup on a window that is
// not focused, and Windows can keep another program in front (tested 2026-12-01): then the toolbar mark is the way in.
// Answers whether the popup reported itself open within 2 seconds.
async function bringForward(tab, requestId) {
  try {
    const win = await chrome.windows.get(tab.windowId);
    await chrome.windows.update(tab.windowId, { focused: true, ...(win.state === 'minimized' ? { state: 'normal' } : {}) });
    if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
    const seen = new Promise(resolve => { popupSeen.set(requestId, resolve); setTimeout(() => resolve(false), 2000); });
    await chrome.action.openPopup({ windowId: tab.windowId });
    const ok = await seen;
    popupSeen.delete(requestId);
    return ok;
  } catch {
    popupSeen.delete(requestId);
    return false;
  }
}

const reportAsk = (pocket, id, state) => call(pocket, `/api/bridge/request/${encodeURIComponent(id)}`, { method: 'POST', body: { state } });

async function dropAsk(requestId) {
  const asks = await sessionGet(ASKS_KEY);
  const r = asks[requestId];
  if (!r) return;
  delete asks[requestId];
  await sessionSet(ASKS_KEY, asks);
  await markTab(Number.isInteger(r.tabId) ? r.tabId : r.markTab);
}

// ---- allowing: the popup's click, then Chrome's prompt ----
// The popup asks Chrome for the site (or for `tabs`) as the first thing its click does, and tells this worker first,
// because Chrome may close the popup while its prompt shows. Whichever arrives first finishes it: the popup's own
// "allowed", or Chrome's permissions.onAdded for that origin. A second arrival finds nothing left to do.

async function noteAllowing(msg) {
  await sessionSet(ALLOWING_KEY, { ...msg.allowing, at: Date.now() });
}

async function finishAllowing(matches) {
  const pending = await sessionGet(ALLOWING_KEY);
  if (!pending?.at || Date.now() - pending.at > 3 * 60_000 || !matches(pending)) return null;
  await chrome.storage.session.remove(ALLOWING_KEY).catch(() => {});
  const pocket = await getPocket();
  if (!pocket) return null;
  const note = (text, tone = 'err') => sessionSet(TAB_NOTE_KEY, { tabId: pending.tabId ?? null, text, tone, at: Date.now() });
  if (pending.kind === 'list') {
    const res = await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body: {} });
    await dropAsk(pending.requestId);
    await note(res.ok ? 'Pocket can list your tabs now.' : res.message, res.ok ? 'ok' : 'err');
    return res;
  }
  const tab = await chrome.tabs.get(pending.tabId).catch(() => null);
  const blocked = tab ? blockedFor(tab.url, { pocketBase: pocket.base, never: await getNever() }) : 'page';
  if (!tab || blocked || hostOf(tab.url) !== pending.site) {
    await giveBack(pending.pattern);
    if (pending.requestId) { await reportAsk(pocket, pending.requestId, 'declined'); await dropAsk(pending.requestId); }
    await note(!tab ? 'The tab was closed.' : blocked ? BLOCK_WORDS[blocked] : 'The tab went to another site, so nothing was lent.');
    return null;
  }
  if (pending.kind === 'copy') {
    const res = await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body: { tabId: tab.id, site: pending.site, title: tab.title || '' } });
    let sent = res;
    if (res.ok) {
      const captured = await capturePage(tab, { include: true });
      sent = await attachToConversation(pending.session, captured.page);
      if (sent.ok) sent.missed = missedAfter(captured.missed, captured.page, sent);
    }
    await giveBack(pending.pattern); // a copy needs the site only for the moment of reading it
    await dropAsk(pending.requestId);
    await note(sent.ok ? `A copy of the page went to ${pending.conversation || 'the conversation'} in Pocket.` : sent.message, sent.ok ? 'ok' : 'err');
    return sent;
  }
  // use: the ask's own route, or (no ask) the popup's offer for the conversation open in Pocket
  const res = pending.requestId
    ? await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body: { tabId: tab.id, site: pending.site, title: tab.title || '' } })
    : await call(pocket, '/api/bridge/tab/attach', { method: 'POST', body: { session: pending.session, tabId: tab.id, site: pending.site, title: tab.title || '' } });
  if (pending.requestId) await dropAsk(pending.requestId);
  if (!res.ok || !res.data.attach?.id) {
    await giveBack(pending.pattern);
    await note(res.message || 'Pocket did not lend the tab.');
    return res;
  }
  const a = res.data.attach;
  const all = await getAttaches();
  for (const [id, old] of Object.entries(all)) if (old.tabId === tab.id || old.session === pending.session) delete all[id]; // Pocket ended those (replaced)
  all[a.id] = { id: a.id, tabId: tab.id, windowId: tab.windowId, site: pending.site, pattern: pending.pattern, session: pending.session, conversation: pending.conversation || res.data.conversation?.title || '', since: Date.now() };
  await setAttaches(all);
  const moved = await sessionGet(MOVED_KEY); delete moved[tab.id]; await sessionSet(MOVED_KEY, moved);
  await markTab(tab.id);
  await note(`${all[a.id].conversation || 'The conversation'} can use this tab now.`, 'ok');
  return res;
}

// Give a site's permission back unless another lent tab still uses it. Pocket's own site is never given back here.
async function giveBack(pattern) {
  if (!pattern) return;
  const pocket = await getPocket();
  if (pocket && pattern === cleanBase(pocket.base).pattern) return;
  if (patternInUse(await getAttaches(), pattern)) return;
  await chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
}

// ---- attaches ----

async function dropAttach(attachId, { tell = true, reason = 'owner', moved = null } = {}) {
  const all = await getAttaches();
  const a = all[attachId];
  if (!a) return;
  delete all[attachId];
  await setAttaches(all);
  await giveBack(a.pattern);
  if (moved) { const m = await sessionGet(MOVED_KEY); m[a.tabId] = { site: a.site, session: a.session, conversation: a.conversation, to: moved, at: Date.now() }; await sessionSet(MOVED_KEY, m); }
  await markTab(a.tabId);
  if (tell) { const pocket = await getPocket(); if (pocket) await call(pocket, '/api/bridge/tab/release', { method: 'POST', body: { attachId, reason } }); }
}

async function syncLive(live) {
  const keep = new Set(live);
  for (const id of Object.keys(await getAttaches())) if (!keep.has(id)) await dropAttach(id, { tell: false });
}

// Everything lent ends: not paired any more, the bridge off, the browser just started (tab ids don't survive it).
async function dropAll(reason) {
  for (const id of Object.keys(await getAttaches())) await dropAttach(id, { tell: reason === 'restart', reason });
  await chrome.storage.session.remove([ASKS_KEY, ALLOWING_KEY]).catch(() => {});
}

// The tab went somewhere else. Chrome hides the address of a page on a site this extension has no permission for, so an
// address it won't tell is another site too.
async function checkTab(tabId) {
  const a = await attachOfTab(tabId);
  if (!a) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return dropAttach(a.id, { reason: 'closed' });
  const host = hostOf(tab.url || '');
  if (tab.url && host === a.site) return;
  await dropAttach(a.id, { reason: 'moved', moved: host || 'another site' });
}

// ---- commands from pocket-chrome ----

async function runCommand(msg) {
  const no = (error, code) => ({ ok: false, error, code });
  const all = await getAttaches();
  const a = all[msg.attach?.id];
  if (!a || a.tabId !== msg.attach.tabId) return no('This browser has no such lent tab.', 'not_attached');
  const tab = await chrome.tabs.get(a.tabId).catch(() => null);
  if (!tab) { await dropAttach(a.id, { reason: 'closed' }); return no('The tab was closed.', 'closed'); }
  if (hostOf(tab.url || '') !== a.site) { await dropAttach(a.id, { reason: 'moved', moved: hostOf(tab.url || '') || 'another site' }); return no(`The tab left ${a.site}, so Pocket stopped using it.`, 'moved'); }
  const pocket = await getPocket();
  const blocked = blockedFor(tab.url, { pocketBase: pocket?.base || '', never: await getNever() });
  if (blocked) { await dropAttach(a.id, { reason: 'blocked' }); return no(BLOCK_WORDS[blocked], 'blocked'); }
  if (!(await chrome.permissions.contains({ origins: [a.pattern] }).catch(() => false))) { await dropAttach(a.id, { reason: 'blocked' }); return no('Chrome no longer lets Pocket use this site.', 'no_permission'); }
  const run = async (func, args) => {
    const [first] = await chrome.scripting.executeScript({ target: { tabId: a.tabId }, func, args });
    return first?.result;
  };
  try {
    let out;
    if (msg.action === 'read') {
      const r = await run(pageRead, [READ_MAX, CONTROLS_MAX]);
      if (!r) return no('The page could not be read.', 'unreadable');
      out = { ok: true, data: { title: tab.title || r.title || '', url: tab.url, text: r.text, cut: r.cut, controls: r.controls } };
    } else if (msg.action === 'click' || msg.action === 'type') {
      const r = msg.action === 'click' ? await run(pageClick, [msg.args]) : await run(pageType, [msg.args, msg.args.value, Boolean(msg.args.enter)]);
      if (!r?.ok) return no(r?.error || 'That did not work on this page.', r?.code || 'failed');
      out = { ok: true, data: { title: tab.title || '' } };
    } else if (msg.action === 'screenshot') {
      const now = await chrome.tabs.get(a.tabId).catch(() => null);
      if (!now?.active) return no('The tab is not the one showing in its window, so Chrome can’t take a picture of it. Ask the user to switch to it.', 'not_showing');
      const shot = await shootTab(now.windowId);
      // Chrome takes a picture only of a tab given by a click on the toolbar button (activeTab), and forgets that when the
      // tab goes to another page; the site permission alone is not enough.
      if (!shot) return no('Chrome takes a screenshot only after the user clicks the Pocket button in Chrome on this tab (it forgets that when the page changes). Ask them to click it, then try again. Reading the page works without it.', 'needs_click');
      out = { ok: true, data: { title: now.title || '', shot } };
    } else return no('Unknown command.', 'bad_action');
    await bumpTab(a);
    return out;
  } catch (e) {
    return no(String(e?.message || e).slice(0, 200) || 'The page refused.', 'failed');
  }
}

// ---- the toolbar button, per tab ----
// A lent tab reads ON in clay; a tab Pocket is asking for carries an amber ASK ("Click the Pocket button"). Every tab
// given its own badge stays on a list (session storage) and is repainted with the status badge, so it follows the status
// once it is neither.

const CLAY = '#D97757';
const MARKED_KEY = 'pocketMarked';
async function paintTab(tabId, global) {
  const a = await attachOfTab(tabId);
  const ask = Object.values(await sessionGet(ASKS_KEY)).find(r => (Number.isInteger(r.tabId) ? r.tabId : r.markTab) === tabId);
  const b = ask ? { text: 'ASK', color: COLORS.attention, title: `Pocket: ${ask.conversation || 'a conversation'} asks for ${ask.kind === 'list' ? 'your tab list' : 'this tab'}. Click to answer.` }
    : a ? { text: 'ON', color: CLAY, title: `Pocket: ${a.conversation || 'a conversation'} is using this tab` }
    : global;
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: b.color });
    await chrome.action.setBadgeText({ tabId, text: b.text });
    await chrome.action.setTitle({ tabId, title: String(b.title).slice(0, 300) });
    await chrome.action.setBadgeTextColor?.({ tabId, color: COLORS.ink });
  } catch {}
}
async function markTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  const marked = new Set((await sessionGet(MARKED_KEY)).ids || []);
  if (!marked.has(tabId)) { marked.add(tabId); await sessionSet(MARKED_KEY, { ids: [...marked] }); }
  await paintTab(tabId, await globalBadge());
}
async function paintMarked(global) {
  for (const id of (await sessionGet(MARKED_KEY)).ids || []) await paintTab(id, global);
}
async function unmarkTab(tabId) {
  const ids = ((await sessionGet(MARKED_KEY)).ids || []).filter(id => id !== tabId);
  await sessionSet(MARKED_KEY, { ids });
}
const bumpTab = a => markTab(a.tabId);

// ---- messages from the extension's own pages ----
const handlers = {
  refresh: () => refresh(),
  // 0.3.0, the popup's "this tab" block. allowing: sent before the popup asks Chrome (the popup may close under the prompt).
  allowing: msg => noteAllowing(msg),
  allowed: msg => finishAllowing(p => p.token === msg.token),
  declined: async msg => {
    const pocket = await getPocket();
    await chrome.storage.session.remove(ALLOWING_KEY).catch(() => {});
    if (pocket && msg.requestId) await reportAsk(pocket, msg.requestId, 'declined');
    if (msg.requestId) await dropAsk(msg.requestId);
  },
  popupOpened: async msg => { for (const id of [].concat(msg.requestIds || [])) popupSeen.get(id)?.(true); },
  takeBack: msg => dropAttach(msg.attachId, { reason: 'owner' }),
  clearMoved: async msg => { const m = await sessionGet(MOVED_KEY); delete m[msg.tabId]; await sessionSet(MOVED_KEY, m); },
  // A popup send whose page did not all go says so on the badge: the popup closes as Pocket comes forward.
  flash: msg => flash(sendFlash({ ok: true, missed: [].concat(msg.missed || []).filter(k => k === 'text' || k === 'shot') }, msg.kind)),
};
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !handlers[msg?.type]) return false;
  handlers[msg.type](msg).then(v => sendResponse({ ok: true, value: v ?? null }), e => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});

// ---- events ----

chrome.runtime.onInstalled.addListener(() => setup());
// Tab ids don't survive a browser restart: everything lent before it ends, with its permission.
chrome.runtime.onStartup.addListener(async () => { await dropAll('restart'); await chrome.storage.session.remove(MARKED_KEY).catch(() => {}); setup(); });
// Chrome's prompt was allowed: the popup that asked may have closed under it, so the worker finishes the allow.
chrome.permissions.onAdded.addListener(perms => finishAllowing(p => (p.pattern && (perms.origins || []).includes(p.pattern)) || (p.kind === 'list' && (perms.permissions || []).includes('tabs'))));
// The owner took a site's access back in chrome://extensions: whatever used it ends.
chrome.permissions.onRemoved.addListener(async perms => {
  for (const a of Object.values(await getAttaches())) if ((perms.origins || []).includes(a.pattern)) await dropAttach(a.id, { reason: 'blocked' });
});
chrome.tabs.onRemoved.addListener(async tabId => {
  const a = await attachOfTab(tabId);
  if (a) await dropAttach(a.id, { reason: 'closed' });
  const pocket = await getPocket();
  for (const r of Object.values(await sessionGet(ASKS_KEY))) if (r.tabId === tabId) { if (pocket) await reportAsk(pocket, r.id, 'declined'); await dropAsk(r.id); }
  const m = await sessionGet(MOVED_KEY); if (m[tabId]) { delete m[tabId]; await sessionSet(MOVED_KEY, m); }
  await unmarkTab(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url || info.status === 'loading') checkTab(tabId); });
chrome.alarms.onAlarm.addListener(async alarm => {
  pollLoop();
  if (alarm.name === REFRESH) await refresh();
  if (alarm.name === FLASH_END) { await chrome.storage.session.remove(FLASH_KEY).catch(() => {}); await paint(); }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && KEY in changes) return void setup();
  if (area !== 'session' || !(CACHE_KEY in changes)) return;
  // A page read the status (the popup, Options): draw it. Dropped (a send, a new pairing): read it again.
  if (changes[CACHE_KEY].newValue) paint(); else refresh();
});

// Every time Chrome starts this worker: back on the long poll while paired.
pollLoop();
