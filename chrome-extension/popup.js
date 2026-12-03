// The toolbar popup: Pocket's status; what Pocket controls in this Chrome, what a conversation asks for and what it can be
// given control of (a tab, all of Chrome, an agent browser); Attach this page (a one-time copy into a conversation's
// message box, or a new conversation or task); and Add a task. Control and Attach go to one conversation, named in the
// popup: the one open in Pocket, or one chosen from the list (0.5.0). Every link into Pocket, and every start card, opens
// where Pocket already is (the installed app's window first). The popup reads the status fresh each time it opens; the badge follows on its own
// (background.js draws it from the copy this read leaves in session storage).
import { getPocket, getInclude, setInclude, fetchStatus, peekStatus, sendToPocket, attachToConversation, targetConversation, noControlOf, setTarget, recentConversations, olderThan, LIST_SINCE, openInPocket, statusModel, noteAsTask, pageOf, pocketUrl, problemText, call } from './lib/pocket.js';
import { ATTACH_KEY, ASKS_KEY, MOVED_KEY, TAB_NOTE_KEY, BLOCK_WORDS, LOOK_WORDS, HELD_NOTE, ALL, hostOf, sitePattern, blockedFor, onSiteList, attachOfTab, wideAttaches, getNever, getLook, sessionGet } from './lib/tabs.js';
import { capturePage, pageWith, shootTab, missedAfter, missedNote } from './lib/capture.js';
import { el, icon } from './lib/dom.js';

const $ = sel => document.querySelector(sel);
const DRAFTS = 'pocketDrafts'; // what you typed, kept in session storage (memory only) while the popup is closed
// chat: the conversation Attach and Give control go to, { session, title, tabId?, windowId? } (the tab, when a Pocket tab
// here shows it); null when there is none yet; undefined not looked yet, or Pocket could not say.
const S = { pocket: null, tab: null, page: null, result: undefined, chat: undefined };
// The list to choose a conversation from: open (showing), list (undefined not asked yet, null asking, else the rows),
// error (why Pocket did not give it).
const P = { open: false, list: undefined, error: '', old: false };

// ---- going to Pocket ----

// Open a place in Pocket where Pocket already is (taken to that place; Pocket's home only brings it forward);
// Ctrl-click and middle-click keep the link's own behaviour and open a new tab.
async function goPocket(e, path = '/') {
  if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button)) return;
  e?.preventDefault();
  if (!S.pocket) return openOptions();
  await openInPocket(S.pocket.base, pocketUrl(S.pocket.base, path), { stay: path === '/' });
  window.close();
}
const link = (path, cls, ...kids) => el('a', { class: cls, href: pocketUrl(S.pocket.base, path), onclick: e => goPocket(e, path) }, ...kids);
function openOptions() { chrome.runtime.openOptionsPage(); window.close(); }

// ---- status ----

function problemBlock({ title, text, idle = false, acts = [] }) {
  return el('div', { class: 'problem' + (idle ? ' idle' : '') },
    el('h2', {}, el('span', { class: 'mark', 'aria-hidden': 'true' }), title),
    text && el('p', {}, text),
    acts.length && el('div', { class: 'acts' }, ...acts));
}

function renderStatus() {
  const box = $('#status');
  const r = S.result;
  box.className = 'block status';
  if (r === undefined) return box.replaceChildren(el('p', { class: 'checking' }, 'Checking Pocket…'));
  if (r === null) {
    return box.replaceChildren(problemBlock({ idle: true, title: 'Not connected',
      text: 'Connect this browser to your Pocket Code to see what is waiting, attach pages and give conversations control of Chrome.',
      acts: [el('button', { class: 'primary', type: 'button', id: 'connect', onclick: openOptions }, 'Connect to Pocket')] }));
  }
  if (!r.ok) {
    const again = el('button', { class: 'chip', type: 'button', onclick: () => load({ quiet: true }) }, 'Try again');
    const options = (primary = false) => el('button', { class: primary ? 'primary' : 'chip', type: 'button', onclick: openOptions }, primary ? 'Open Options' : 'Options');
    const acts = {
      signin: [link('/', 'primary', 'Open Pocket to sign in')],
      unpaired: [options(true)],
      access: [options(true)],
      off: [link('/', 'chip', 'Open Pocket'), again],
    }[r.reason] || [again, options()];
    // The heading names the problem; the line under it says what to do about it.
    const text = {
      signin: 'Pocket sits behind a sign-in page and this browser is signed out of it. Sign in, then open this again.',
      unpaired: 'It was disconnected in Pocket, or the token was replaced. Connect it again in Pocket, then paste the new token in Options.',
    }[r.reason] || r.message;
    return box.replaceChildren(problemBlock({ title: problemText(r.reason), text, acts }));
  }
  const model = statusModel(r);
  box.classList.add(model.tone);
  const rows = [];
  for (const it of model.items) {
    if (it.paused) {
      rows.push(el('li', {}, link('/', 'paused-strip', icon('pause'), el('span', { class: 'label' }, 'Pocket is paused'), icon('chevron'))));
      continue;
    }
    rows.push(el('li', {}, link(it.path, 'row' + (it.strong ? ' strong' : ''),
      el('span', { class: 'mark', 'aria-hidden': 'true' }), el('span', { class: 'label' }, it.text), icon('chevron'))));
    if (it.list?.length) {
      rows.push(el('li', {}, el('ul', { class: 'sub', 'aria-label': 'Waiting for you' },
        ...it.list.map(w => el('li', {}, link(w.path, 'row', el('span', { class: 'label', title: w.title }, w.title)))))));
    }
  }
  box.replaceChildren(el('ul', {}, ...rows));
}

