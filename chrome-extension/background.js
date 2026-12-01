// The service worker: the toolbar badge, the status refresh, and "Send to Pocket" on the right-click menu.
// Chrome stops this worker when it is idle, so nothing here lives in memory between events: the pairing is in
// chrome.storage.local, the last status and a send's flash in chrome.storage.session, and the refresh is an alarm.
import { KEY, CACHE_KEY, getPocket, getInclude, fetchStatus, peekStatus, sendToPocket, openInPocket } from './lib/pocket.js';
import { capturePage, missedAfter } from './lib/capture.js';
import { badgeFor, sendFlash, paintBadge, FLASH_KEY } from './lib/badge.js';

const REFRESH = 'pocket-status';   // about once a minute while paired; no alarm while not paired
const FLASH_END = 'pocket-flash-end';

// ---- the badge ----

async function paint() {
  const pocket = await getPocket();
  const result = pocket ? (await peekStatus())?.result : null;
  const flash = (await chrome.storage.session.get(FLASH_KEY).catch(() => ({})))[FLASH_KEY] || null;
  await paintBadge(badgeFor(result, { flash }));
}

async function refresh() {
  await fetchStatus({ force: true }); // writes the session copy; paint() reads it
  await paint();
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

// ---- messages from the extension's own pages ----
// One table, so a later feature (attaching a tab, a timed session) adds its handlers here.
const handlers = {
  refresh: () => refresh(),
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
chrome.runtime.onStartup.addListener(() => setup());
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === REFRESH) await refresh();
  if (alarm.name === FLASH_END) { await chrome.storage.session.remove(FLASH_KEY).catch(() => {}); await paint(); }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && KEY in changes) return void setup();
  if (area !== 'session' || !(CACHE_KEY in changes)) return;
  // A page read the status (the popup, Options): draw it. Dropped (a send, a new pairing): read it again.
  if (changes[CACHE_KEY].newValue) paint(); else refresh();
});
