// The service worker: the toolbar badge, the status refresh, "Pocket" on the right-click menu and the screenshot
// shortcut (0.5.0), and (0.3.0) a tab under a conversation's control: the long poll, Pocket's asks, and the commands
// pocket-chrome sends. 0.4.0: all of Chrome under a conversation's control, and the agent browser (a private window
// opened for it).
// Chrome stops this worker when it is idle, so nothing here lives in memory between events: the pairing is in
// chrome.storage.local, the last status and a send's flash in chrome.storage.session, and the refresh is an alarm.
import { KEY, CACHE_KEY, TARGET_KEY, SESSION_RE, getPocket, getInclude, fetchStatus, peekStatus, sendToPocket, openInPocket, call, hasAccess, cleanBase, attachToConversation, findTarget, getTarget, setTarget, chatIdOf, pageOf } from './lib/pocket.js';
import { capturePage, missedAfter, shootTab } from './lib/capture.js';
import { badgeFor, sendFlash, paintBadge, FLASH_KEY, COLORS } from './lib/badge.js';
import { GMAIL_KEY, GMAIL_PATTERN, GMAIL_SCRIPT, GMAIL_MAX, THREAD_RE, cleanThreads, cleanAccount, cleanSender, cleanStatus, muteSummary, fromGmail, gmailSummary,
  BLOCK_KEY, BLOCK_SCRIPT, BLOCK_FILES, BLOCK_STATE, BLOCK_RESUME, ALLOW_BASE, ANYWAY_BASE, blockRules, cleanProxied, planAllow, cleanPause } from './lib/gmail.js';
import { TRACK_KEY, TRACK_SCRIPT, TRACK_FILES, TRACK_QUEUE, TRACK_SEQ, TRACK_RULE, TRACK_QUEUE_MAX, TRACK_QUEUE_AGE, TRACK_NOTE_GAP, cleanToken, cleanTokens, cleanSubject, cleanRecipients, cleanTrackBase, cleanTrackStatus, trackRule, openWords, openTarget } from './lib/gmail.js';
import { NEVER_KEY, HELD_NOTE, ASKS_KEY, MOVED_KEY, ALLOWING_KEY, TAB_NOTE_KEY, GRANTS_KEY, BOOT_KEY, READ_MAX, CONTROLS_MAX, BLOCK_WORDS, EVERY_SITE, LOOK_WORDS, INCOGNITO_WORDS, PRIVATE_OPEN_WORDS, ALL, hostOf, blockedFor, onSiteList, isWide, tabRows, patternInUse, getAttaches, setAttaches, attachOfTab, wideAttaches, getNever, getLook, carryLists, sessionGet, sessionSet, pageRead, pageClick, pageType } from './lib/tabs.js';

const REFRESH = 'pocket-status';   // about once a minute while paired; no alarm while not paired
const FLASH_END = 'pocket-flash-end';

// ---- the badge ----