// ---- Attach this page ----

function renderSend() {
  const b = blockOf();
  const ok = Boolean(S.result?.ok) && b !== 'never' && b !== 'own';
  $('#send').hidden = !ok;
  $('#note').hidden = !S.result?.ok;
  if (!ok) return;
  const page = S.page, other = !$('#send-form').hidden; // other: the note for a new conversation or task is open instead
  $('#send-toggle').hidden = !page;
  $('#include-row').hidden = !page;
  if (!page) {
    $('#page-title').textContent = 'This page can’t be attached';
    $('#page-host').textContent = 'Only web pages (http or https) can be attached.';
    $('#send-form').hidden = true;
    $('#attach').hidden = $('#attach-none').hidden = true;
    return;
  }
  $('#page-title').textContent = page.title || page.url;
  $('#page-title').title = page.title || '';
  $('#page-host').textContent = new URL(page.url).host;
  // Not looked yet: neither, so nothing jumps when the answer comes.
  $('#attach').hidden = !S.chat || other;
  $('#attach-none').hidden = S.chat !== null || other;
  if (S.chat) $('#attach-title').textContent = 'to ' + S.chat.title;
  // One filled button in the popup: while a conversation is asking, its answer is the one.
  $('#attach-add').className = $('#ask').hidden ? 'primary' : 'chip';
}

// The conversation Attach and Give control go to: the one open in Pocket or the one chosen here, whichever was used
// last, with its title from Pocket. Pocket not knowing it (404) is the same as none; any other trouble leaves it
// unknown (the status above says what is wrong). With none, the list to choose from is fetched.
async function lookChat() {
  S.chat = await targetConversation(S.pocket.base);
  if (S.chat === null) await loadList();
}

// ---- choosing the conversation ----
async function loadList() {
  P.list = null; P.error = ''; P.old = false;
  renderChrome();
  const res = await recentConversations();
  P.list = res.ok && Array.isArray(res.data.conversations) ? res.data.conversations.filter(c => c && typeof c.session === 'string').slice(0, 6) : [];
  // An older Pocket has no list to give: said plainly, since trying again will not help.
  const version = S.result?.data?.version;
  P.old = !res.ok && olderThan(version, LIST_SINCE);
  P.error = res.ok ? '' : P.old ? `This Pocket Code is ${version}, and choosing a conversation here needs ${LIST_SINCE.replace(/\.0$/, '')} or later. Open a conversation in Pocket, and Attach and Give control go to that one.` : res.message;
}
async function openList() {
  P.open = true;
  await loadList();
  renderChrome();
  $('#for .pick button')?.focus();
}
function closeList() { P.open = false; renderChrome(); $('#pick-change')?.focus(); }
// Choosing sends nothing to the conversation: it only names where the next Attach or Give control goes.
async function choose(c) {
  const title = String(c.title || 'Untitled conversation');
  await setTarget({ session: c.session, title });
  P.open = false;
  S.chat = { session: c.session, title, ...noControlOf(c) };
  renderChrome(); renderSend();
  $('#pick-change')?.focus();
  await lookChat(); // the Pocket tab that shows it, when one does
  renderChrome(); renderSend();
}

function toggleSend(open = $('#send-form').hidden) {
  $('#send-form').hidden = !open;
  $('#send-toggle').setAttribute('aria-expanded', String(open));
  $('#send-toggle').textContent = open ? 'Cancel' : 'Or start a new conversation or task with it';
  renderSend();
  if (open) { $('#send-state').textContent = ''; $('#send-note').focus(); }
}

const say = (node, cls, ...kids) => { node.className = 'line-state' + (cls ? ' ' + cls : ''); node.replaceChildren(...kids); };
const added = (note = '') => [`Added to your Pocket tasks. ${note ? note + ' ' : ''}`, link('/#/tasks', '', 'Open Tasks')];

// Everything in Attach this page waits while one is going, the checkbox included.
const busy = on => $('#send').querySelectorAll('button, input').forEach(c => (c.disabled = on));

// The page, read for sending: its text and screenshot when the checkbox is ticked. `then` is what the line says
// once the reading is done.
async function readForSend(state, then) {
  const include = $('#include').checked;
  say(state, '', include ? 'Reading the page…' : then);
  const captured = await capturePage(S.tab, { include, page: { title: S.page.title, url: S.page.url } });
  if (include && !(await samePage())) return pageChanged(state);
  if (include) say(state, '', then);
  return captured;
}
// What was read or pictured is of the page the popup opened on: a tab that went elsewhere meanwhile is not sent under
// that page's title and address.
async function samePage() {
  const now = await chrome.tabs.get(S.tab.id).catch(() => null);
  return Boolean(now?.active && now.url === S.page.url);
}
function pageChanged(state) {
  busy(false);
  say(state, 'err', 'The page changed while it was read, so nothing went. Open this popup again on the page you want.');
  return null;
}

// The popup closes as Pocket comes forward, so what did not go is said on the badge.
const flashMissed = (kind, missed, title = '') => (missed.length ? chrome.runtime.sendMessage({ type: 'flash', kind, missed, title }).catch(() => {}) : null);

async function sendPage(e) {
  e.preventDefault();
  const kind = e.submitter?.value === 'task' ? 'task' : 'start';
  const state = $('#send-state');
  busy(true);
  const captured = await readForSend(state, 'Adding to Pocket…');
  if (!captured) return;
  const res = await sendToPocket({ kind, note: $('#send-note').value.trim(), page: captured.page });
  busy(false);
  if (!res.ok) return say(state, 'err', res.message);
  const missed = missedAfter(captured.missed, captured.page, res);
  await saveDraft({ send: '' });
  if (kind === 'start') {
    // Nothing runs until you tap Start: the card opens where Pocket is open, else beside the page.
    await flashMissed(kind, missed);
    await openInPocket(S.pocket.base, res.url, { beside: S.tab });
    return window.close();
  }
  $('#send-note').value = '';
  toggleSend(false);
  say(state, 'ok', ...added(missedNote(missed)));
}

// ---- Attach ----
// The page goes into that conversation's message box in Pocket, as files; you press send there. Attach follows the
// checkbox; Screenshot only is the page's title, address and a picture of what you can see of it. When a Pocket tab here
// shows the conversation it is brought forward as it is (its address is not touched); otherwise the popup stays and says
// where it went.
async function attachPage(shotOnly = false) {
  const chat = S.chat, state = $('#send-state');
  if (!chat) return;
  busy(true);
  let captured;
  if (shotOnly) {
    say(state, '', 'Taking the screenshot…');
    captured = pageWith({ title: S.page.title, url: S.page.url }, { include: true, read: { text: '', cut: false }, shot: await shootTab(S.tab.windowId) });
    if (!captured.page.shot) { busy(false); return say(state, 'err', 'Chrome could not take a screenshot of this page.'); }
    if (!(await samePage())) return pageChanged(state);
    say(state, '', 'Attaching…');
  } else captured = await readForSend(state, 'Attaching…');
  if (!captured) return;
  const res = await attachToConversation(chat.session, captured.page);
  busy(false);
  if (!res.ok) return say(state, 'err', res.message);
  await setTarget(chat);
  const missed = missedAfter(captured.missed, captured.page, res);
  if (!Number.isInteger(chat.tabId)) {
    const note = missedNote(missed);
    return say(state, 'ok', `Attached to ${chat.title}. It is in the message box, unsent. ${note ? note + ' ' : ''}`, link('/#/chat/' + chat.session, '', 'Open it'));
  }
  await flashMissed('attach', missed, chat.title);
  try {
    await chrome.tabs.update(chat.tabId, { active: true });
    await chrome.windows.update(chat.windowId, { focused: true }).catch(() => {});
  } catch {
    // The tab was closed meanwhile: the page is in the conversation all the same.
    await openInPocket(S.pocket.base, res.url);
  }
  window.close();
}


// ---- Control of Chrome: a tab (0.3.0), all of Chrome and the agent browser (0.4.0) ----
// Three blocks, in the order the owner needs them:
//   #live  what Pocket controls now (all of Chrome, an agent browser, this tab), each with the way to end it and the last
//          things it did there. A tab that left its site ("Stopped") sits here too.
//   #ask   a conversation asking for something, and the click that is waiting on Chrome's prompt.
//   #for   the conversation Attach and Give control go to, or the list to choose it from. Attach this page sits under it.
//   #lend  what that conversation can be given control of: this tab, all of Chrome, an agent browser.
// Allowing asks Chrome (for this tab's site, for `tabs`, or for all sites) as the very first thing the click does; Chrome
// may close this popup while its prompt shows, so the worker is told first and finishes it.
const T = { attach: null, detail: null, ask: null, moved: null, note: null, never: [], waiting: false };
// On every tab: list, the wide attaches, each with what Pocket says of it (detail); ask, a conversation asking for one;
// look, the look-only list; incognito, may this extension use private windows; all, does Chrome hold all sites for it.
const W = { list: [], ask: null, look: [], incognito: false, all: false };
const isWideKind = kind => kind === 'chrome' || kind === 'agent';