async function globalBadge() {
  const pocket = await getPocket();
  // All of Chrome is lent: every tab says so, whatever else is waiting.
  const whole = pocket ? (await wideAttaches().catch(() => [])).find(a => a.mode === 'chrome') : null;
  if (whole) return { text: 'ON', color: CLAY, textColor: COLORS.ink, title: whole.held ? `Pocket: all of Chrome is waiting for a new conversation. ${HELD_NOTE} Click to take back control.` : `Pocket: ${whole.conversation || 'a conversation'} is controlling Chrome. Click to take back control.` };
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
  const connected = Boolean(await getPocket());
  await chrome.contextMenus.removeAll();
  if (connected) {
    const contexts = ['page', 'selection', 'link'];
    chrome.contextMenus.create({ id: 'pocket', title: 'Pocket', contexts });
    chrome.contextMenus.create({ id: 'pocket-shot', parentId: 'pocket', title: 'Attach screenshot', contexts });
    chrome.contextMenus.create({ id: 'pocket-start', parentId: 'pocket', title: 'New conversation with this', contexts });
    chrome.contextMenus.create({ id: 'pocket-task', parentId: 'pocket', title: 'Add as a task', contexts });
    if (!(await chrome.alarms.get(REFRESH))) await chrome.alarms.create(REFRESH, { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear(REFRESH);
    await chrome.alarms.clear(FLASH_END);
    await chrome.storage.session.remove(FLASH_KEY).catch(() => {});
  }
  await refresh();
}

// ---- "Pocket" on the right-click menu, and the screenshot shortcut ----
// New conversation with this, Add as a task: the page (and the text you selected, or the link you clicked) goes straight
// to your Pocket, as a start card, which opens in the Pocket window you have open (or beside the page) for you to tap
// Start, or as a task. Selected text comes from Chrome's menu event. With "Include what's on the page" on (the popup's
// checkbox), the page's text and a screenshot go too: the menu click gives this tab to the extension (activeTab) to read
// them.
// Attach screenshot (and its shortcut, 0.5.0): a picture of what you can see of the tab goes into the message box of the
// conversation you used last, unsent, and Chrome stays where it is; the badge says where it went. With no conversation
// to attach to, it opens as a start card instead.
// 0.5.0: a page on your blocked sites, and Pocket's own site, is never read or pictured this way either.

async function flash(value) {
  await chrome.storage.session.set({ [FLASH_KEY]: value });
  await chrome.alarms.create(FLASH_END, { when: Date.now() + 30_000 });
  await paint();
}

// Why this tab's page may not be attached, or '' when it may. Only web pages; never the blocked sites or Pocket's own.
const NO_ATTACH = { page: 'Only web pages can be attached.', own: 'This is Pocket’s own site, which is never read from Chrome.', never: BLOCK_WORDS.never };
const NO_LIST = 'Pocket for Chrome could not read your blocked sites, so nothing was sent. Try again.';
async function noAttach(pocket, url) {
  const never = await getNever(), why = blockedFor(url, { pocketBase: pocket.base, never });
  return why === 'never' && never.includes(EVERY_SITE) ? NO_LIST : NO_ATTACH[why] || '';
}

async function attachShot(tab) {
  const pocket = await getPocket();
  if (!pocket || !tab) return;
  const refuse = message => flash(sendFlash({ ok: false, message }, 'attach'));
  const page = pageOf(tab);
  const no = await noAttach(pocket, tab.url || '');
  if (no || !page) return refuse(no || NO_ATTACH.page);
  // Chrome takes a picture of whichever tab is showing in the window, so this tab has to be the one showing before and
  // after, on the same page, and never switched away from in between (lastAccessed moves each time a tab is shown
  // again): a picture of another page is never attached under this one's name.
  const NO_SHOT = 'Chrome could not take a screenshot of this page.';
  const before = await chrome.tabs.get(tab.id).catch(() => null);
  if (!before?.active || before.url !== tab.url) return refuse(NO_SHOT);
  const shot = await shootTab(tab.windowId);
  const after = await chrome.tabs.get(tab.id).catch(() => null);
  if (!shot || !after?.active || after.url !== tab.url || after.lastAccessed !== before.lastAccessed) return refuse(NO_SHOT);
  const found = await findTarget(pocket.base);
  // Pocket could not say which conversation: its words, and never a start card in that conversation's place.
  if (found.problem) return refuse(found.problem.message);
  const target = found.target;
  if (!target) {
    // No conversation to attach to: a start card.
    const res = await sendToPocket({ kind: 'start', page: { ...page, shot } });
    if (res.ok) await openInPocket(pocket.base, res.url, { beside: tab });
    return flash(sendFlash(res, 'start'));
  }
  const res = await attachToConversation(target.session, { ...page, shot });
  if (res.ok) await setTarget(target);
  await flash(sendFlash(res.ok ? { ...res, missed: missedAfter([], { shot }, res), data: { ...res.data, title: target.title } } : res, 'attach'));
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'pocket-shot') return attachShot(tab);
  if (info.menuItemId !== 'pocket-start' && info.menuItemId !== 'pocket-task') return;
  const kind = info.menuItemId === 'pocket-task' ? 'task' : 'start';
  // The page you are on is read only when it may be: a link goes by its address alone, whatever page it is on.
  const pocket = await getPocket();
  const here = pocket ? await noAttach(pocket, info.pageUrl || tab?.url || '') : '';
  const no = info.linkUrl ? '' : here;
  if (no && no !== NO_ATTACH.page) return flash(sendFlash({ ok: false, message: no }, kind)); // what is not a web page is Pocket's to refuse, as before
  // A link you right-clicked is the page to send, by its address only: the page behind it is not the one you are on.
  const captured = info.linkUrl
    // Its title is the text you selected, except on a page that may not be read, where it is the address and nothing else.
    ? { page: { title: ((here ? '' : info.selectionText) || info.linkUrl).slice(0, 300), url: info.linkUrl }, missed: [] }
    : await capturePage(tab, { include: await getInclude(), page: { title: tab?.title || '', url: info.pageUrl || tab?.url || '', selection: info.selectionText || '' } });
  const res = await sendToPocket({ kind, page: captured.page });
  if (res.ok) {
    res.missed = missedAfter(captured.missed, captured.page, res);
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
const VERSION = chrome.runtime.getManifest().version;
const incognitoAllowed = () => Promise.resolve(chrome.extension?.isAllowedIncognitoAccess?.()).then(Boolean, () => false);
const holdsAll = () => chrome.permissions.contains({ origins: [ALL] }).catch(() => false);
const POLL_WAIT_S = 20;
const POLL_TIMEOUT = (POLL_WAIT_S + 15) * 1000;
const RETRY_MS = 5000;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function pollLoop() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      try {
        const pocket = await getPocket();
        if (!pocket) { await dropAll('unpaired'); return; }
        // Options takes the all-sites permission back and asks for this Pocket's site again in one click: look twice.
        if (!(await hasAccess(pocket))) { await wait(1500); if (!(await hasAccess(pocket))) { await dropAll('unpaired'); return; } }
        const asked = Date.now();
        const res = await call(pocket, `/api/bridge/poll?wait=${POLL_WAIT_S}&v=${encodeURIComponent(VERSION)}&inc=${(await incognitoAllowed()) ? 1 : 0}`, { timeout: POLL_TIMEOUT });
        if ((await getPocket())?.base !== pocket.base) continue; // re-paired meanwhile
        if (!res.ok) {
          // No longer paired, the bridge off, signed out: nothing may stay lent. Not answering: try again shortly.
          if (['unpaired', 'off', 'signin', 'access'].includes(res.reason)) { await dropAll(res.reason); return; }
          await wait(RETRY_MS);
          continue;
        }
        const msgs = Array.isArray(res.data.msgs) ? res.data.msgs : [];
        // A failed match (a storage read or write) must not lose this answer's messages: a command in it would go
        // unanswered and Pocket would wait out its time. They are handled, then the loop waits before it asks again.
        let unmatched = false;
        await serial(() => syncLive(pocket, res.data.live || [], asked, Array.isArray(res.data.held) ? res.data.held : null)).catch(() => { unmatched = true; });
        // Asks: keep only those Pocket still lists as open (a Pocket restart or a lost cancel ends one silently), and skip an
        // ask cancelled in this same answer, so it never marks the toolbar button or brings Chrome forward.
        const open = Array.isArray(res.data.requests) ? new Set(res.data.requests) : null;
        const cancelled = new Set(msgs.filter(m => m?.type === 'cancel').map(m => m.requestId));
        if (open) await dropClosedAsks(open);
        await applyBound().catch(() => {});
        trackNews(pocket, res.data.track).catch(() => {}); // 0.10.0: someone opened a tracked email
        for (const msg of msgs) {
          if (msg?.type === 'ask' && (cancelled.has(msg.request?.id) || (open && !open.has(msg.request?.id)))) continue;
          handleMsg(pocket, msg).catch(() => {});
        }
        if (unmatched) await wait(RETRY_MS);
      } catch {
        await wait(RETRY_MS); // a storage write failed: try again shortly rather than stop until the alarm
      }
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
  if (msg?.type === 'bound') return serial(() => onBound(msg));
  // Whatever goes wrong, Pocket gets an answer: a command left unanswered waits out its time in Pocket and invites a retry.
  if (msg?.type === 'do') return answer(pocket, msg.id, await runCommand(msg).catch(e => ({ ok: false, error: String(e?.message || e).slice(0, 200), code: 'failed' })));
}

// 0.5.1: control given in Pocket's New conversation box waits (held) until that conversation's first message. Pocket
// says when it has started: the record, an ask still open here and the conversation used last name the conversation
// from then on. Nothing new is given by this message; an attach Pocket does not hold is dropped by the poll as before.
const DRAFT_KEY = /^draft-[0-9a-f]{24}$/; // the key of a New box, as Pocket makes it
// request id -> { session, conversation }: a bound message that outran the storing of its ask, or whose rewrite of
// the stored ask could not be saved. onAsk takes the first kind; each answer of the poll retries the second.
const boundEarly = new Map();
function keepBound(requestId, now) {
  boundEarly.set(requestId, now);
  if (boundEarly.size > 20) boundEarly.delete(boundEarly.keys().next().value);
}
async function applyBound() {
  if (!boundEarly.size) return;
  const asks = await sessionGet(ASKS_KEY), done = [];
  for (const [id, now] of boundEarly) {
    const r = asks[id];
    if (!r) continue;
    const { held, ...rest } = r;
    asks[id] = { ...rest, ...now }; done.push(id);
  }
  if (!done.length) return;
  await chrome.storage.session.set({ [ASKS_KEY]: asks }); // a failure leaves them for the next answer
  for (const id of done) boundEarly.delete(id);
  await paint();
}
async function onBound(msg) {
  const session = String(msg?.session || ''), title = String(msg?.conversation || '').slice(0, 120) || 'The new conversation';
  if (!SESSION_RE.test(session)) return;
  let was = '';
  if (typeof msg.attachId === 'string') {
    const all = await getAttaches(), a = all[msg.attachId];
    if (a) {
      was = a.session;
      const { held, ...rest } = a;
      all[a.id] = { ...rest, session, conversation: title };
      await setAttaches(all).catch(() => {});
      if (Number.isInteger(a.tabId)) await markTab(a.tabId);
    }
  }
  if (typeof msg.requestId === 'string') {
    const asks = await sessionGet(ASKS_KEY), r = asks[msg.requestId];
    if (r) {
      was = was || r.session; const { held, ...rest } = r; asks[r.id] = { ...rest, session, conversation: title };
      // Not sessionSet: that one swallows a failure, and this one has to be tried again (applyBound).
      await chrome.storage.session.set({ [ASKS_KEY]: asks }).catch(() => keepBound(msg.requestId, { session, conversation: title }));
    } else keepBound(msg.requestId, { session, conversation: title }); // the ask is still being stored (onAsk runs beside this lane)
  }
  const target = await getTarget();
  if (was && target?.session === was) await setTarget({ session, title });
  await paint();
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
  const early = boundEarly.get(r.id); // the conversation started before this ask was stored
  if (early) { boundEarly.delete(r.id); const { held, ...rest } = r; r = { ...rest, ...early }; }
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

async function dropClosedAsks(open) {
  for (const id of Object.keys(await sessionGet(ASKS_KEY))) if (!open.has(id)) await dropAsk(id);
}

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

// Finishing an allow, matching Pocket's attaches and sweeping site permissions read and write the same records, and the
// popup's "allowed" and Chrome's onAdded arrive together for one click: they take turns.
let lane = Promise.resolve();
const serial = fn => { const run = lane.then(fn, fn); lane = run.catch(() => {}); return run; };

const ALLOW_MS = 3 * 60_000; // a click older than this no longer lends anything; the site it was granted goes back
let finishing = null;        // the token of the allow this worker is finishing now

async function noteAllowing(msg) {
  const a = msg.allowing || {};
  if (a.pattern && a.pattern !== ALL) await rememberGrant(a.pattern).catch(() => {}); // before Chrome can grant it, so a sweep can always give it back
  await sessionSet(ALLOWING_KEY, { ...a, at: Date.now() });
}

const finishAllowing = matches => serial(() => finishOne(matches));

async function finishOne(matches) {
  const pending = await sessionGet(ALLOWING_KEY);
  if (!pending?.at || pending.claimed || !(await matches(pending))) return null;
  const wide = pending.kind === 'chrome' || pending.kind === 'agent';
  const note = (text, tone = 'err') => sessionSet(TAB_NOTE_KEY, { tabId: wide ? null : pending.tabId ?? null, text, tone, at: Date.now(), ...(wide ? { wide: true } : {}) });
  if (Date.now() - pending.at > ALLOW_MS) {
    await chrome.storage.session.remove(ALLOWING_KEY).catch(() => {});
    await giveBack(pending.pattern);
    await note('Chrome’s question stayed open too long, so Pocket was given no control. Ask again from Pocket.');
    return null;
  }
  // Claimed, not removed: a sweep keeps this site while the allow runs, and a second arrival finds it taken.
  await sessionSet(ALLOWING_KEY, { ...pending, claimed: true });
  finishing = pending.token;
  try {
    return await finishClaimed(pending, note);
  } finally {
    finishing = null;
    if ((await sessionGet(ALLOWING_KEY)).token === pending.token) await chrome.storage.session.remove(ALLOWING_KEY).catch(() => {});
  }
}

// The conversation an attach belongs to, in Pocket's words, once it has started: { session, conversation }, or null.
async function conversationOf(pocket, attachId) {
  const res = await call(pocket, '/api/bridge/tab/' + encodeURIComponent(attachId)).catch(() => null);
  const c = res?.ok && res.data.attach && !res.data.attach.held ? res.data.conversation : null;
  return c && !c.draft && SESSION_RE.test(String(c.session || '')) ? { session: c.session, conversation: String(c.title || '').slice(0, 120) || 'The new conversation' } : null;
}
// The ask was for a new conversation, and Pocket's answer no longer says waiting: its first message was sent while
// Chrome's question was open. The record names the conversation, as a bound message would have made it.
async function startedSince(pocket, pending, a) {
  if (!(pending.held || DRAFT_KEY.test(String(pending.session || ''))) || a?.held) return pending;
  const { held, ...rest } = pending;
  return { ...rest, ...(await conversationOf(pocket, a.id) || { conversation: 'The new conversation' }) };
}

async function finishClaimed(pending, note) {
  const pocket = await getPocket();
  if (!pocket) { await giveBack(pending.pattern); return null; } // disconnected while Chrome asked
  if (pending.kind === 'list') {
    const res = await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body: {} });
    await dropAsk(pending.requestId);
    await note(res.ok ? 'Pocket can list your tabs now.' : res.message, res.ok ? 'ok' : 'err');
    return res;
  }
  if (pending.kind === 'chrome' || pending.kind === 'agent') return finishWide(pocket, pending, note);
  const tab = await chrome.tabs.get(pending.tabId).catch(() => null);
  const blocked = tab ? blockedFor(tab.url, { pocketBase: pocket.base, never: await getNever() }) : 'page';
  // Pocket is told only about a site Chrome holds right now: a tab lent without it would fail on its first command.
  const held = Boolean(pending.pattern) && await chrome.permissions.contains({ origins: [pending.pattern] }).catch(() => false);
  if (!tab || blocked || hostOf(tab.url) !== pending.site || !held) {
    await giveBack(pending.pattern);
    if (pending.requestId) { await reportAsk(pocket, pending.requestId, 'declined'); await dropAsk(pending.requestId); }
    await note(!tab ? 'The tab was closed.' : blocked ? BLOCK_WORDS[blocked] : hostOf(tab.url) !== pending.site ? 'The tab went to another site, so Pocket was given no control.' : 'Chrome did not keep this site’s permission, so Pocket was given no control. Try again.');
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
    await note(sent.ok ? `A copy of the page went to ${pending.held ? 'your new conversation' : pending.conversation || 'the conversation'} in Pocket.` : sent.message, sent.ok ? 'ok' : 'err');
    return sent;
  }
  // use: the ask's own route, or (no ask) the popup's offer for the conversation open in Pocket
  const res = pending.requestId
    ? await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body: { tabId: tab.id, site: pending.site, title: tab.title || '' } })
    : await call(pocket, '/api/bridge/tab/attach', { method: 'POST', body: { session: pending.session, tabId: tab.id, site: pending.site, title: tab.title || '' } });
  if (pending.requestId) await dropAsk(pending.requestId);
  if (!res.ok || !res.data.attach?.id) {
    await giveBack(pending.pattern);
    await note(res.message || 'Pocket did not take control of the tab.');
    return res;
  }
  const a = res.data.attach;
  pending = await startedSince(pocket, pending, a);
  // Pocket ended this conversation's other attach and this tab's other single lend (replaced). All of Chrome or an agent
  // browser this conversation held ends properly (its window closes, the badge clears). One another conversation holds
  // is not this tab's attach and stays: it just can't use this tab any more (see runWide).
  for (const old of Object.values(await getAttaches())) if (isWide(old) && old.session === pending.session) await dropAttach(old.id, { tell: false }).catch(() => {});
  const all = await getAttaches();
  for (const [id, old] of Object.entries(all)) if (!isWide(old) && (old.tabId === tab.id || old.session === pending.session)) delete all[id];
  const waits = Boolean(a.held); // Pocket's word for it: the conversation has not started
  all[a.id] = { id: a.id, tabId: tab.id, windowId: tab.windowId, site: pending.site, pattern: pending.pattern, session: pending.session, conversation: pending.conversation || res.data.conversation?.title || '', since: Date.now(), boot: await bootId(), ...(waits ? { held: true } : {}) };
  try {
    await setAttaches(all);
  } catch {
    // Pocket lent the tab but this browser could not record it: end it on both sides rather than keep half an attach.
    await call(pocket, '/api/bridge/tab/release', { method: 'POST', body: { attachId: a.id, reason: 'blocked' } });
    await giveBack(pending.pattern);
    await note('Chrome could not save it, so Pocket was given no control.');
    return { ok: false, reason: 'refused', message: 'Chrome could not save that Pocket controls the tab.' };
  }
  const moved = await sessionGet(MOVED_KEY); delete moved[tab.id]; await sessionSet(MOVED_KEY, moved);
  await markTab(tab.id);
  await setTarget({ session: pending.session, title: all[a.id].conversation }); // given control: the conversation used last
  await note(waits ? `This tab is ready for your new conversation. ${HELD_NOTE}` : `${all[a.id].conversation || 'The conversation'} can use this tab now.`, 'ok');
  return res;
}