async function lookTab() {
  const id = S.tab?.id;
  T.attach = Number.isInteger(id) ? await attachOfTab(id) : null;
  const asks = Object.values(await sessionGet(ASKS_KEY)).sort((a, b) => b.at - a.at);
  T.ask = asks.find(r => r.tabId === id) || asks.find(r => r.kind === 'list') || null;
  W.ask = asks.find(r => isWideKind(r.kind)) || null;
  W.look = await getLook();
  W.incognito = await Promise.resolve(chrome.extension?.isAllowedIncognitoAccess?.()).then(Boolean, () => false);
  W.all = await Promise.resolve(chrome.permissions.contains({ origins: [ALL] })).then(Boolean, () => false);
  W.list = await Promise.all((await wideAttaches()).sort((a, b) => a.since - b.since).map(async a => {
    const res = S.pocket ? await call(S.pocket, '/api/bridge/tab/' + encodeURIComponent(a.id)) : null;
    return { ...a, detail: res?.ok ? res.data : null };
  }));
  T.moved = Number.isInteger(id) ? (await sessionGet(MOVED_KEY))[id] || null : null;
  const note = await sessionGet(TAB_NOTE_KEY);
  T.note = note?.at && Date.now() - note.at < 60_000 && (note.tabId === null || note.tabId === id) ? note : null;
  T.never = await getNever();
  T.detail = null;
  if (T.attach && S.pocket) {
    const res = await call(S.pocket, '/api/bridge/tab/' + encodeURIComponent(T.attach.id));
    T.detail = res.ok ? res.data : null;
  }
  // The worker waits to hear this popup opened for its ask, to tell Pocket the ask is on screen.
  const ids = asks.filter(r => r.tabId === id || r.markTab === id || isWideKind(r.kind)).map(r => r.id);
  if (ids.length) chrome.runtime.sendMessage({ type: 'popupOpened', requestIds: ids }).catch(() => {});
}

const blockOf = () => (S.tab && S.pocket ? blockedFor(S.tab.url, { pocketBase: S.pocket.base, never: T.never }) : 'page');

function allow(kind, extra = {}) {
  const token = crypto.randomUUID();
  const wide = isWideKind(kind), one = !wide && kind !== 'list';
  const pattern = wide ? ALL : one ? sitePattern(S.tab.url) : '';
  // All of Chrome starts on this tab when it can; the agent browser starts in its own window.
  const allowing = { kind, token, tabId: one || (kind === 'chrome' && S.tab && !S.tab.incognito) ? S.tab.id : null, site: one ? hostOf(S.tab.url) : '', pattern, ...extra };
  const noted = chrome.runtime.sendMessage({ type: 'allowing', allowing }).catch(() => {});
  // The first thing the click does: Chrome drops the click's permission to ask after an await.
  const asked = kind === 'list' ? chrome.permissions.request({ permissions: ['tabs'] }) : chrome.permissions.request({ origins: [pattern] });
  T.waiting = { kind, site: allowing.site };
  renderChrome();
  asked.then(async ok => {
    await noted;
    if (!ok) {
      await chrome.runtime.sendMessage({ type: 'declined', requestId: extra.requestId || null }).catch(() => {});
      T.waiting = false; await lookTab();
      T.note = { text: kind === 'list' ? 'Not allowed. Pocket still can’t list your tabs.' : kind === 'copy' ? 'Not allowed in Chrome, so the page was not attached.' : 'Not allowed in Chrome, so Pocket was given no control.', tone: 'err' };
      return renderChrome();
    }
    await chrome.runtime.sendMessage({ type: 'allowed', token }).catch(() => {});
    T.waiting = false; await lookTab(); renderChrome();
  }, async err => {
    T.waiting = false; T.note = { text: 'Chrome could not ask: ' + (err?.message || err), tone: 'err' }; renderChrome();
  });
}

async function notNow(requestId) {
  await chrome.runtime.sendMessage({ type: 'declined', requestId }).catch(() => {});
  await lookTab(); renderChrome();
}
// Take back control of one thing (a tab, all of Chrome, an agent browser), dismiss a tab that stopped, or take back everything.
async function takeBack(a) {
  if (a) await chrome.runtime.sendMessage({ type: 'takeBack', attachId: a.id }).catch(() => {});
  else if (T.moved) await chrome.runtime.sendMessage({ type: 'clearMoved', tabId: S.tab.id }).catch(() => {});
  await lookTab(); renderChrome();
}
async function takeAll() {
  await chrome.runtime.sendMessage({ type: 'takeAll' }).catch(() => {});
  if (T.moved) await chrome.runtime.sendMessage({ type: 'clearMoved', tabId: S.tab.id }).catch(() => {});
  await lookTab(); renderChrome();
}

const whenOf = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const pageLine = () => el('p', { class: 'page-line' }, el('span', { class: 't', title: S.tab?.title || '' }, S.tab?.title || S.page?.url || ''), el('span', { class: 'h' }, hostOf(S.tab?.url || '')));
const head = (title, ...acts) => el('div', { class: 'block-head' }, el('h2', {}, title), ...acts);
const help = (...kids) => el('p', { class: 'help' }, ...kids);
const b = text => el('b', {}, text);
const chip = (text, onclick, props = {}) => el('button', { class: 'chip', type: 'button', onclick, ...props }, text);
const primary = (text, onclick) => el('button', { class: 'primary', type: 'button', onclick }, text);
const optionsLink = text => el('a', { href: '#', onclick: e => { e.preventDefault(); openOptions(); } }, text);
const openChromeSettings = () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }).catch(() => {});
const actions = n => `${n} action${n === 1 ? '' : 's'}`;

// What the popup calls the three things a conversation can control. `go` is also what Pocket tells the owner to click here.
const STOP = 'Take back control';
const THING = {
  use: { name: 'This tab', go: 'Give control of this tab' },
  chrome: { name: 'All of Chrome', ask: 'asks to control all of Chrome', go: 'Give control of all of Chrome', using: 'Controlling all of Chrome',
    what: 'Every tab in your ordinary windows, signed in as you. Never your blocked sites.',
    asked: 'It can read, click and type in every tab of your ordinary windows, and open new ones, until you take back control or complete the conversation. Never your blocked sites.' },
  agent: { name: 'Agent browser', ask: 'asks for an agent browser', go: 'Start an agent browser', using: 'Agent browser open',
    what: 'A private window with none of your logins.',
    asked: 'A private window on this computer with none of your logins, for the conversation to work in. It closes when you take back control or complete the conversation.' },
};
const NEED_INCOGNITO = 'Switch on Allow in Incognito first, in Chrome’s settings.';
// 0.5.1: given in Pocket's New conversation box, so nothing controls it until that conversation's first message.
const WAITING = { use: 'This tab, waiting', chrome: 'All of Chrome, waiting', agent: 'Agent browser, waiting' };
const heldOf = (a, detail) => (detail?.attach ? Boolean(detail.attach.held) : Boolean(a?.held));

// ---- #live: what Pocket controls now ----

// The last things it did, newest first: when, what, on which site. Never a page's text.
function logList(log) {
  const rows = (log || []).slice(-3).reverse();
  if (!rows.length) return null;
  return el('ul', { class: 'log', 'aria-label': 'What it did last' }, ...rows.map(l => el('li', {},
    el('span', { class: 'at' }, whenOf(l.at)), el('span', { class: 'did', title: l.did }, l.did), l.site && !l.did.includes(l.site) && el('span', { class: 'on', title: l.site }, l.site))));
}
function liveItem({ title, stop, onStop, on = true, session, name, facts = [], log, kids = [] }) {
  const who = name && (S.pocket && session ? link('/#/chat/' + session, '', el('span', { class: 'label', title: name }, name), icon('chevron')) : el('span', { class: 'label' }, name));
  return el('div', { class: 'live-item' },
    el('div', { class: 'block-head' }, el('h2', {}, el('span', { class: 'mark' + (on ? ' on' : ''), 'aria-hidden': 'true' }), el('span', { class: 'label' }, title)), chip(stop, onStop)),
    who && el('p', { class: 'who-line' }, who),
    facts.some(Boolean) && el('p', { class: 'facts' }, facts.filter(Boolean).join(' · ')),
    logList(log), ...kids);
}