// All of Chrome, or the agent browser. Chrome must hold all sites now; the agent browser also needs private windows
// (Allow in Incognito) and is opened here, before Pocket is told, so Pocket never lists one that did not open.
async function finishWide(pocket, pending, note) {
  const mode = pending.kind;
  const decline = async text => {
    if (pending.requestId) { await reportAsk(pocket, pending.requestId, 'declined'); await dropAsk(pending.requestId); }
    await note(text);
    return null;
  };
  if (!(await holdsAll())) return decline('Chrome did not allow all sites, so Pocket was given no control.');
  let tab = null, win = null;
  if (mode === 'agent') {
    if (!(await incognitoAllowed())) return decline(INCOGNITO_WORDS);
    // Chrome keeps one private session for every private window. The owner's own private windows must be closed first, or
    // this one would start signed in wherever they are; an agent browser lent earlier closes before the new one opens.
    const agents = (await wideAttaches()).filter(x => x.mode === 'agent');
    const windows = await Promise.resolve(chrome.windows.getAll?.()).catch(() => []) || [];
    if (windows.some(w => w.incognito && !agents.some(x => x.windowId === w.id))) return decline(PRIVATE_OPEN_WORDS);
    for (const old of agents) await dropAttach(old.id, { reason: 'replaced' }).catch(() => {});
    try { win = await chrome.windows.create({ incognito: true, url: 'about:blank', focused: true }); }
    catch (e) { return decline('Chrome could not open a private window: ' + String(e?.message || e).slice(0, 160)); }
    tab = win?.tabs?.[0] || null;
    if (!win?.incognito || !tab) {
      if (Number.isInteger(win?.id)) await chrome.windows.remove(win.id).catch(() => {});
      return decline('Chrome did not open a private window, so the agent browser did not start.');
    }
    await noteAgentWin(win.id);   // before anything that can be interrupted: Pocket is asked next
  } else {
    const t = Number.isInteger(pending.tabId) ? await chrome.tabs.get(pending.tabId).catch(() => null) : null;
    tab = t && !t.incognito && !blockedFor(t.url, { pocketBase: pocket.base, never: await getNever(), wide: true }) ? t : null;
  }
  const shut = () => (win ? closeAgentWin(win.id).catch(() => {}) : null);
  const body = { mode, tabId: tab?.id ?? null, site: tab && mode === 'chrome' ? hostOf(tab.url) : '', title: tab && mode === 'chrome' ? tab.title || '' : '' };
  const res = pending.requestId
    ? await call(pocket, `/api/bridge/request/${encodeURIComponent(pending.requestId)}/allow`, { method: 'POST', body })
    : await call(pocket, '/api/bridge/tab/attach', { method: 'POST', body: { session: pending.session, ...body } });
  if (pending.requestId) await dropAsk(pending.requestId);
  if (!res.ok || !res.data.attach?.id) {
    await shut();
    await note(res.message || 'Pocket did not start it.');
    return res;
  }
  const a = res.data.attach;
  pending = await startedSince(pocket, pending, a);
  let all;
  // From here Pocket holds the attach: anything that fails before it is recorded here hands it back and closes the window.
  try {
    // Pocket ended this conversation's other attach and this browser's other one of the same kind: so do we, window and all.
    for (const old of Object.values(await getAttaches())) if (old.session === pending.session || old.mode === mode) await dropAttach(old.id, { tell: false }).catch(() => {});
    all = await getAttaches();
    all[a.id] = { id: a.id, mode, tabId: tab?.id ?? null, windowId: win?.id ?? tab?.windowId ?? null, site: '', pattern: ALL, session: pending.session,
      conversation: pending.conversation || res.data.conversation?.title || '', since: Date.now(), boot: await bootId(), opened: win && tab ? [tab.id] : [], ...(a.held ? { held: true } : {}) };
    await setAttaches(all);
  } catch {
    await call(pocket, '/api/bridge/tab/release', { method: 'POST', body: { attachId: a.id, reason: 'blocked' } });
    await shut();
    await note('Chrome could not save it, so Pocket was given no control.');
    return { ok: false, reason: 'refused', message: 'Chrome could not save it.' };
  }
  if (win && tab) await markTab(tab.id);
  await setTarget({ session: pending.session, title: all[a.id].conversation }); // given control: the conversation used last
  await paint();
  await note(a.held ? `${mode === 'agent' ? 'The agent browser' : 'All of Chrome'} is ready for your new conversation. ${HELD_NOTE}` : `${all[a.id].conversation || 'The conversation'} can use ${mode === 'agent' ? 'the agent browser' : 'Chrome'} now.`, 'ok');
  return res;
}

// Give a site's permission back unless another lent tab still uses it. Pocket's own site is never given back here, and
// neither is all sites (ALL): Chrome would take the paired Pocket's own site away with it. Options turns that one off.
// A site asked for to lend a tab stays on a list (local storage) until Chrome confirms it was given back, so a removal
// that failed, a worker stopped mid-allow or an allow that ended oddly is retried by the next sweep.
async function giveBack(pattern) {
  if (!pattern || pattern === ALL) return;
  // 0.7.0: Gmail's site stays while Pocket in Gmail is on (0.9.0: or Block email trackers); the owner gave it for that in Options.
  if (pattern === GMAIL_PATTERN && (await gmailWanted() || await blockWanted())) return forgetGrant(pattern);
  const pocket = await getPocket();
  if (pocket && pattern === cleanBase(pocket.base).pattern) return forgetGrant(pattern);
  if (patternInUse(await getAttaches(), pattern)) return;
  try {
    await chrome.permissions.remove({ origins: [pattern] });
  } catch {
    return rememberGrant(pattern).catch(() => {}); // listed: the next sweep tries again
  }
  await forgetGrant(pattern).catch(() => {});
}

async function getGrants() {
  const v = (await chrome.storage.local.get(GRANTS_KEY))[GRANTS_KEY];
  return v && typeof v === 'object' ? v : {};
}
async function rememberGrant(pattern) {
  const g = await getGrants();
  if (!g[pattern]) { g[pattern] = Date.now(); await chrome.storage.local.set({ [GRANTS_KEY]: g }); }
}
async function forgetGrant(pattern) {
  const g = await getGrants();
  if (g[pattern]) { delete g[pattern]; await chrome.storage.local.set({ [GRANTS_KEY]: g }); }
}

// Give back every listed site no lent tab uses, except the one an allow is waiting on or finishing in this worker. An allow
// claimed by a worker that Chrome since stopped is over: its site goes back too. Runs in the lane (serial).
// A site Chrome granted in the last few seconds is left for the next sweep: when Chrome shows no prompt (the site was
// lent before), its grant arrives with the click, and the worker may still be writing down which click it belongs to.
const FRESH_MS = 5_000;
const fresh = new Map(); // pattern -> when Chrome said it was granted (this worker's memory only)
async function sweepGrants() {
  const grants = Object.keys(await getGrants());
  if (!grants.length) return;
  const pending = await sessionGet(ALLOWING_KEY);
  let waiting = null;
  if (pending?.at) {
    if (pending.claimed ? pending.token === finishing : Date.now() - pending.at <= ALLOW_MS) waiting = pending.pattern;
    else if (pending.claimed) await chrome.storage.session.remove(ALLOWING_KEY).catch(() => {});
  }
  for (const [pattern, at] of fresh) if (Date.now() - at > FRESH_MS) fresh.delete(pattern);
  for (const pattern of grants) if (pattern !== waiting && !fresh.has(pattern)) await giveBack(pattern);
}

// This browser session's id. Chrome empties session storage when the browser restarts, and onStartup makes a new one too:
// an attach recorded under another id belongs to an earlier session (tab ids don't survive it) and runs nothing.
let bootP = null;
function bootId() {
  return (bootP ||= (async () => {
    const v = (await chrome.storage.session.get(BOOT_KEY).catch(() => ({})))[BOOT_KEY];
    if (v) return v;
    const id = crypto.randomUUID();
    await chrome.storage.session.set({ [BOOT_KEY]: id }).catch(() => {});
    return id;
  })());
}
async function newBoot() {
  const id = crypto.randomUUID();
  bootP = Promise.resolve(id);
  await chrome.storage.session.set({ [BOOT_KEY]: id }).catch(() => {});
}

// ---- attaches ----

async function dropAttach(attachId, { tell = true, reason = 'owner', moved = null } = {}) {
  const all = await getAttaches();
  const a = all[attachId];
  if (!a) return;
  delete all[attachId];
  // If Chrome cannot save that, the rest still happens: Pocket is told (so nothing can use it), the window closes, and
  // the next poll, where Pocket no longer lists it, tries the save again. The failure is thrown at the end.
  let unsaved = null;
  try { await setAttaches(all); } catch (e) { unsaved = e; }
  // A give-back that fails is retried by the sweep; it must not stop the agent browser closing or Pocket being told.
  await giveBack(a.pattern).catch(() => {});
  // The agent browser closes with its session. Only a private window of this browser session: after a restart the
  // number belongs to another window.
  if (a.mode === 'agent' && Number.isInteger(a.windowId) && a.boot === await bootId().catch(() => null)) await closeAgentWin(a.windowId).catch(() => {});
  try {
    if (moved) { const m = await sessionGet(MOVED_KEY); m[a.tabId] = { site: a.site, session: a.session, conversation: a.conversation, to: moved, at: Date.now() }; await sessionSet(MOVED_KEY, m); }
    if (isWide(a)) await paint(); else await markTab(a.tabId);
  } catch { }
  if (tell) { const pocket = await getPocket(); if (pocket) await call(pocket, '/api/bridge/tab/release', { method: 'POST', body: { attachId, reason } }); }
  if (unsaved) throw unsaved;
}

// The private windows opened as agent browsers and not yet seen closed (session storage: this browser session only).
// Closing one can fail (Chrome refuses while a tab is being dragged), and the worker can be stopped between opening one
// and recording its attach; either would leave a private window nothing owns. The sweep, on every poll, closes those.
const AGENT_WINS_KEY = 'pocketAgentWins';
async function noteAgentWin(id) {
  const wins = await sessionGet(AGENT_WINS_KEY);
  if (!(id in wins)) { wins[id] = Date.now(); await sessionSet(AGENT_WINS_KEY, wins); }
}
// True when the window is gone (or was never a private one, which is not ours to close).
async function closeAgentWin(id) {
  const win = await chrome.windows.get(id).catch(() => null);
  const gone = !win?.incognito || await chrome.windows.remove(id).then(() => true, () => false);
  if (!gone) { await noteAgentWin(id); return false; }
  const wins = await sessionGet(AGENT_WINS_KEY);
  if (id in wins) { delete wins[id]; await sessionSet(AGENT_WINS_KEY, wins); }
  return true;
}
async function sweepAgentWins() {
  const wins = Object.keys(await sessionGet(AGENT_WINS_KEY)).map(Number);
  if (!wins.length) return;
  const owned = new Set((await wideAttaches()).filter(a => a.mode === 'agent').map(a => a.windowId));
  for (const id of wins) if (!owned.has(id)) await closeAgentWin(id).catch(() => {});
}

// Match Pocket's attaches (`live`, as of the poll that was sent at `asked`). One Pocket no longer keeps ends here; one
// recorded here after that poll went out is too new for its answer to judge. One Pocket keeps that this browser never
// recorded (the save failed, or Chrome stopped the worker before it) ends in Pocket too. Then unused sites go back.
// Runs in the lane, so an allow being finished has recorded its attach first.
async function syncLive(pocket, live, asked, held = null) {
  const keep = new Set(live);
  const all = await getAttaches();
  for (const [id, a] of Object.entries(all)) if (!keep.has(id) && !(a.since >= asked)) await dropAttach(id, { tell: false });
  // 0.5.1: recorded here as waiting (or still under a New box's key), and Pocket no longer lists it as waiting: its
  // conversation started and the bound message did not arrive, could not be saved, or Pocket could not name the
  // conversation yet when the owner allowed. Name it from Pocket; a failure is tried again next time.
  if (held) {
    const waits = new Set(held);
    for (const [id, a] of Object.entries(all)) {
      if (!(a.held || DRAFT_KEY.test(String(a.session || ''))) || !keep.has(id) || waits.has(id) || a.since >= asked) continue;
      const now = await conversationOf(pocket, id);
      if (now) await onBound({ attachId: id, ...now });
    }
  }
  for (const id of keep) if (!all[id]) await call(pocket, '/api/bridge/tab/release', { method: 'POST', body: { attachId: id, reason: 'blocked' } });
  await sweepAgentWins().catch(() => {});
  await sweepGrants();
}