function renderLive() {
  const box = $('#live');
  const items = [];
  const paused = Boolean(S.result?.data?.paused);
  for (const a of W.list) {
    const w = THING[a.mode], d = a.detail?.attach, kids = [];
    if (a.mode === 'chrome' && S.tab) {
      const blocked = blockedFor(S.tab.url || '', { pocketBase: S.pocket.base, never: T.never, wide: true });
      if (S.tab.incognito) kids.push(help('This tab is in a private window of yours, which Pocket can’t use.'));
      else if (blocked === 'never') kids.push(help('This tab is one of your blocked sites, so Pocket can’t use it.'));
      else if (blocked === 'own') kids.push(help('This tab is Pocket’s own site, which it can’t use.'));
      else if (!blocked && onSiteList(S.tab.url, W.look)) kids.push(help(LOOK_WORDS));
    }
    const held = heldOf(a, a.detail);
    if (held) kids.unshift(help('Nothing controls it yet. ' + HELD_NOTE));
    if (a.mode === 'agent') kids.push(help('Taking back control closes its window.'));
    items.push(liveItem({ title: held ? WAITING[a.mode] : w.using, stop: STOP, onStop: () => takeBack(a), on: !held, session: a.session, name: held ? 'A new conversation' : a.detail?.conversation?.title || a.conversation || 'A conversation',
      facts: ['Since ' + whenOf(d?.since || a.since), !held && d && actions(d.actions), d?.site && 'now on ' + d.site], log: a.detail?.log, kids }));
  }
  if (T.attach) {
    const d = T.detail?.attach, held = heldOf(T.attach, T.detail);
    items.push(liveItem({ title: held ? WAITING.use : 'Controlling this tab', stop: STOP, onStop: () => takeBack(T.attach), on: !held, session: T.attach.session,
      name: held ? 'A new conversation' : T.detail?.conversation?.title || T.attach.conversation || 'A conversation',
      facts: [T.attach.site, 'since ' + whenOf(d?.since || T.attach.since), !held && d && actions(d.actions)], log: T.detail?.log,
      kids: held ? [help('Nothing controls it yet. ' + HELD_NOTE)] : paused ? [help('Pocket is paused, so the conversation can’t use it until you resume.')] : [] }));
  } else if (T.moved && !T.waiting) {
    const m = T.moved, who = m.conversation || 'The conversation', blocked = blockOf();
    items.push(liveItem({ title: `Stopped: this tab left ${m.site}`, stop: 'Dismiss', onStop: () => takeBack(null), on: false, kids: [
      help(blocked ? `${who} has no control of it here.` : `${who} has no control of it here. Give control on this site too, or dismiss this.`),
      !blocked && el('div', { class: 'acts-row' }, primary(THING.use.go, () => allow('use', { session: m.session, conversation: m.conversation }))) ] }));
  }
  if (W.list.length + (T.attach ? 1 : 0) > 1) items.push(el('div', { class: 'acts-row' }, chip('Take back everything', takeAll)));
  box.hidden = !items.length;
  box.replaceChildren(...items);
}

// ---- #ask: a conversation asking, or the click waiting on Chrome's prompt ----

function renderAsk() {
  const box = $('#ask');
  const kids = [];
  const say = (who, words) => el('h2', { class: 'say' }, b(who || 'A conversation'), ' ' + words);
  const acts = (r, go, text) => el('div', { class: 'acts-row' }, go && primary(text, go), chip('Not now', () => notNow(r.id)));
  const from = r => ({ requestId: r.id, session: r.session, conversation: r.conversation, ...(r.held ? { held: true } : {}) });
  if (T.waiting) {
    const k = T.waiting.kind;
    kids.push(head(k === 'list' ? 'Your tab list' : k === 'copy' ? 'Attach this page' : THING[k].name), (k === 'use' || k === 'copy') && pageLine(),
      el('p', { class: 'line-state', role: 'status' }, T.waiting.site ? `Allow ${T.waiting.site} in Chrome’s prompt…` : 'Allow it in Chrome’s prompt…'));
  } else {
    if (W.ask) {
      const r = W.ask, w = THING[r.kind];
      kids.push(say(r.conversation, w.ask), help(w.asked), r.held && help(HELD_NOTE));
      if (r.kind === 'agent' && !W.incognito) kids.push(help(NEED_INCOGNITO), el('div', { class: 'acts-row' }, chip('Open Chrome’s settings', openChromeSettings), chip('Not now', () => notNow(r.id))));
      else kids.push(acts(r, () => allow(r.kind, from(r)), w.go));
    }
    const r = T.ask && (T.ask.kind === 'list' || T.ask.tabId === S.tab?.id) && !T.attach ? T.ask : null;
    if (r) {
      const site = hostOf(S.tab?.url || ''), blocked = blockOf();
      if (r.kind === 'list') {
        kids.push(say(r.conversation, 'asks to list your open tabs'),
          help('Chrome calls this “Read your browsing history.” Pocket sees your tabs’ titles and sites only while its list of your tabs is open, and keeps none of them.'),
          acts(r, () => allow('list', from(r)), 'Allow'));
      } else if (blocked) {
        kids.push(say(r.conversation, r.kind === 'copy' ? 'asks you to attach this page' : 'asks to control this tab'), pageLine(), help(blocked === 'page' && r.kind === 'copy' ? 'Only web pages can be attached.' : BLOCK_WORDS[blocked]), acts(r));
      } else {
        const copy = r.kind === 'copy';
        kids.push(say(r.conversation, copy ? 'asks you to attach this page' : 'asks to control this tab'), pageLine(),
          help(copy ? `Its text and a screenshot go into the message box in Pocket, unsent.${W.all ? '' : ` Chrome asks you to allow ${site} for the moment it takes.`}`
            : `It can read this page and click in it until you take back control.${W.all ? '' : ` Chrome asks you to allow ${site} next.`}`), !copy && r.held && help(HELD_NOTE),
          acts(r, () => allow(r.kind, from(r)), copy ? 'Attach this page' : THING.use.go));
      }
    }
  }
  box.hidden = !kids.some(Boolean);
  box.replaceChildren(...kids.filter(Boolean));
}

// ---- #for: the conversation; #lend: what it can be given control of ----

// The list to choose the conversation from: Pocket's newest few, by title.
function pickList(chat) {
  // While something is under control or being asked for, one line, so the list does not push it down.
  if (!chat && !P.open && !($('#live').hidden && $('#ask').hidden))
    return [head('No conversation chosen', chip('Choose', openList, { id: 'pick-change', 'aria-label': 'Choose a conversation' }))];
  const kids = [head('Choose a conversation', chat && chip('Cancel', closeList))];
  if (P.list == null) kids.push(el('p', { class: 'line-state', role: 'status' }, 'Getting your conversations…'));
  else if (P.error) kids.push(el('p', { class: 'line-state err', role: 'status' }, P.error), el('div', { class: 'acts-row' }, P.old ? link('/', 'chip', 'Open Pocket') : chip('Try again', openList)));
  else if (!P.list.length) kids.push(help('Pocket has no conversations yet. ', link('/', '', 'Open Pocket'), ' to start one.'));
  else kids.push(el('ul', { class: 'pick', 'aria-label': 'Your newest conversations' }, ...P.list.map(c => el('li', {},
    el('button', { class: 'row', type: 'button', 'aria-current': chat?.session === c.session ? 'true' : null, onclick: () => choose(c) },
      el('span', { class: 'label', title: c.title }, c.title || 'Untitled conversation'), c.running && el('span', { class: 'tag' }, 'Running'))))),
    help('Attach and Give control go to the one you choose. Choosing sends nothing.'));
  return kids;
}

function renderFor() {
  const box = $('#for'), chat = S.chat;
  // Waiting on Chrome's prompt, or the conversation is not known yet: nothing, so nothing jumps.
  const kids = T.waiting || chat === undefined ? [] : P.open || !chat ? pickList(chat)
    : [el('div', { class: 'block-head' }, el('h2', { class: 'lend-h', title: chat.title }, 'For ', b(chat.title)),
      chip('Change', openList, { id: 'pick-change', 'aria-label': 'Change the conversation' }))];
  box.hidden = !kids.length;
  box.replaceChildren(...kids);
}

function renderLend() {
  const box = $('#lend');
  const paused = Boolean(S.result.data.paused), chat = S.chat;
  const kids = [];
  const row = (id, title, desc, btn) => el('div', { class: 'lend-row', id },
    el('div', { class: 'lend-what' }, el('span', { class: 't' }, title), el('span', { class: 'd' }, ...[].concat(desc))), btn);
  if (T.waiting || !chat || P.open) {
    box.hidden = true; box.replaceChildren(); return;
  } else if (paused) {
    kids.push(head('Give control'), help('Pocket is paused. Resume it in Pocket before a conversation can control Chrome.'));
  } else if (chat.noControl) {
    // Its engine has no pocket-chrome: said here, before Chrome is asked for anything.
    kids.push(head('Give control'), help(chat.noControl, ' You can still attach a page to it.'));
  } else {
    const to = { session: chat.session, conversation: chat.title };
    const has = mode => W.list.some(a => a.mode === mode);
    const holds = W.list.some(a => a.session === chat.session) || T.attach?.session === chat.session;
    const rows = [];
    const give = (kind, what) => chip('Give control', () => allow(kind, to), { 'aria-label': `Give control of ${what} to ${chat.title}` });
    // This tab: not while it is under control or stopped (that is in #live), and not while this conversation controls all of Chrome, which covers it.
    if (S.tab && !T.attach && !T.moved && !W.list.some(a => a.mode === 'chrome' && a.session === chat.session)) {
      const site = hostOf(S.tab.url || ''), blocked = blockOf();
      if (blocked === 'page') rows.push(row('lend-tab', THING.use.name, 'Not a web page, so Pocket can’t control it.'));
      else if (blocked === 'own') rows.push(row('lend-tab', THING.use.name, 'Pocket can’t use its own site or its sign-in page.'));
      else if (blocked === 'never') rows.push(row('lend-tab', THING.use.name, ['One of your blocked sites, which you can change in ', optionsLink('Options'), '.']));
      else if (onSiteList(S.tab.url, W.look)) rows.push(row('lend-tab', THING.use.name, `${site} only, and only to read: it is one of your view-only sites.`, give('use', 'this tab')));
      else rows.push(row('lend-tab', THING.use.name, `${site} only. It stops if the tab goes to another site.`, give('use', 'this tab')));
    }
    if (!has('chrome')) {
      // With no blocked sites, say so here: this is where it matters.
      const what = T.never.length ? THING.chrome.what : ['Every tab in your ordinary windows, signed in as you. You have no blocked sites yet: ', optionsLink('add your bank and the like'), '.'];
      rows.push(row('lend-chrome', THING.chrome.name, what, give('chrome', 'all of Chrome')));
    }
    if (!has('agent')) {
      rows.push(W.incognito ? row('lend-agent', THING.agent.name, THING.agent.what, chip('Start', () => allow('agent', to), { 'aria-label': `Start an agent browser for ${chat.title}` }))
        : row('lend-agent', THING.agent.name, THING.agent.what + ' Switch on Allow in Incognito first.', chip('Set up', openChromeSettings, { 'aria-label': 'Set up: open Chrome’s settings for Pocket for Chrome' })));
    }
    if (rows.length) {
      kids.push(el('h2', { class: 'lend-h' }, 'Give control'), ...rows, help(holds ? 'Giving control of something else takes back what this conversation controls now.'
        : 'It lasts until you take back control or complete the conversation.'));
    }
  }
  box.hidden = !kids.length;
  box.replaceChildren(...kids);
}