// Everything lent ends: not paired any more, the bridge off, the browser just started (tab ids don't survive it). One
// failed write does not stop the rest; the browser-session id voids anything left over.
async function dropAll(reason) {
  for (const id of Object.keys(await getAttaches().catch(() => ({})))) await dropAttach(id, { tell: reason === 'restart', reason }).catch(() => {});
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

const wideLanes = new Map();
function wideLane(id, fn) {
  const run = (wideLanes.get(id) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  wideLanes.set(id, tail);
  tail.then(() => { if (wideLanes.get(id) === tail) wideLanes.delete(id); });
  return run;
}
async function runCommand(msg) {
  const no = (error, code) => ({ ok: false, error, code });
  const all = await getAttaches();
  const a = all[msg.attach?.id];
  // One command at a time for all of Chrome or an agent browser: each writes back the tab in use and the tabs it opened.
  if (isWide(a)) return wideLane(a.id, async () => { const now = (await getAttaches())[a.id]; return now ? runWide(now, msg) : no('Pocket no longer controls it.', 'not_attached'); });
  if (!a || a.tabId !== msg.attach.tabId) return no('Pocket controls no such tab in this browser.', 'not_attached');
  if (a.boot !== await bootId()) { await dropAttach(a.id, { reason: 'restart' }).catch(() => {}); return no('Chrome restarted since control of this tab was given, so Pocket no longer controls it.', 'not_attached'); }
  const tab =await chrome.tabs.get(a.tabId).catch(() => null);
  if (!tab) { await dropAttach(a.id, { reason: 'closed' }); return no('The tab was closed.', 'closed'); }
  if (hostOf(tab.url || '') !== a.site) { await dropAttach(a.id, { reason: 'moved', moved: hostOf(tab.url || '') || 'another site' }); return no(`The tab left ${a.site}, so Pocket stopped using it.`, 'moved'); }
  const pocket = await getPocket();
  const blocked = blockedFor(tab.url, { pocketBase: pocket?.base || '', never: await getNever() });
  if (blocked) { await dropAttach(a.id, { reason: 'blocked' }); return no(BLOCK_WORDS[blocked], 'blocked'); }
  if (!(await chrome.permissions.contains({ origins: [a.pattern] }).catch(() => false))) { await dropAttach(a.id, { reason: 'blocked' }); return no('Chrome no longer lets Pocket use this site.', 'no_permission'); }
  if ((msg.action === 'click' || msg.action === 'type') && onSiteList(tab.url, await getLook())) return no(LOOK_WORDS, 'read_only');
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
    // Taken back while the page ran it: say so rather than report success for a tab no longer lent.
    if (!(await getAttaches())[a.id]) return no('Control of the tab was taken back while that ran.', 'not_attached');
    await bumpTab(a);
    return out;
  } catch (e) {
    return no(String(e?.message || e).slice(0, 200) || 'The page refused.', 'failed');
  }
}

// ---- commands for a wide attach: all of Chrome, or the agent browser ----
// The tab in use is this record's tabId and changes (open, switch, a click that opens a tab). Every command looks at the
// page that tab shows now: Pocket's own site, a page on the block list and a page that is not a web page are refused
// (the attach goes on), and a page on the look-only list is read, never clicked or typed in. All of Chrome means the
// ordinary windows, never the owner's own private ones; the agent browser means its own window and the tabs it opened.

// Wait for the tab to finish going somewhere. "complete" counts once a load was seen, or after half a second without
// one (a page from Chrome's back cache never "loads"); a tab mid-navigation can read complete with the old address.
const settled = async (tabId, ms = 8000) => {
  const end = Date.now() + ms;
  let loading = false;
  for (let i = 0; ; i++) {
    await wait(100);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return null;
    if (t.status === 'loading') loading = true;
    if ((t.status === 'complete' && t.url && (loading || i >= 4)) || Date.now() > end) return t;
  }
};

async function runWide(a, msg) {
  const no = (error, code) => ({ ok: false, error, code });
  const agent = a.mode === 'agent';
  if (a.boot !== await bootId()) { await dropAttach(a.id, { reason: 'restart' }).catch(() => {}); return no('Chrome restarted since control was given, so Pocket no longer controls it.', 'not_attached'); }
  if (!(await holdsAll())) { await dropAttach(a.id, { reason: 'blocked' }); return no('Chrome no longer lets Pocket use all sites.', 'no_permission'); }
  if (agent && !(await chrome.windows.get(a.windowId).catch(() => null))) { await dropAttach(a.id, { reason: 'closed' }); return no('The agent browser’s window was closed.', 'closed'); }
  const pocket = await getPocket();
  const opts = { pocketBase: pocket?.base || '', never: await getNever(), own: [].concat(msg.own || []).filter(h => typeof h === 'string'), wide: true };
  const look = await getLook();
  const opened = new Set(a.opened || []);
  // A tab lent on its own to a conversation is that conversation's alone: this session neither lists nor uses it.
  const lent = new Set(Object.values(await getAttaches()).filter(x => !isWide(x)).map(x => x.tabId));
  const mine = t => Boolean(t) && !lent.has(t.id) && (agent ? t.windowId === a.windowId || opened.has(t.id) : !t.incognito);
  const why = url => { const b = blockedFor(url, opts); return b === 'page' ? 'That tab is not on a web page (an empty tab, or a page of Chrome itself).' : b ? BLOCK_WORDS[b] : ''; };
  const view = t => (t && mine(t) && !blockedFor(t.url, opts) ? { tabId: t.id, site: hostOf(t.url), title: t.title || '' } : { tabId: t && mine(t) ? t.id : null, site: '', title: '' });
  let tabId = Number.isInteger(a.tabId) ? a.tabId : null, note = '';
  const current = async () => { const t = tabId === null ? null : await chrome.tabs.get(tabId).catch(() => null); return mine(t) ? t : null; };
  // Written back only if the attach is still there: taken back while the page ran it means nothing was lent any more.
  const done = async data => {
    const all = await getAttaches();
    if (!all[a.id]) return no('Control was taken back while that ran.', 'not_attached');
    all[a.id] = { ...all[a.id], tabId, opened: [...opened] };
    try { await setAttaches(all); }
    catch (e) { return no(`Chrome could not save which tab is in use (${String(e?.message || e).slice(0, 120)}). What was asked may already be done: read the page before repeating it.`, 'failed'); }
    const now = view(await current());
    if (!note && now.tabId !== null && !now.site) note = 'The tab in use is now on a page Pocket can’t use (not a web page, or one of the blocked sites).';
    return { ok: true, data: { ...data, tab: now, ...(note ? { note } : {}) } };
  };
  const run = async (id, func, args) => { const [first] = await chrome.scripting.executeScript({ target: { tabId: id }, func, args }); return first?.result; };
  try {
    let tab = await current();
    if (tabId !== null && !tab) tabId = null; // it was closed
    if (msg.action === 'tabs') {
      const tabs = await chrome.tabs.query(agent ? {} : { windowType: 'normal' });
      const order = [...new Set(tabs.filter(mine).map(t => t.windowId))], rows = [];
      let hidden = 0;
      for (const t of tabs) {
        if (!mine(t)) continue;
        const b = blockedFor(t.url, opts);
        if (b) { if (b === 'never') hidden += 1; continue; } // the count is of the block list; Pocket's own tab is not news
        rows.push({ tabId: t.id, window: order.indexOf(t.windowId) + 1, title: String(t.title || '').slice(0, 200), site: hostOf(t.url), url: String(t.url).slice(0, 500),
          active: Boolean(t.active), current: t.id === tabId, opened: opened.has(t.id), lookOnly: onSiteList(t.url, look) });
      }
      return done({ tabs: rows.slice(0, 300), hidden });
    }
    if (msg.action === 'open' || (msg.action === 'go' && !tab)) {
      const b = why(msg.args.url);
      if (b) return no(b, 'blocked_page');
      let windowId = agent ? a.windowId : tab?.windowId ?? null;
      if (windowId === null) {
        const wins = (await chrome.windows.getAll({ windowTypes: ['normal'] })).filter(w => !w.incognito);
        windowId = (wins.find(w => w.focused) || wins[0])?.id ?? null;
      }
      const made = windowId === null ? (await chrome.windows.create({ url: msg.args.url, focused: false })).tabs?.[0]
        : await chrome.tabs.create({ url: msg.args.url, windowId, active: agent });
      if (!made) return no('Chrome did not open the tab.', 'failed');
      // Taken back while it loaded, or Chrome could not record it: the tab Pocket just opened is not left behind.
      try {
        opened.add(made.id); tabId = made.id;
        if (agent) await markTab(made.id);
        await settled(made.id);
        const r = await done({});
        if (!r.ok) await chrome.tabs.remove(made.id).catch(() => {});
        return r;
      } catch (e) { await chrome.tabs.remove(made.id).catch(() => {}); throw e; }
    }
    if (msg.action === 'switch') {
      const t = await chrome.tabs.get(msg.args.tab).catch(() => null);
      if (!mine(t)) return no('There is no such tab. List them with pocket-chrome tabs.', 'no_such_tab');
      const b = why(t.url);
      if (b) return no(b, 'blocked_page');
      tabId = t.id;
      if (agent && !t.active) await chrome.tabs.update(t.id, { active: true }).catch(() => {});
      return done({});
    }
    if (msg.action === 'close') {
      const id = msg.args.tab ?? tabId;
      const t = id === null ? null : await chrome.tabs.get(id).catch(() => null);
      if (!mine(t)) return no('There is no such tab. List them with pocket-chrome tabs.', 'no_such_tab');
      if (!agent && !opened.has(t.id)) return no('Pocket closes only the tabs it opened itself. The user closes their own.', 'not_yours');
      if (agent && t.windowId === a.windowId && (await chrome.tabs.query({ windowId: a.windowId })).length < 2)
        return no('That is the agent browser’s last tab: closing it would close the agent browser. Go to another address in it instead.', 'last_tab');
      await chrome.tabs.remove(t.id);
      opened.delete(t.id);
      if (tabId === t.id) { tabId = null; note = 'No tab is in use now. Switch to one, or open one with: pocket-chrome open <address>'; }
      return done({});
    }
    // The rest work in the tab in use.
    if (!tab) return no(agent ? 'The agent browser has no tab in use yet. Open one with: pocket-chrome open <address>' : 'No tab is in use. List the tabs with pocket-chrome tabs and switch to one, or open one with: pocket-chrome open <address>', 'no_current_tab');
    if (msg.action === 'go') {
      const b = why(msg.args.url);
      if (b) return no(b, 'blocked_page');
      await chrome.tabs.update(tab.id, { url: msg.args.url });
      await settled(tab.id);
      return done({});
    }
    if (msg.action === 'back') {
      // The page's own history.back(), where the page can be used: Chrome's Back button (tabs.goBack) skips pages the
      // owner never touched, which is every page a conversation clicked through.
      const was = tab.url;
      if (!blockedFor(tab.url, opts)) await run(tab.id, () => { history.back(); }, []).catch(() => {});
      else try { await chrome.tabs.goBack(tab.id); } catch { return no('There is no earlier page to go back to in this tab.', 'failed'); }
      const now = await settled(tab.id);
      if (now?.url === was) note = 'The address did not change: there may be no earlier page in this tab.';
      return done({});
    }
    const blocked = why(tab.url);
    if (blocked) return no(blocked, 'blocked_page');
    const lookOnly = onSiteList(tab.url, look);
    if (msg.action === 'read') {
      const r = await run(tab.id, pageRead, [READ_MAX, CONTROLS_MAX]);
      if (!r) return no('The page could not be read.', 'unreadable');
      return done({ title: tab.title || r.title || '', url: tab.url, text: r.text, cut: r.cut, controls: r.controls, ...(lookOnly ? { lookOnly: true } : {}) });
    }
    if (msg.action === 'click' || msg.action === 'type') {
      if (lookOnly) return no(LOOK_WORDS, 'read_only');
      const before = new Set((await chrome.tabs.query({})).map(t => t.id));
      const r = msg.action === 'click' ? await run(tab.id, pageClick, [msg.args]) : await run(tab.id, pageType, [msg.args, msg.args.value, Boolean(msg.args.enter)]);
      if (!r?.ok) return no(r?.error || 'That did not work on this page.', r?.code || 'failed');
      if (msg.action === 'click' || msg.args.enter) {
        // A click can open its page in a new tab: that tab becomes the one in use, and the answer says so.
        await wait(400);
        const born = (await chrome.tabs.query({})).filter(t => !before.has(t.id) && t.openerTabId === tab.id && (agent ? t.incognito : !t.incognito));
        if (born.length) {
          const t = born[born.length - 1];
          opened.add(t.id); tabId = t.id;
          if (agent) await markTab(t.id);
          note = 'That opened a new tab, which is now the tab in use.';
          await settled(t.id, 5000);
        } else if ((await chrome.tabs.get(tab.id).catch(() => null))?.status === 'loading') await settled(tab.id, 5000);
      }
      return done({});
    }
    if (msg.action === 'screenshot') {
      if (!tab.active) { await chrome.tabs.update(tab.id, { active: true }); await wait(350); }
      const now = await chrome.tabs.get(tab.id).catch(() => null);
      if (!now?.active) return no('Chrome could not bring the tab forward to take its picture.', 'not_showing');
      const b = why(now.url);
      if (b) return no(b, 'blocked_page');
      const shot = await shootTab(now.windowId);
      // The window may have changed tabs while Chrome took it: a picture of another page is never sent.
      const after = await chrome.tabs.get(tab.id).catch(() => null);
      if (!shot || !after?.active || why(after.url)) return no('Chrome could not take a picture of this tab. Reading the page works without one.', 'no_shot');
      return done({ title: after.title || '', shot });
    }
    return no('Unknown command.', 'bad_action');
  } catch (e) {
    return no(String(e?.message || e).slice(0, 200) || 'Chrome refused.', 'failed');
  }
}

// The owner's stop from anywhere (the keyboard shortcut, the popup): Pocket's control of everything ends.
async function takeAllBack() {
  for (const id of Object.keys(await getAttaches())) await dropAttach(id, { reason: 'owner' }).catch(() => {});
  await paint();
}

// ---- the toolbar button, per tab ----
// A lent tab reads ON in clay; a tab Pocket is asking for carries an amber ASK ("Click the Pocket button"). Every tab
// given its own badge stays on a list (session storage) and is repainted with the status badge, so it follows the status
// once it is neither.

const CLAY = '#D97757';
const MARKED_KEY = 'pocketMarked';
const ASK_FOR = { list: 'your tab list', chrome: 'all of Chrome', agent: 'an agent browser' };
async function paintTab(tabId, global) {
  let a = await attachOfTab(tabId);
  if (!a) {
    // A tab of the agent browser's window.
    const agents = (await wideAttaches()).filter(x => x.mode === 'agent');
    const t = agents.length ? await chrome.tabs.get(tabId).catch(() => null) : null;
    a = t ? agents.find(x => x.windowId === t.windowId || (x.opened || []).includes(tabId)) || null : null;
  }
  const ask = Object.values(await sessionGet(ASKS_KEY)).find(r => (Number.isInteger(r.tabId) ? r.tabId : r.markTab) === tabId);
  const b = ask ? { text: 'ASK', color: COLORS.attention, title: `Pocket: ${ask.conversation || 'a conversation'} asks for ${ASK_FOR[ask.kind] || 'this tab'}. Click to answer.` }
    : a ? { text: 'ON', color: CLAY, title: a.held ? `Pocket: ${a.mode === 'agent' ? 'this agent browser' : 'this tab'} is waiting for a new conversation. ${HELD_NOTE}` : a.mode === 'agent' ? `Pocket: the agent browser of ${a.conversation || 'a conversation'}` : `Pocket: ${a.conversation || 'a conversation'} is controlling this tab` }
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

// ---- Pocket in Gmail (0.7.0: Add to Pocket Inbox; 0.8.0: status, Stop showing me these) ----
// Off until the owner turns it on in Options, which asks Chrome for Gmail's site. On means: the choice is kept
// (GMAIL_KEY), Chrome still allows the site, and gmail.js is registered to run there. Chrome forgets registered scripts
// when the extension is updated, so every start of this worker puts back what the choice says.
const gmailWanted = async () => (await chrome.storage.local.get(GMAIL_KEY).catch(() => ({})))[GMAIL_KEY] === true;
const blockWanted = async () => (await chrome.storage.local.get(BLOCK_KEY).catch(() => ({})))[BLOCK_KEY] === true;
const gmailAllowed = () => chrome.permissions.contains({ origins: [GMAIL_PATTERN] }).catch(() => false);
const registered = async id => ((await chrome.scripting.getRegisteredContentScripts({ ids: [id] }).catch(() => [])) || []).length > 0;
const gmailRegistered = () => registered(GMAIL_SCRIPT);
const gmailBlocked = async () => onSiteList('https://mail.google.com/mail/', await getNever());
async function gmailState() {
  const [wanted, allowed, here, blocked, block, track] = await Promise.all([gmailWanted(), gmailAllowed(), gmailRegistered(), gmailBlocked(), blockState(), trackState()]);
  return { on: wanted && allowed && here && !blocked, wanted, allowed, blocked, connected: Boolean(await getPocket()), block, track };
}
// Into the Gmail tabs that are open already: Chrome runs a newly registered script only in pages loaded after it.
const gmailPut = new Map(); // tab id -> when gmail.js was last put in, so two syncs in a row do not both do it
async function gmailInject() {
  const tabs = await chrome.tabs.query({ url: GMAIL_PATTERN }).catch(() => []);
  for (const t of tabs) {
    if (Date.now() - (gmailPut.get(t.id) || 0) < PUT_GAP) continue;
    gmailPut.set(t.id, Date.now());
    if (gmailPut.size > 200) gmailPut.delete(gmailPut.keys().next().value);
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['gmail.js'] }).catch(() => {});
  }
}
// Off: the copies in Gmail tabs that are open take their button away (while Chrome still lets this reach those tabs).
async function gmailRetire() {
  const tabs = await chrome.tabs.query({ url: GMAIL_PATTERN }).catch(() => []);
  for (const t of tabs) await chrome.tabs.sendMessage(t.id, { type: 'pocketGmailOff' }, { frameId: 0 }).catch(() => {});
}
// One at a time. Chrome starts this worker for a click on Turn on in Options, so the sync of every start and the one
// that click asks for would otherwise run together: both would see the script as not registered, and the second
// registration fails ("Duplicate script ID"), which the owner would see as an error on a click that worked.
const PUT_GAP = 5000;
let gmailLane = Promise.resolve();
function gmailSync(opts) {
  const run = gmailLane.then(() => gmailSyncNow(opts), () => gmailSyncNow(opts));
  gmailLane = run.catch(() => {});
  return run;
}
async function gmailSyncNow({ inject = false, injectBlock = false, injectTrack = false } = {}) {
  await blockSync({ inject: injectBlock });
  await trackSync({ inject: injectTrack }).catch(() => {});
  const want = await gmailWanted() && await gmailAllowed() && !(await gmailBlocked());
  const have = await gmailRegistered();
  if (want && !have) {
    await chrome.scripting.registerContentScripts([{ id: GMAIL_SCRIPT, matches: [GMAIL_PATTERN], js: ['gmail.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
    inject = true;
  }
  if (!want && have) { await chrome.scripting.unregisterContentScripts({ ids: [GMAIL_SCRIPT] }).catch(() => {}); await gmailRetire(); }
  if (!want) gmailPut.clear();
  if (want && inject) await gmailInject();
  return gmailState();
}
// Options asked Chrome for Gmail's site in the click, and it was allowed.
async function gmailOn() {
  if (await gmailBlocked()) throw new Error('mail.google.com is on your blocked sites. Take it off that list first.');
  if (!(await gmailAllowed())) throw new Error('Chrome did not allow Gmail\'s site.');
  await chrome.storage.local.set({ [GMAIL_KEY]: true });
  await forgetGrant(GMAIL_PATTERN).catch(() => {}); // it is this feature's now: a lent Gmail tab ending does not take it away
  return gmailSync({ inject: true });
}
// The button stops appearing in pages loaded from now on, and leaves the Gmail tabs that are open. Gmail's
// site goes back to Chrome unless a lent tab still uses it (or all sites is allowed, which Chrome will not split).
async function gmailOff() {
  await chrome.storage.local.set({ [GMAIL_KEY]: false });
  await gmailSync();
  await gmailSiteBack();
  return gmailState();
}
// Gmail's site goes back to Chrome once neither Gmail feature is on and no lent tab uses it.
async function gmailSiteBack() {
  if (await gmailWanted() || await blockWanted() || await trackWanted()) return;
  if (!patternInUse(await getAttaches(), GMAIL_PATTERN) && !(await holdsAll())) await chrome.permissions.remove({ origins: [GMAIL_PATTERN] }).catch(() => {});
}
// The button in Gmail was pressed (or the shortcut): each conversation's id goes to Pocket, with the mailbox the tab named.
async function gmailSend(msg) {
  const state = await gmailState();
  if (!state.on) return { tone: 'err', text: state.blocked ? 'mail.google.com is on your blocked sites in Pocket for Chrome.' : 'Pocket in Gmail is turned off in Pocket for Chrome\'s options.', path: '', sent: [] };
  const threads = cleanThreads(msg.threads);
  if (!threads.length) return { tone: 'err', text: 'Pocket could not tell which conversation that is. Gmail\'s page may have changed.', path: '', sent: [] };
  if (threads.length > GMAIL_MAX) return { tone: 'err', text: `Add up to ${GMAIL_MAX} conversations at a time.`, path: '', sent: [] };
  const pocket = await getPocket();
  if (!pocket) return { tone: 'err', text: 'This browser is not connected to Pocket. Connect it in Pocket for Chrome\'s options.', path: '', sent: [] };
  if (!(await hasAccess(pocket))) return { tone: 'err', text: 'Chrome no longer lets this extension reach your Pocket. Connect again in its options.', path: '', sent: [] };
  const account = cleanAccount(msg.account), answers = [];
  for (const thread of threads) {
    const res = await call(pocket, '/api/bridge/gmail-thread', { method: 'POST', body: { thread, ...(account ? { account } : {}) } });
    answers.push(res);
    if (!res.ok) break; // what refused one refuses the rest (off, another mailbox, too many)
  }
  const out = gmailSummary(threads, answers);
  if (out.sent.length) await chrome.storage.session.remove(CACHE_KEY).catch(() => {}); // the Inbox count on the badge is read again
  gmailSeen.clear();
  return out;
}
// 0.8.0: where this mailbox's conversations stand in Pocket, for Gmail's page to draw. Asked of Pocket at most every few
// seconds per mailbox, however many Gmail tabs ask. { known: false } when Pocket could not be asked: the page keeps
// what it had.
const GMAIL_STATUS_MS = 5000, gmailSeen = new Map(); // mailbox -> { at, value }
async function gmailStatus(msg) {
  const state = await gmailState();
  if (!state.on) return { known: false };
  const pocket = await getPocket();
  if (!pocket || !(await hasAccess(pocket))) return { known: false };
  const account = cleanAccount(msg.account), had = gmailSeen.get(account), now = Date.now();
  if (had && now - had.at < GMAIL_STATUS_MS) return had.value;
  const res = await call(pocket, '/api/bridge/gmail-status' + (account ? '?account=' + encodeURIComponent(account) : '')).catch(() => null);
  if (!res?.ok || !res.data) return { known: false };
  const value = cleanStatus(res.data);
  if (gmailSeen.size > 8) gmailSeen.clear();
  gmailSeen.set(account, { at: now, value });
  return value;
}
// 0.8.0: Stop showing me these. The owner chose one sender of a conversation in Gmail: the conversation's id and that
// address go to Pocket, whose inbox watcher checks the address against the conversation and makes the Gmail filter.
async function gmailMute(msg) {
  const state = await gmailState(), fail = text => ({ tone: 'err', text, path: '' });
  if (!state.on) return fail(state.blocked ? 'mail.google.com is on your blocked sites in Pocket for Chrome.' : 'Pocket in Gmail is turned off in Pocket for Chrome\'s options.');
  const thread = typeof msg.thread === 'string' && THREAD_RE.test(msg.thread) ? msg.thread : '', from = cleanSender(msg.from);
  if (!thread || !from) return fail('Pocket could not tell which sender that is. Gmail\'s page may have changed.');
  const pocket = await getPocket();
  if (!pocket) return fail('This browser is not connected to Pocket. Connect it in Pocket for Chrome\'s options.');
  if (!(await hasAccess(pocket))) return fail('Chrome no longer lets this extension reach your Pocket. Connect again in its options.');
  const account = cleanAccount(msg.account);
  const res = await call(pocket, '/api/bridge/gmail-mute', { method: 'POST', body: { thread, from, ...(account ? { account } : {}) } });
  gmailSeen.clear();
  return muteSummary(from, res);
}
async function gmailOpen(msg) {
  const pocket = await getPocket();
  if (!pocket) return;
  const path = /^\/#\/inbox(\/[0-9a-f]{12})?$/.test(String(msg.path || '')) ? msg.path : '/#/inbox';
  await openInPocket(pocket.base, pocket.base + path);
}
// ---- Block email trackers (0.9.0) ----
// Off until the owner turns it on in Options (the same site permission as Pocket in Gmail, and its own choice,
// BLOCK_KEY). On means gmail-trackers.js and gmail-block.js are registered to run in Gmail. Each Gmail tab where that
// script is running says so (gmailBlockHello), and only then does Chrome stop asking Google's image proxy for that
// tab's email pictures; the script looks at each one and asks for the ordinary ones to be let through, one address at a
// time (gmailBlockAllow). A tab whose script is not running is not in the rules, so its pictures load as they always
// did. Everything here is session rules and session storage: gone when Chrome closes, and cleared when the extension
// is updated. Nothing about an email goes to Pocket.
const dnr = chrome.declarativeNetRequest;
let blockLane = Promise.resolve();
const blockSerial = fn => { const run = blockLane.then(fn, fn); blockLane = run.catch(() => {}); return run; };
async function blockGet() {
  const s = (await chrome.storage.session.get(BLOCK_STATE).catch(() => ({})))[BLOCK_STATE] || {};
  return { tabs: [].concat(s.tabs || []).filter(Number.isInteger), pausedUntil: Number(s.pausedUntil) || 0, failed: [].concat(s.failed || []).filter(Number.isInteger) };
}
async function blockState() {
  const [wanted, allowed, here, blocked, st] = await Promise.all([blockWanted(), gmailAllowed(), registered(BLOCK_SCRIPT), gmailBlocked(), blockGet()]);
  return { on: wanted && allowed && here && !blocked, wanted, pausedUntil: st.pausedUntil > Date.now() ? st.pausedUntil : 0 };
}
// The stop rules follow what is kept: the Gmail tabs whose script said hello, unless it is paused or off. Off also
// takes away every let-through rule and forgets the tabs.
async function blockApply() {
  const [st, now] = [await blockGet(), await blockState()];
  const have = await dnr.getSessionRules();
  const removeRuleIds = have.filter(r => !now.on || r.id < ALLOW_BASE).map(r => r.id);
  const addRules = now.on && !now.pausedUntil ? blockRules(st.tabs) : [];
  if (removeRuleIds.length || addRules.length) await dnr.updateSessionRules({ removeRuleIds, addRules });
  if (!now.on) await chrome.storage.session.remove(BLOCK_STATE).catch(() => {});
  return { had: have.length > 0 || st.tabs.length > 0, ...now };
}
const gmailTabs = () => chrome.tabs.query({ url: GMAIL_PATTERN }).catch(() => []);
async function blockTell(msg) {
  for (const t of await gmailTabs()) await chrome.tabs.sendMessage(t.id, msg, { frameId: 0 }).catch(() => {});
}
async function blockSync({ inject = false } = {}) {
  const want = await blockWanted() && await gmailAllowed() && !(await gmailBlocked());
  const have = await registered(BLOCK_SCRIPT);
  if (want && !have) {
    // At the page's start: the tab is in the rules before Gmail has drawn an email.
    await chrome.scripting.registerContentScripts([{ id: BLOCK_SCRIPT, matches: [GMAIL_PATTERN], js: BLOCK_FILES, runAt: 'document_start', persistAcrossSessions: true }]);
    inject = true;
  }
  if (!want) {
    if (have) await chrome.scripting.unregisterContentScripts({ ids: [BLOCK_SCRIPT] }).catch(() => {});
    const was = await blockSerial(blockApply);
    if (have || was.had) await blockTell({ type: 'pocketGmailBlockOff' }); // the copies in open Gmail tabs load what they held, and stop
    blockPut.clear();
  }
  if (want && inject) for (const t of await gmailTabs()) {
    if (Date.now() - (blockPut.get(t.id) || 0) < PUT_GAP) continue;
    blockPut.set(t.id, Date.now());
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: BLOCK_FILES }).catch(() => {});
  }
}
// The extension was installed or updated: Chrome dropped the registered scripts, and the copies in open tabs are dead.
// Their tabs leave the rules until the new copies say hello.
async function blockReset() {
  await blockSerial(async () => {
    const have = await dnr.getSessionRules().catch(() => []);
    if (have.length) await dnr.updateSessionRules({ removeRuleIds: have.map(r => r.id) }).catch(() => {});
    await chrome.storage.session.remove(BLOCK_STATE).catch(() => {});
    await chrome.alarms.clear(BLOCK_RESUME).catch(() => {});
  });
}
async function gmailBlockOn() {
  if (await gmailBlocked()) throw new Error('mail.google.com is on your blocked sites. Take it off that list first.');
  if (!(await gmailAllowed())) throw new Error('Chrome did not allow Gmail\'s site.');
  await chrome.storage.local.set({ [BLOCK_KEY]: true });
  await forgetGrant(GMAIL_PATTERN).catch(() => {});
  return gmailSync({ injectBlock: true });
}
async function gmailBlockOff() {
  await chrome.storage.local.set({ [BLOCK_KEY]: false });
  await gmailSync();
  await gmailSiteBack();
  return gmailState();
}
// A Gmail tab's script is running: its email pictures are stopped from now until it has looked at each.
function gmailBlockHello(msg, sender) {
  const tabId = sender?.tab?.id;
  if (!Number.isInteger(tabId)) return { on: false, pausedUntil: 0 };
  return blockSerial(async () => {
    if (!(await blockState()).on) return { on: false, pausedUntil: 0 };
    const st = await blockGet(), tabs = [];
    for (const id of new Set([...st.tabs, tabId])) if (id === tabId || await chrome.tabs.get(id).catch(() => null)) tabs.push(id);
    await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, tabs, failed: st.failed.filter(id => id !== tabId) } });
    const now = await blockApply();
    // A Gmail page was loaded: what the owner loaded anyway before is a tracker again.
    const anyway = (await dnr.getSessionRules()).filter(r => r.id >= ANYWAY_BASE).map(r => r.id);
    if (anyway.length) await dnr.updateSessionRules({ removeRuleIds: anyway });
    return { on: now.on, pausedUntil: now.pausedUntil, own: await trackOwn() };
  });
}
// The tab's script stopped (something on Gmail's page was not what it expects), or the tab is gone: out of the rules.
function blockDrop(tabId) {
  return blockSerial(async () => {
    const st = await blockGet();
    if (!st.tabs.includes(tabId)) return;
    await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, tabs: st.tabs.filter(id => id !== tabId) } });
    await blockApply();
  });
}
async function gmailBlockBye(msg, sender) {
  const tabId = sender?.tab?.id;
  if (!Number.isInteger(tabId)) return;
  await blockDrop(tabId);
  await blockSerial(async () => { // it stopped itself: blockEnsure leaves this tab alone until it is loaded again
    const st = await blockGet();
    if ((await blockState()).on && !st.failed.includes(tabId)) await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, failed: [...st.failed, tabId].slice(-50) } });
  });
}
function blockForget(tabId) {
  return blockSerial(async () => {
    const st = await blockGet();
    if (st.failed.includes(tabId)) await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, failed: st.failed.filter(id => id !== tabId) } });
  });
}
// 0.9.2: a Gmail tab whose script is not running gets it. That happens to a tab that was loading while an update was
// still putting the script back (Chrome runs a registered script only in pages that start after it was registered), and
// such a tab showed no note and blocked nothing until it was refreshed. Looked at when a Gmail tab finishes loading,
// when Chrome starts this worker, on the minute alarm and when a Gmail page talks to the worker. A tab whose script
// said hello is in the list and is left alone; so is one whose script stopped itself, until that tab is loaded again.
const blockPut = new Map(); // tab id -> when the script was last put in, so two looks at once do not both do it
async function blockEnsure(only = null) {
  if (!(await blockState()).on) return 0;
  const st = await blockGet();
  let put = 0;
  for (const t of await gmailTabs()) {
    if ((only !== null && t.id !== only) || t.status !== 'complete' || st.tabs.includes(t.id) || st.failed.includes(t.id)) continue;
    if (Date.now() - (blockPut.get(t.id) || 0) < PUT_GAP) continue;
    blockPut.set(t.id, Date.now());
    if (blockPut.size > 200) blockPut.delete(blockPut.keys().next().value);
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: BLOCK_FILES }).then(() => { put++; }, () => {});
  }
  return put;
}
// A tab opened from a Gmail tab that is in the rules (Gmail's own pop-out and print windows) is in them from its first
// moment: such a page can hold an email's pictures before its script has had time to say hello. The rules only ever
// touch what Gmail's site asks for, so a tab that went anywhere else is not affected.
function blockChild(tab) {
  if (!Number.isInteger(tab?.id) || !Number.isInteger(tab.openerTabId)) return Promise.resolve();
  return blockSerial(async () => {
    const st = await blockGet();
    if (!st.tabs.includes(tab.openerTabId) || st.tabs.includes(tab.id)) return;
    await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, tabs: [...st.tabs, tab.id] } });
    await blockApply();
  });
}
// The tab's script found these pictures to be ordinary ones: one rule each lets Chrome ask for them. An address the
// rules cannot take is left out of the answer, and stays stopped.
function gmailBlockAllow(msg) {
  const urls = cleanProxied(msg.urls);
  return blockSerial(async () => {
    const now = await blockState();
    if (!now.on) return { on: false, pausedUntil: 0, allowed: [] };
    let allowed = urls;
    const { add, remove } = planAllow(await dnr.getSessionRules(), urls, { anyway: msg.anyway === true });
    if (add.length || remove.length) {
      try { await dnr.updateSessionRules({ removeRuleIds: remove, addRules: add }); }
      catch {
        const bad = new Set();
        if (remove.length) await dnr.updateSessionRules({ removeRuleIds: remove }).catch(() => {});
        for (const rule of add) await dnr.updateSessionRules({ addRules: [rule] }).catch(() => bad.add(rule.condition.urlFilter.slice(1, -1)));
        allowed = urls.filter(u => !bad.has(u));
      }
    }
    return { on: true, pausedUntil: now.pausedUntil, allowed };
  });
}
// Pause: pictures load as they come, in every Gmail tab, until the time is up (or the owner ends it).
function blockPause(minutes) {
  return blockSerial(async () => {
    if (!(await blockState()).on) return { on: false, pausedUntil: 0 };
    const st = await blockGet(), pausedUntil = minutes ? Date.now() + minutes * 60_000 : 0;
    await chrome.storage.session.set({ [BLOCK_STATE]: { ...st, pausedUntil } });
    if (pausedUntil) await chrome.alarms.create(BLOCK_RESUME, { when: pausedUntil }); else await chrome.alarms.clear(BLOCK_RESUME).catch(() => {});
    const now = await blockApply();
    await blockTell({ type: 'pocketGmailBlock', pausedUntil: now.pausedUntil });
    return { on: now.on, pausedUntil: now.pausedUntil };
  });
}
const gmailBlockPause = msg => blockPause(cleanPause(msg.minutes));

// ---- Track emails I send (0.10.0) ----
// Off until the owner turns it on in Options (Gmail's site, and Chrome's notifications). On means gmail-track.js is
// registered to run in Gmail. It puts a tracking picture, addressed to the owner's Pocket, into an email as it is sent,
// and tells this worker the email's token, subject and recipients, which go to Pocket (never the text of the email).
// Pocket counts a recipient's opens; this worker hears of them on its long poll and shows a notification.
const TRACK_BASE = 'pocketGmailTrackBase';   // local: where Pocket's tracking pictures live, as Pocket last said
const TRACK_TABS = 'pocketGmailTrackTabs';   // session: { tabs: [ids whose script said hello], failed: [ids whose script stopped] }
const TRACK_NOTES = 'pocketGmailTrackNotes'; // session: { shown: { email id: when }, go: { notification id: address } }
const trackWanted = async () => (await chrome.storage.local.get(TRACK_KEY).catch(() => ({})))[TRACK_KEY] === true;
const notifyAllowed = () => chrome.permissions.contains({ permissions: ['notifications'] }).catch(() => false);
const trackBaseKept = async () => cleanTrackBase((await chrome.storage.local.get(TRACK_BASE).catch(() => ({})))[TRACK_BASE]);
async function trackState() {
  const [wanted, allowed, here, blocked, notify] = await Promise.all([trackWanted(), gmailAllowed(), registered(TRACK_SCRIPT), gmailBlocked(), notifyAllowed()]);
  return { on: wanted && allowed && here && !blocked, wanted, notify, pocket: trackSeen.last };
}
// For the blocker: the start of the owner's own tracking pictures' addresses, which it holds without calling them a tracker.
const trackOwn = async () => { const base = (await trackState()).on ? await trackBaseKept() : ''; return base ? base + '/o/' : ''; };
// Gmail's own page never asks Pocket for one of these pictures (the email being written, a sent one before Google's
// proxy has it): the rule follows the address Pocket named, and goes when tracking is off.
async function trackRuleSync(base) {
  const have = (await dnr.getDynamicRules().catch(() => [])).find(r => r.id === TRACK_RULE);
  const want = base ? trackRule(base) : null;
  if (JSON.stringify(have?.condition || null) === JSON.stringify(want?.condition || null)) return;
  await dnr.updateDynamicRules({ removeRuleIds: have ? [TRACK_RULE] : [], addRules: want ? [want] : [] }).catch(() => {});
}
async function trackTell(msg) {
  for (const t of await gmailTabs()) await chrome.tabs.sendMessage(t.id, msg, { frameId: 0 }).catch(() => {});
}
async function trackSync({ inject = false } = {}) {
  const want = await trackWanted() && await gmailAllowed() && !(await gmailBlocked());
  const have = await registered(TRACK_SCRIPT);
  if (want && !have) {
    await chrome.scripting.registerContentScripts([{ id: TRACK_SCRIPT, matches: [GMAIL_PATTERN], js: TRACK_FILES, runAt: 'document_idle', persistAcrossSessions: true }]);
    inject = true;
  }
  if (!want) {
    if (have) { await chrome.scripting.unregisterContentScripts({ ids: [TRACK_SCRIPT] }).catch(() => {}); await trackTell({ type: 'pocketGmailTrackOff' }); }
    await chrome.storage.session.remove(TRACK_TABS).catch(() => {});
    trackPut.clear();
    await trackRuleSync('');
    return;
  }
  await trackRuleSync(await trackBaseKept());
  if (inject) for (const t of await gmailTabs()) {
    if (Date.now() - (trackPut.get(t.id) || 0) < PUT_GAP) continue;
    trackPut.set(t.id, Date.now());
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: TRACK_FILES }).catch(() => {});
  }
}
// What Pocket says of this mailbox's tracked emails. Asked at most every few seconds per mailbox.
const trackSeen = new Map(); // mailbox -> { at, value }
trackSeen.last = 'unknown';  // for Options: on, off, no_address or unknown
async function trackStatus(account, { fresh = false } = {}) {
  const none = { on: false, why: 'off', base: '', threads: {} };
  if (!(await trackState()).on) return none;
  const pocket = await getPocket();
  if (!pocket || !(await hasAccess(pocket))) return { ...none, why: 'not_connected' };
  const had = trackSeen.get(account), now = Date.now();
  if (!fresh && had && now - had.at < GMAIL_STATUS_MS) return had.value;
  const res = await call(pocket, '/api/bridge/track-status' + (account ? '?account=' + encodeURIComponent(account) : '')).catch(() => null);
  if (!res?.ok || !res.data) return had?.value || { ...none, why: 'unknown' };
  const value = cleanTrackStatus(res.data);
  trackSeen.last = value.on ? 'on' : value.why;
  if (trackSeen.size > 8) trackSeen.clear();
  trackSeen.set(account, { at: now, value });
  if (value.on && value.base !== await trackBaseKept()) { await chrome.storage.local.set({ [TRACK_BASE]: value.base }); await trackRuleSync(value.base); }
  // The first look after tracking was turned on: opens counted before now are not news to this browser.
  const seq = Number.isInteger(res.data.seq) && res.data.seq >= 0 ? res.data.seq : null;
  if (seq !== null && !Number.isInteger((await chrome.storage.local.get(TRACK_SEQ).catch(() => ({})))[TRACK_SEQ])) await chrome.storage.local.set({ [TRACK_SEQ]: seq });
  return value;
}
async function trackTabsGet() {
  const s = (await chrome.storage.session.get(TRACK_TABS).catch(() => ({})))[TRACK_TABS] || {};
  return { tabs: [].concat(s.tabs || []).filter(Number.isInteger), failed: [].concat(s.failed || []).filter(Number.isInteger) };
}
let trackLane = Promise.resolve();
const trackSerial = fn => { const run = trackLane.then(fn, fn); trackLane = run.catch(() => {}); return run; };
const trackMark = (tabId, how) => trackSerial(async () => {
  const st = await trackTabsGet(), drop = l => l.filter(id => id !== tabId);
  const next = { tabs: how === 'hello' ? [...drop(st.tabs), tabId].slice(-200) : drop(st.tabs), failed: how === 'bye' ? [...drop(st.failed), tabId].slice(-50) : drop(st.failed) };
  await chrome.storage.session.set({ [TRACK_TABS]: next });
});
// A Gmail tab's script is running: is tracking on, and where do the pictures live?
async function gmailTrackHello(msg, sender) {
  const value = await trackStatus(cleanAccount(msg.account), { fresh: msg.fresh === true });
  if (Number.isInteger(sender?.tab?.id) && msg.first === true) await trackMark(sender.tab.id, 'hello');
  return { ...value, ready: (await trackState()).on };
}
async function gmailTrackBye(msg, sender) {
  if (Number.isInteger(sender?.tab?.id)) await trackMark(sender.tab.id, 'bye');
}
// As the blocker does: a Gmail tab the script is not running in (a tab open across an update) gets it put in.
const trackPut = new Map();
async function trackEnsure(only = null) {
  if (!(await trackState()).on) return 0;
  const st = await trackTabsGet();
  let put = 0;
  for (const t of await gmailTabs()) {
    if ((only !== null && t.id !== only) || t.status !== 'complete' || st.tabs.includes(t.id) || st.failed.includes(t.id)) continue;
    if (Date.now() - (trackPut.get(t.id) || 0) < PUT_GAP) continue;
    trackPut.set(t.id, Date.now());
    if (trackPut.size > 200) trackPut.delete(trackPut.keys().next().value);
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: TRACK_FILES }).then(() => { put++; }, () => {});
  }
  return put;
}
// An email was sent with a tracking picture in it (or its send was undone). Kept until Pocket has been told: a send must
// not go untold because Pocket was restarting at that moment.
async function gmailTrack(msg) {
  const token = cleanToken(msg.token), state = ['sent', 'unsent', 'draft'].includes(msg.state) ? msg.state : '';
  if (!token || !state || !(await trackState()).on) return { ok: false };
  const thread = typeof msg.thread === 'string' && THREAD_RE.test(msg.thread) ? msg.thread : '', account = cleanAccount(msg.account);
  const item = { token, state, subject: cleanSubject(msg.subject), to: cleanRecipients(msg.to), ...(thread ? { thread } : {}), ...(account ? { account } : {}), at: Date.now() };
  await trackSerial(async () => {
    const q = await trackQueue();
    await chrome.storage.local.set({ [TRACK_QUEUE]: [...q.filter(i => i.token !== token), item].slice(-TRACK_QUEUE_MAX) });
  });
  trackFlush().catch(() => {});
  return { ok: true };
}
async function trackQueue() {
  const q = (await chrome.storage.local.get(TRACK_QUEUE).catch(() => ({})))[TRACK_QUEUE];
  return (Array.isArray(q) ? q : []).filter(i => i && cleanToken(i.token) && Date.now() - Number(i.at) < TRACK_QUEUE_AGE);
}
let trackFlushing = false;
async function trackFlush() {
  if (trackFlushing) return;
  trackFlushing = true;
  try {
    const pocket = await getPocket();
    if (!pocket || !(await hasAccess(pocket))) return;
    // The queue is read again after each one: a send that was undone while its "sent" was on the way is told next.
    for (let i = 0; i < TRACK_QUEUE_MAX * 2; i++) {
      const item = (await trackQueue())[0];
      if (!item) break;
      const { at, ...body } = item;
      const res = await call(pocket, '/api/bridge/track', { method: 'POST', body });
      // Told, or refused for good (tracking is off in Pocket, the email is not one it will take): no longer kept.
      if (!res.ok && !['refused', 'too_big'].includes(res.reason)) break;
      await trackSerial(async () => {
        const q = await trackQueue();
        await chrome.storage.local.set({ [TRACK_QUEUE]: q.filter(i => !(i.token === item.token && i.at === at)) });
      });
      if (res.ok) for (const k of trackSeen.keys()) trackSeen.delete(k);
    }
  } finally { trackFlushing = false; }
}
// The owner's own Gmail is showing these tracking pictures: an open Pocket counted in the last moments was the owner's.
async function gmailTrackSeen(msg) {
  const tokens = cleanTokens(msg.tokens);
  if (!tokens.length || !(await trackState()).on) return { ok: false };
  const pocket = await getPocket();
  if (!pocket || !(await hasAccess(pocket))) return { ok: false };
  const thread = typeof msg.thread === 'string' && THREAD_RE.test(msg.thread) ? msg.thread : '', account = cleanAccount(msg.account);
  const res = await call(pocket, '/api/bridge/track-seen', { method: 'POST', body: { tokens, ...(thread ? { thread } : {}), ...(account ? { account } : {}) } });
  return { ok: res.ok === true };
}
// Pocket's poll answer carries the number of the newest open it counted. Past this browser's own number: read what is
// new, show a notification for each (the same email at most once in ten minutes), and tell the open Gmail tabs.
let trackReading = false;
async function trackNews(pocket, seq) {
  if (!Number.isInteger(seq) || seq < 0 || trackReading || !(await trackState()).on) return;
  trackReading = true;
  try {
    const had = (await chrome.storage.local.get(TRACK_SEQ).catch(() => ({})))[TRACK_SEQ];
    if (!Number.isInteger(had) || had > seq) { await chrome.storage.local.set({ [TRACK_SEQ]: seq }); return; } // the first look, or Pocket's count began again
    if (had === seq) return;
    const res = await call(pocket, '/api/bridge/track-events?after=' + had);
    if (!res.ok || !Array.isArray(res.data?.events)) return;
    const events = res.data.events.filter(e => e && Number.isInteger(e.seq) && e.seq > had).slice(0, 50);
    const upTo = events.length ? Math.max(...events.map(e => e.seq)) : (Number.isInteger(res.data.seq) ? res.data.seq : seq);
    await chrome.storage.local.set({ [TRACK_SEQ]: upTo });
    for (const e of events) await trackNotify(e).catch(() => {});
    if (events.length) { trackSeen.clear(); await trackTell({ type: 'pocketGmailTrackNews' }); }
  } finally { trackReading = false; }
}
async function trackNotify(e) {
  if (!chrome.notifications || !(await notifyAllowed())) return;
  const kept = (await chrome.storage.session.get(TRACK_NOTES).catch(() => ({})))[TRACK_NOTES] || {}, now = Date.now();
  const shown = Object.fromEntries(Object.entries(kept.shown || {}).filter(([, at]) => now - at < TRACK_NOTE_GAP));
  const key = String(e.id || '').slice(0, 64);
  if (key && shown[key]) return;
  const id = 'pocket-open-' + e.seq, words = openWords(e);
  const go = Object.fromEntries(Object.entries({ ...(kept.go || {}), [id]: openTarget(e) }).slice(-30));
  if (key) shown[key] = now;
  await chrome.storage.session.set({ [TRACK_NOTES]: { shown, go } });
  await chrome.notifications.create(id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title: words.title, message: words.message, contextMessage: words.context, priority: 1 });
}
// A click on a notification opens that email in Gmail. Chrome gives this worker its notifications only once the owner
// allowed them, so the listener is put in at every start and again when that is allowed.
let trackListening = false;
function trackListen() {
  if (trackListening || !chrome.notifications?.onClicked) return;
  trackListening = true;
  chrome.notifications.onClicked.addListener(async id => {
    if (!String(id).startsWith('pocket-open-')) return;
    const kept = (await chrome.storage.session.get(TRACK_NOTES).catch(() => ({})))[TRACK_NOTES] || {}, url = kept.go?.[id];
    chrome.notifications.clear(id);
    if (typeof url === 'string' && url.startsWith('https://mail.google.com/')) {
      const tab = await chrome.tabs.create({ url }).catch(() => null);
      if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
  });
}
async function gmailTrackOn() {
  if (await gmailBlocked()) throw new Error('mail.google.com is on your blocked sites. Take it off that list first.');
  if (!(await gmailAllowed())) throw new Error('Chrome did not allow Gmail\'s site.');
  await chrome.storage.local.set({ [TRACK_KEY]: true });
  await chrome.storage.local.remove(TRACK_SEQ).catch(() => {}); // opens counted before now are not news
  await forgetGrant(GMAIL_PATTERN).catch(() => {});
  trackListen();
  const st = await gmailSync({ injectTrack: true });
  await trackStatus('', { fresh: true }).catch(() => {});
  return { ...st, track: await trackState() };
}
async function gmailTrackOff() {
  await chrome.storage.local.set({ [TRACK_KEY]: false });
  await gmailSync();
  await gmailSiteBack();
  return gmailState();
}

// What Gmail's page may ask of this worker, and nothing else: a web page's content script is not one of the extension's
// own pages, and takes back no control, allows nothing and reads no status.
const fromPage = { gmailSend, gmailOpen, gmailStatus, gmailMute, gmailBlockHello, gmailBlockBye, gmailBlockAllow, gmailBlockPause, gmailTrackHello, gmailTrackBye, gmailTrack, gmailTrackSeen };

// ---- messages from the extension's own pages ----
const handlers = {
  gmailState: () => gmailState(),
  gmailOn: () => gmailOn(),
  gmailOff: () => gmailOff(),
  gmailBlockOn: () => gmailBlockOn(),
  gmailBlockOff: () => gmailBlockOff(),
  gmailTrackOn: () => gmailTrackOn(),
  gmailTrackOff: () => gmailTrackOff(),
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
  takeAll: () => takeAllBack(),
  clearMoved: async msg => { const m = await sessionGet(MOVED_KEY); delete m[msg.tabId]; await sessionSet(MOVED_KEY, m); },
  // A popup send whose page did not all go says so on the badge: the popup closes as Pocket comes forward.
  flash: msg => flash(sendFlash({ ok: true, missed: [].concat(msg.missed || []).filter(k => k === 'text' || k === 'shot'), data: { title: String(msg.title || '').slice(0, 120) } }, msg.kind)),
};
const ownPage = sender => String(sender?.url || '').startsWith(chrome.runtime.getURL('')) || (!sender?.tab && !sender?.url);
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const act = ownPage(sender) ? handlers[msg?.type] : fromGmail(sender) ? fromPage[msg?.type] : null;
  if (!act) return false;
  if (msg.type === 'gmailStatus' && Number.isInteger(sender?.tab?.id)) { blockEnsure(sender.tab.id).catch(() => {}); trackEnsure(sender.tab.id).catch(() => {}); } // Pocket in Gmail's script is running there: the blocker's should be too
  Promise.resolve().then(() => act(msg, sender)).then(v => sendResponse({ ok: true, value: v ?? null }), e => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});