function renderChrome() {
  const ok = Boolean(S.result?.ok);
  for (const id of ['#live', '#ask', '#for', '#lend']) $(id).hidden = !ok;
  if (!ok) return;
  renderLive(); renderAsk(); renderFor(); renderLend();
  // What the last click said goes under whatever is showing.
  if (T.note && !T.waiting) {
    const box = ['#lend', '#ask', '#for', '#live'].map($).find(n => !n.hidden);
    box?.append(el('p', { class: 'line-state' + (T.note.tone === 'ok' ? ' ok' : ' err'), role: 'status' }, T.note.text));
  }
}

// The worker finishes an allow (or Pocket ends a tab) while the popup is open: show it.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (!(area === 'local' && ATTACH_KEY in changes) && !(area === 'session' && (ASKS_KEY in changes || MOVED_KEY in changes || TAB_NOTE_KEY in changes))) return;
  await lookTab(); renderChrome(); renderSend();
});

// ---- Add a task ----

async function addNote(e) {
  e.preventDefault();
  const state = $('#note-state');
  const note = noteAsTask('', $('#note-text').value);
  if (!note) { say(state, 'err', 'Write the task first.'); return $('#note-text').focus(); }
  $('#note-add').disabled = true;
  say(state, '', 'Adding…');
  const res = await sendToPocket({ kind: 'task', note });
  $('#note-add').disabled = false;
  if (!res.ok) return say(state, 'err', res.message);
  $('#note-text').value = '';
  await saveDraft({ note: '' });
  say(state, 'ok', ...added());
}

// ---- drafts ----

async function saveDraft(patch) {
  const now = (await chrome.storage.session.get(DRAFTS).catch(() => ({})))[DRAFTS] || {};
  await chrome.storage.session.set({ [DRAFTS]: { ...now, ...patch } }).catch(() => {});
}
async function restoreDrafts() {
  const d = (await chrome.storage.session.get(DRAFTS).catch(() => ({})))[DRAFTS] || {};
  if (d.note) $('#note-text').value = d.note;
  if (d.send) { $('#send-note').value = d.send; if (S.page) toggleSend(true); }
}

// ---- load ----

function render() {
  const name = S.result?.ok ? S.result.data.device?.name : S.pocket?.name;
  $('#who').textContent = S.pocket ? name || new URL(S.pocket.base).host : '';
  $('#who').title = S.pocket ? `Connected to ${S.pocket.base}` : '';
  renderStatus();
  renderChrome();
  renderSend();
}

async function load({ quiet = false } = {}) {
  S.pocket = await getPocket();
  if (!S.pocket) { S.result = null; return render(); }
  if (!quiet) {
    const peek = await peekStatus(); // the last read, drawn at once; the fresh one follows
    S.result = peek ? peek.result : undefined;
    render();
  }
  S.result = await fetchStatus({ force: true });
  render();
  if (S.result?.ok) { await lookTab(); renderChrome(); }
  if (S.result?.ok) { await lookChat(); renderChrome(); renderSend(); } // on any tab: all of Chrome and the agent browser need no web page
}

$('#home').addEventListener('click', e => goPocket(e, '/'));
$('#options').addEventListener('click', openOptions);
$('#send-toggle').addEventListener('click', () => toggleSend());
$('#send-form').addEventListener('submit', sendPage);
$('#attach-add').addEventListener('click', () => attachPage());
$('#attach-shot').addEventListener('click', () => attachPage(true));
$('#include').addEventListener('change', e => setInclude(e.target.checked));
$('#note-form').addEventListener('submit', addNote);
$('#send-note').addEventListener('input', e => saveDraft({ send: e.target.value }));
$('#note-text').addEventListener('input', e => saveDraft({ note: e.target.value }));
// Ctrl+Enter sends from either box.
for (const [box, form] of [['#send-note', '#send-form'], ['#note-text', '#note-form']]) {
  $(box).addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $(form).requestSubmit($(form).querySelector('[type=submit]')); } });
}

(async () => {
  [S.tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  S.page = pageOf(S.tab);
  $('#include').checked = await getInclude();
  await load();
  await restoreDrafts();
})();