// ---- events ----

chrome.runtime.onInstalled.addListener(() => { carryLists(); setup(); gmailPut.clear(); blockPut.clear(); trackPut.clear(); Promise.all([blockReset(), chrome.storage.session.remove(TRACK_TABS).catch(() => {})]).then(() => gmailSync({ inject: true, injectBlock: true, injectTrack: true })).catch(() => {}); });
chrome.commands?.onCommand?.addListener((cmd, tab) => {
  if (cmd === 'take-back') takeAllBack().catch(() => {});
  if (cmd === 'attach-screenshot') attachShot(tab).catch(() => {});
  // 0.7.0: in a Gmail tab with the button on, gmail.js answers; anywhere else nobody does, and nothing happens.
  if (cmd === 'add-to-inbox' && tab?.id != null) chrome.tabs.sendMessage(tab.id, { type: 'pocketGmailSend' }, { frameId: 0 }).catch(() => {});
});
// Tab ids don't survive a browser restart: everything lent before it ends, with its permission.
chrome.runtime.onStartup.addListener(async () => {
  await newBoot();
  await dropAll('restart');
  await chrome.storage.session.remove(MARKED_KEY).catch(() => {});
  await serial(sweepGrants).catch(() => {});
  setup();
});
// Chrome's prompt was allowed: the popup that asked may have closed under it, so the worker finishes the allow. A grant
// nothing is waiting for any more (the click expired, the browser was disconnected meanwhile) goes back in the sweep.
chrome.permissions.onAdded.addListener(perms => {
  for (const pattern of perms.origins || []) fresh.set(pattern, Date.now());
  trackListen();
  pollLoop(); // this Pocket's site may be back (Options: all sites turned off, then reconnected)
  finishAllowing(async p => (p.pattern === ALL ? holdsAll() : p.pattern && (perms.origins || []).includes(p.pattern)) || (p.kind === 'list' && (perms.permissions || []).includes('tabs')))
    .catch(() => {}).then(() => serial(sweepGrants)).catch(() => {});
});
// The owner took a site's access back in chrome://extensions: whatever used it ends.
chrome.permissions.onRemoved.addListener(async perms => {
  gmailSync().catch(() => {}); // Gmail's site was taken back: the button's script goes with it
  const all = await holdsAll();
  for (const a of Object.values(await getAttaches())) {
    if (isWide(a) ? !all : (perms.origins || []).includes(a.pattern) && !(await chrome.permissions.contains({ origins: [a.pattern] }).catch(() => false))) await dropAttach(a.id, { reason: 'blocked' });
  }
});
// The agent browser's window was closed by hand: its session is over.
chrome.windows?.onRemoved?.addListener(async windowId => {
  for (const a of await wideAttaches()) if (a.mode === 'agent' && a.windowId === windowId) await dropAttach(a.id, { reason: 'closed' });
});
// A new tab in the agent browser's window carries its mark.
chrome.tabs.onCreated?.addListener(async tab => {
  blockChild(tab).catch(() => {});
  if ((await wideAttaches()).some(a => a.mode === 'agent' && a.windowId === tab.windowId)) await markTab(tab.id);
});
chrome.tabs.onRemoved.addListener(async tabId => {
  const a = await attachOfTab(tabId);
  if (a) await dropAttach(a.id, { reason: 'closed' });
  const pocket = await getPocket();
  for (const r of Object.values(await sessionGet(ASKS_KEY))) if (r.tabId === tabId) { if (pocket) await reportAsk(pocket, r.id, 'declined'); await dropAsk(r.id); }
  const m = await sessionGet(MOVED_KEY); if (m[tabId]) { delete m[tabId]; await sessionSet(MOVED_KEY, m); }
  await unmarkTab(tabId);
  await blockDrop(tabId).catch(() => {});
  await blockForget(tabId).catch(() => {});
  blockPut.delete(tabId);
  await trackMark(tabId, 'gone').catch(() => {});
  trackPut.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url || info.status === 'loading') checkTab(tabId); });
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') { blockForget(tabId).catch(() => {}); trackMark(tabId, 'gone').catch(() => {}); }
  if (info.status === 'complete') { blockEnsure(tabId).catch(() => {}); trackEnsure(tabId).catch(() => {}); }
});
// Opening another conversation in Pocket ends the choice made in the popup: Attach and Give control follow the one you
// are looking at. (Pocket's own tabs are the only ones whose address Chrome reports here without the tab list.)
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url) return;
  const pocket = await getPocket(), chosen = pocket && await getTarget();
  const shown = chosen && chatIdOf(info.url, pocket.base);
  if (shown && shown !== chosen.session) await chrome.storage.session.remove(TARGET_KEY).catch(() => {});
});
chrome.alarms.onAlarm.addListener(async alarm => {
  pollLoop();
  blockEnsure().catch(() => {});
  trackEnsure().catch(() => {});
  trackFlush().catch(() => {});
  if (alarm.name === REFRESH) await refresh();
  if (alarm.name === FLASH_END) { await chrome.storage.session.remove(FLASH_KEY).catch(() => {}); await paint(); }
  if (alarm.name === BLOCK_RESUME) await blockPause(0).catch(() => {}); // the pause is over
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && NEVER_KEY in changes) gmailSync().catch(() => {}); // Gmail put on, or taken off, the blocked sites
  if (area === 'local' && KEY in changes) return void setup();
  if (area !== 'session' || !(CACHE_KEY in changes)) return;
  // A page read the status (the popup, Options): draw it. Dropped (a send, a new pairing): read it again.
  if (changes[CACHE_KEY].newValue) paint(); else refresh();
});

// Every time Chrome starts this worker: back on the long poll while paired, and Gmail's script registered if it should be.
pollLoop();
trackListen();
gmailSync().catch(() => {}).then(() => blockEnsure()).catch(() => {}).then(() => trackEnsure()).catch(() => {});
trackFlush().catch(() => {});
