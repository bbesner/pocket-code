// The toolbar popup, top to bottom (0.6.0): what is wrong with the connection, or that Pocket is paused; what Pocket
// controls in this Chrome and what a conversation asks for; the conversation Attach and Give control go to (a dropdown:
// the one open in Pocket, or one chosen from Pocket's newest); what it can be given control of (a tab, all of Chrome, an
// agent browser, one button each); Attach this page (a one-time copy into that conversation's message box, or a new
// conversation or task); and Pocket's counts on one line. It is laid out to fit Chrome's 600px popup without scrolling.
// Every link into Pocket, and every start card, opens where Pocket already is (the installed app's window first). The
// popup reads the status fresh each time it opens; the badge follows on its own (background.js draws it from the copy
// this read leaves in session storage).
import { getPocket, getInclude, setInclude, fetchStatus, peekStatus, sendToPocket, attachToConversation, targetConversation, noControlOf, setTarget, recentConversations, olderThan, LIST_SINCE, openInPocket, countsOf, noteAsTask, pageOf, pocketUrl, problemText, call } from './lib/pocket.js';
import { ATTACH_KEY, ASKS_KEY, MOVED_KEY, TAB_NOTE_KEY, BLOCK_WORDS, LOOK_WORDS, HELD_NOTE, ALL, hostOf, sitePattern, blockedFor, onSiteList, attachOfTab, wideAttaches, getNever, getLook, sessionGet } from './lib/tabs.js';
import { capturePage, pageWith, shootTab, missedAfter, missedNote, taskSaid } from './lib/capture.js';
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

// The top of the popup says only what stops it working: not connected, a problem reaching Pocket, or Pocket paused.
// Connected and running, it is empty, and the counts are at the foot (renderCounts).
function renderStatus() {
  const box = $('#status');
  const r = S.result;
  box.className = 'block status';
  box.hidden = false;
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
  const paused = Boolean(r.data.paused);
  box.hidden = !paused;
  box.replaceChildren(...(paused ? [link('/', 'paused-strip', icon('pause'), el('span', { class: 'label' }, 'Pocket is paused'), icon('chevron'))] : []));
}

// ---- In Pocket: the counts, on one line at the foot ----
// Each count is a link to its place in Pocket, and the heading's "Opens Pocket" says a click leaves the popup. All of
// them always show (a zero is dimmed), so the line keeps its shape; Tasks and Inbox only when Pocket has them on.
function renderCounts() {
  const box = $('#counts'), stats = countsOf(S.result);
  box.hidden = !stats;
  if (!stats) return box.replaceChildren();
  box.replaceChildren(
    el('div', { class: 'strip-head' }, el('h2', { id: 'counts-h' }, 'In Pocket'), link('/', 'out', 'Opens Pocket', icon('out'))),
    el('ul', { class: 'stats' }, ...stats.map(s => el('li', {}, Object.assign(link(s.path, 'stat' + (s.n ? '' : ' zero') + (s.strong ? ' strong' : ''),
      el('span', { class: 'n' }, s.strong && el('span', { class: 'mark', 'aria-hidden': 'true' }), String(s.n)), ' ', el('span', { class: 'l' }, s.label)),
      { id: 'count-' + s.key, title: s.hint || '' })))));
}

// ---- Attach this page ----

function renderSend() {
  const b = blockOf();
  const ok = Boolean(S.result?.ok) && b !== 'never' && b !== 'own';
  $('#send').hidden = !ok;
  if (!ok) return;
  const page = S.page, other = !$('#send-form').hidden; // other: the note for a new conversation or task is open instead
  // With something above that needs the room, the block is its heading until it is opened (foldState).
  const fold = foldState(), open = !fold.send || fold.open === 'send' || other;
  $('#send').classList.toggle('folded', !open);
  $('#send-body').hidden = !open;
  $('#send-h').replaceChildren(fold.send && !other ? foldButton('send', 'Attach this page', open) : 'Attach this page');
  if (!open) return;
  // Pocket says null for Tasks when it is off there: then a task is not offered. (An answer without the word offers it.)
  const tasks = S.result.data.tasks !== null;
  $('#include-row').hidden = !page;
  // Under the page: the two things it can start. With no web page, a task alone, which needs none.
  $('#start-line').hidden = other || (!page && !tasks);
  $('#start-lead').textContent = page ? 'Or start with it:' : 'Without a page:';
  $('#start-chat').hidden = !page;
  $('#start-task').hidden = !tasks;
  $('#start-sep').hidden = !page || !tasks;
  if (!page) {
    $('#page-title').textContent = 'This page can’t be attached';
    $('#page-host').textContent = 'Only web pages (http or https) can be attached.';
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
// unknown (the status above says what is wrong). With none, the list to choose from is fetched, so the dropdown opens
// with it; and when there is nothing to choose, or Pocket could not say, it opens by itself to say so.
async function lookChat() {
  S.chat = await targetConversation(S.pocket.base);
  if (S.chat !== null) return;
  await loadList();
  if (P.error || !P.list.length) P.open = true;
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
  ($('#conv-menu .row[aria-current]') || $('#conv-menu .row') || $('#conv-menu :is(a, button)'))?.focus();
}
function closeList({ focus = true } = {}) { P.open = false; renderChrome(); if (focus) $('#conv')?.focus(); }
// Choosing sends nothing to the conversation: it only names where the next Attach or Give control goes.
async function choose(c) {
  const title = String(c.title || 'Untitled conversation');
  await setTarget({ session: c.session, title });
  P.open = false;
  S.chat = { session: c.session, title, ...noControlOf(c) };
  renderChrome(); renderSend();
  $('#conv')?.focus();
  await lookChat(); // the Pocket tab that shows it, when one does
  renderChrome(); renderSend();
}

// The note box under Attach this page, opened by one of its two links: 'start' (a new conversation) or 'task'; null
// closes it. Each has its own button, so the box never asks which was meant.
let sendMode = null;
// What the box needs said is its placeholder, so the box costs the popup no extra line; `help` is the same for a
// screen reader, which the placeholder leaves once something is typed.
const SEND_WORDS = {
  start: { go: 'New conversation', hint: 'Note (optional). Nothing runs until you tap Start in Pocket.', name: 'Note for the new conversation',
    help: 'Opens a start card in Pocket with this page. Nothing runs until you tap Start.' },
  task: { go: 'Add task', hint: 'What needs doing? (optional) The first line becomes the task.', name: 'The task', help: 'The first line becomes the task, and this page goes with it.' },
  note: { go: 'Add task', hint: 'What needs doing? The first line becomes the task.', name: 'The task', help: 'The first line becomes the task, the rest its details.' },
};
function openSend(mode) {
  const from = sendMode;
  sendMode = mode === 'task' || (mode === 'start' && S.page) ? mode : null;
  if (sendMode) F.pick = 'send'; // writing in it: the block is open
  $('#send-form').hidden = !sendMode;
  $('#start-chat').setAttribute('aria-expanded', String(sendMode === 'start'));
  $('#start-task').setAttribute('aria-expanded', String(sendMode === 'task'));
  if (sendMode) {
    const w = SEND_WORDS[sendMode === 'task' && !S.page ? 'note' : sendMode];
    $('#send-go').textContent = w.go;
    $('#send-note').placeholder = w.hint;
    $('#send-note').setAttribute('aria-label', w.name);
    $('#send-help').textContent = w.help;
  }
  if (S.result?.ok) renderChrome(); else renderSend();
  if (sendMode) { $('#send-state').textContent = ''; $('#send-note').focus(); }
  else if (from) $(from === 'task' ? '#start-task' : '#start-chat').focus(); // back to the link that opened it
}

const say = (node, cls, ...kids) => { node.className = 'line-state' + (cls ? ' ' + cls : ''); node.replaceChildren(...kids); };
const added = (res, note = '') => [`${taskSaid(res)}. ${note ? note + ' ' : ''}`, link('/#/tasks', '', 'Open Tasks')];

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
  const kind = sendMode === 'task' ? 'task' : 'start';
  const state = $('#send-state');
  // On a tab that is not a web page a task is its words alone, so it needs some.
  const plain = !S.page ? noteAsTask('', $('#send-note').value) : null;
  if (plain === '') { say(state, 'err', 'Write the task first.'); return $('#send-note').focus(); }
  busy(true);
  if (plain) say(state, '', 'Adding to Pocket…');
  const captured = plain ? { page: null, missed: [] } : await readForSend(state, 'Adding to Pocket…');
  if (!captured) return;
  const res = await sendToPocket(plain ? { kind, note: plain } : { kind, note: $('#send-note').value.trim(), page: captured.page });
  busy(false);
  if (!res.ok) return say(state, 'err', res.message);
  const missed = plain ? [] : missedAfter(captured.missed, captured.page, res);
  await saveDraft({ send: '' });
  if (kind === 'start') {
    // Nothing runs until you tap Start: the card opens where Pocket is open, else beside the page.
    await flashMissed(kind, missed);
    await openInPocket(S.pocket.base, res.url, { beside: S.tab });
    return window.close();
  }
  // To a task already open: what was written went under it (on a page the whole note, else all but the first line).
  const wrote = plain ? plain.includes('\n') : Boolean($('#send-note').value.trim());
  $('#send-note').value = '';
  openSend(null);
  say(state, 'ok', ...added(res, res.data.existing ? (wrote ? 'Your note is on that task.' : '') : missedNote(missed)));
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
    asked: 'It can read, click and type in every tab of your ordinary windows, and open new ones, until you take back control, complete the conversation, or leave it unused. Never your blocked sites.' },
  agent: { name: 'Agent browser', ask: 'asks for an agent browser', go: 'Start an agent browser', using: 'Agent browser open',
    what: 'A private window with none of your logins.',
    asked: 'A private window on this computer with none of your logins, for the conversation to work in. It closes when you take back control, complete the conversation, or leave it unused.' },
};
const NEED_INCOGNITO = 'Switch on Allow in Incognito first, in Chrome’s settings.';
// 0.5.1: given in Pocket's New conversation box, so nothing controls it until that conversation's first message.
const WAITING = { use: 'This tab, waiting', chrome: 'All of Chrome, waiting', agent: 'Agent browser, waiting' };
const heldOf = (a, detail) => (detail?.attach ? Boolean(detail.attach.held) : Boolean(a?.held));

// ---- #live: what Pocket controls now ----

// The last two things it did, newest first: when, what, on which site. Never a page's text.
function logList(log) {
  const rows = (log || []).slice(-2).reverse();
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

// ---- #for: the conversation, a dropdown; #lend: what it can be given control of, one button each ----

// The sessions Pocket says are waiting for the owner, from the status read (their links end in the session).
const waitingSessions = () => new Set((S.result?.data?.waiting || []).map(w => /^\/#\/chat\/([^/?#]+)$/.exec(String(w?.path || ''))?.[1]).filter(Boolean));

// What the dropdown opens: Pocket's newest few by title, the chosen one ticked; or why there is no list.
function pickMenu(chat) {
  const kids = [];
  if (P.list == null) kids.push(el('p', { class: 'line-state', role: 'status' }, 'Getting your conversations…'));
  else if (P.error) kids.push(el('p', { class: 'line-state err', role: 'status' }, P.error), el('div', { class: 'acts-row' }, P.old ? link('/', 'chip', 'Open Pocket') : chip('Try again', openList)));
  else if (!P.list.length) kids.push(help('Pocket has no conversations yet. ', link('/', '', 'Open Pocket'), ' to start one.'));
  else {
    const waits = waitingSessions();
    kids.push(el('ul', { class: 'pick', 'aria-label': 'Your newest conversations' }, ...P.list.map(c => el('li', {},
      el('button', { class: 'row', type: 'button', 'aria-current': chat?.session === c.session ? 'true' : null, onclick: () => choose(c) },
        chat?.session === c.session ? icon('check') : el('span', { class: 'gap', 'aria-hidden': 'true' }),
        el('span', { class: 'label', title: c.title }, c.title || 'Untitled conversation'),
        (c.running || waits.has(c.session)) && el('span', { class: 'tag' }, c.running ? 'Running' : 'Waiting for you'))))),
      el('p', { class: 'foot' }, 'Attach and Give control go to the one you choose. Choosing sends nothing.'));
  }
  return el('div', { class: 'menu', id: 'conv-menu' }, ...kids);
}

function renderFor() {
  const box = $('#for'), chat = S.chat;
  // Waiting on Chrome's prompt, or the conversation is not known yet: nothing, so nothing jumps.
  if (T.waiting || chat === undefined) { box.hidden = true; return box.replaceChildren(); }
  const button = el('button', { class: 'conv' + (chat ? '' : ' none'), id: 'conv', type: 'button', 'aria-expanded': String(P.open), 'aria-controls': 'conv-menu', title: chat?.title,
    onclick: () => (P.open ? closeList() : openList()) },
    chat ? [el('span', { class: 'pre' }, 'For'), ' ', el('span', { class: 'label' }, chat.title)] : el('span', { class: 'label' }, 'Choose a conversation'), icon('down'));
  box.hidden = false;
  // Open, the list lies over what is below it, and a click anywhere else only closes it.
  box.replaceChildren(el('div', { class: 'conv-wrap' }, button, P.open && el('div', { class: 'scrim', onclick: () => closeList() }), P.open && pickMenu(chat)));
}

// The dropdown's keys: Escape closes it (and the popup stays), the arrows walk its rows, and Down on the closed
// button opens it. Escape also puts away a Give control description that is showing.
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (P.open) { e.preventDefault(); return closeList(); }
    const row = $('.ctl-row:not(.quiet)'), on = row?.querySelector('.ctl:hover, .ctl:focus-visible');
    if (on) { e.preventDefault(); row.classList.add('quiet'); quietFor = on; }
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  if (!P.open) { if (e.key === 'ArrowDown' && e.target.id === 'conv') { e.preventDefault(); openList(); } return; }
  const rows = [...document.querySelectorAll('#conv-menu .row')];
  if (!rows.length || !e.target.closest?.('.conv-wrap')) return;
  e.preventDefault();
  const at = rows.indexOf(e.target);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0);
  rows[next].focus();
});

const LASTS = 'It lasts until you take back control, complete the conversation, or leave it unused past the time set in Pocket.';
// Escape put a description away: it stays away until the pointer or the keyboard goes to another button, or leaves.
let quietFor = null;
function unquiet(e) {
  const on = e.type === 'mouseleave' ? null : e.target.closest?.('.ctl');
  if (e.type !== 'mouseleave' && (!on || on === quietFor)) return;
  quietFor = null;
  e.currentTarget.classList.remove('quiet');
}

// ---- folding: what keeps the popup inside Chrome's 600px ----
// Give control and Attach this page both show in full when nothing is above them. With something above that needs the
// room (a conversation asking, or another conversation in control of something), they fold to their headings and one
// is open at a time: Attach this page under another conversation's control, neither under an ask (its own button is the
// point). A heading opens its block and folds the other. `pick` is what the owner opened here: undefined not yet,
// null folded both.
const F = { pick: undefined };
const holdsNow = () => Boolean(S.chat && (W.list.some(a => a.session === S.chat.session) || T.attach?.session === S.chat.session));
function foldState() {
  if (!S.result?.ok || T.waiting) return { lend: false, send: false, open: null };
  const asking = !$('#ask').hidden, under = !$('#live').hidden && Boolean(S.chat) && !holdsNow(); // under: Give control shows, below a banner
  if (!asking && !under) return { lend: false, send: false, open: null };
  return { lend: under, send: true, open: F.pick !== undefined ? F.pick : asking ? null : 'send' };
}
function foldButton(id, title, open) {
  return el('button', { class: 'fold', id: id + '-fold', type: 'button', 'aria-expanded': String(open), 'aria-controls': id === 'send' ? 'send-body' : 'lend-body',
    onclick: () => { F.pick = open ? null : id; renderChrome(); $(`#${id}-fold`)?.focus(); } }, title, icon('down'));
}

function renderLend() {
  const box = $('#lend');
  const paused = Boolean(S.result.data.paused), chat = S.chat;
  const kids = [];
  // What this conversation controls already is in #live, with the way to take it back: a conversation controls one
  // thing at a time, so there is nothing more to give it. Nor while one is asking: its own block has the button.
  const fold = foldState(), open = !fold.lend || fold.open === 'lend';
  const h2 = () => el('h2', {}, fold.lend ? foldButton('lend', 'Give control', open) : 'Give control');
  box.classList.toggle('folded', !open);
  if (T.waiting || !chat || holdsNow() || !$('#ask').hidden) {
    box.hidden = true; box.replaceChildren(); return;
  } else if (!open) {
    kids.push(h2());
  } else if (paused) {
    kids.push(h2(), help('Pocket is paused. Resume it in Pocket before a conversation can control Chrome.'));
  } else if (chat.noControl) {
    // Its engine has no pocket-chrome: said here, before Chrome is asked for anything.
    kids.push(h2(), help(chat.noControl, ' You can still attach a page to it.'));
  } else {
    const to = { session: chat.session, conversation: chat.title };
    const whoOf = a => (heldOf(a, a.detail) ? 'A new conversation' : a.detail?.conversation?.title || a.conversation || 'Another conversation');
    const taken = mode => W.list.find(a => a.mode === mode);
    // One button: what it is, drawn and named; what it means, in the description beside it for a pointer over it, the
    // keyboard on it and a screen reader. `go` missing: it can't be given now, and the description says why.
    const item = (id, glyph, name, what, go, does = 'Click to give control. ' + LASTS) => ({ id, glyph, name, what, go, does });
    const items = [];
    if (S.tab) {
      const site = hostOf(S.tab.url || ''), blocked = blockOf(), name = THING.use.name;
      if (T.attach) items.push(item('lend-tab', 'tab', name, `${heldOf(T.attach, T.detail) ? 'A new conversation' : T.detail?.conversation?.title || T.attach.conversation || 'Another conversation'} controls this tab. Take back control above first.`));
      else if (T.moved) items.push(item('lend-tab', 'tab', name, 'It stopped here, as the block above says. Dismiss that first.'));
      else if (blocked === 'page') items.push(item('lend-tab', 'tab', name, 'Not a web page, so Pocket can’t control it.'));
      else if (blocked === 'own') items.push(item('lend-tab', 'tab', name, 'Pocket can’t use its own site or its sign-in page.'));
      else if (blocked === 'never') items.push(item('lend-tab', 'tab', name, 'One of your blocked sites. You can change those in Options.'));
      else if (onSiteList(S.tab.url, W.look)) items.push(item('lend-tab', 'tab', name, `${site} only, and only to read: it is one of your view-only sites.`, () => allow('use', to)));
      else items.push(item('lend-tab', 'tab', name, `${site} only. It stops if the tab goes to another site.`, () => allow('use', to)));
    }
    const chrome = taken('chrome'), agent = taken('agent');
    items.push(chrome ? item('lend-chrome', 'windows', THING.chrome.name, `${whoOf(chrome)} controls all of Chrome. Take back control above first.`)
      : item('lend-chrome', 'windows', THING.chrome.name, T.never.length ? THING.chrome.what : 'Every tab in your ordinary windows, signed in as you.', () => allow('chrome', to)));
    items.push(agent ? item('lend-agent', 'agent', THING.agent.name, `An agent browser is open for ${whoOf(agent)}. Take back control above first.`)
      : W.incognito ? item('lend-agent', 'agent', THING.agent.name, THING.agent.what, () => allow('agent', to), 'Click to start it. It closes when you take back control, complete the conversation, or leave it unused past the time set in Pocket.')
      : item('lend-agent', 'agent', THING.agent.name, THING.agent.what, openChromeSettings, 'Switch on Allow in Incognito first: click to open Chrome’s settings.'));
    const row = el('div', { class: 'ctl-row', id: 'lend-body', role: 'group', 'aria-label': `Give control to ${chat.title}`, onmouseleave: unquiet, onmouseover: unquiet, onfocusin: unquiet },
      ...items.flatMap((it, i) => [
        el('button', { class: 'ctl', id: it.id, type: 'button', 'aria-describedby': it.id + '-what', 'aria-disabled': it.go ? null : 'true', onclick: it.go || null }, icon(it.glyph), el('span', { class: 'n' }, it.name)),
        // The description a screen reader is given leaves out the name, which the button has already said.
        el('div', { class: 'tip', id: it.id + '-tip', role: 'tooltip', style: `--at:${((i + 0.5) / items.length * 100).toFixed(2)}%` },
          el('b', {}, it.name), el('span', { id: it.id + '-what' }, el('span', {}, it.what), it.go && ' ', it.go && el('span', { class: 'do' }, it.does))),
      ]));
    kids.push(h2(), row);
    // With no blocked sites, say so here, where it matters, with the way to add them: a description can't hold a link.
    // (What the last click said goes in its place, when it said something.)
    if (!T.never.length && !chrome && !T.note) kids.push(el('p', { class: 'help', id: 'lend-unblocked' }, 'No blocked sites yet: ', optionsLink('add your bank and the like'), '.'));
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
    const box = ['#lend', '#ask', '#for', '#live'].map($).find(n => !n.hidden && !n.classList.contains('folded'));
    box?.append(el('p', { class: 'line-state' + (T.note.tone === 'ok' ? ' ok' : ' err'), role: 'status' }, T.note.text));
  }
  renderSend(); // it folds with what is above it
  fitOverlays();
}

// The open list and the Give control descriptions lie over what is below them, and Chrome sizes the popup to the page:
// where the page under them is short (a blocked site has no Attach block), it is kept tall enough to hold them, so the
// popup does not change size when one shows.
function fitOverlays() {
  fitHeight();
  let need = 0;
  const row = $('#lend .ctl-row'), menu = $('#conv-menu');
  if (row) {
    row.classList.add('measure');
    const tallest = Math.max(0, ...[...row.querySelectorAll('.tip')].map(t => t.offsetHeight));
    row.classList.remove('measure');
    need = row.getBoundingClientRect().bottom + window.scrollY + 7 + tallest + 6;
  }
  if (menu) need = Math.max(need, menu.getBoundingClientRect().bottom + window.scrollY + 6);
  document.body.style.minHeight = need ? Math.ceil(need) + 'px' : '';
}

// Chrome shows 600px of a popup and scrolls the rest. Every state is laid out to fit; when one still runs taller (a long
// message under an open note box, Attach this page opened by hand while a conversation asks), what matters least here
// gives way, in this order: the line about blocked sites, Pocket's counts, what the conversation in control last did.
const ROOM = 600;
function fitHeight() {
  const b = document.body;
  const tall = () => Math.max(0, ...[...b.children].filter(x => x.getClientRects().length).map(x => x.getBoundingClientRect().bottom + window.scrollY));
  delete b.dataset.tight;
  for (const step of ['1', '2', '3']) {
    if (tall() <= ROOM) return;
    b.dataset.tight = step;
  }
}
// A line of text that arrives between renders (what an attach or a task said) can tip a state over: measure again, one
// frame later so the popup is not resized while Chrome is still reporting its size.
let fitting = 0;
new ResizeObserver(() => { cancelAnimationFrame(fitting); fitting = requestAnimationFrame(fitHeight); }).observe(document.body);

// The worker finishes an allow (or Pocket ends a tab) while the popup is open: show it.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (!(area === 'local' && ATTACH_KEY in changes) && !(area === 'session' && (ASKS_KEY in changes || MOVED_KEY in changes || TAB_NOTE_KEY in changes))) return;
  await lookTab(); renderChrome(); renderSend();
});

// ---- drafts ----

async function saveDraft(patch) {
  const now = (await chrome.storage.session.get(DRAFTS).catch(() => ({})))[DRAFTS] || {};
  await chrome.storage.session.set({ [DRAFTS]: { ...now, ...patch } }).catch(() => {});
}
async function restoreDrafts() {
  const d = (await chrome.storage.session.get(DRAFTS).catch(() => ({})))[DRAFTS] || {};
  // What was being typed comes back in the box it was typed in: a new conversation's note, or a task.
  if (d.send && S.result?.ok) { $('#send-note').value = d.send; openSend(d.mode === 'task' ? 'task' : 'start'); }
}

// ---- load ----

function render() {
  const name = S.result?.ok ? S.result.data.device?.name : S.pocket?.name;
  $('#who').textContent = S.pocket ? name || new URL(S.pocket.base).host : '';
  $('#who').title = S.pocket ? `Connected to ${S.pocket.base}` : '';
  renderStatus();
  renderChrome();
  renderSend();
  renderCounts();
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
$('#start-chat').addEventListener('click', () => openSend('start'));
$('#start-task').addEventListener('click', () => openSend('task'));
$('#send-cancel').addEventListener('click', () => openSend(null));
$('#send-form').addEventListener('submit', sendPage);
$('#attach-add').addEventListener('click', () => attachPage());
$('#attach-shot').addEventListener('click', () => attachPage(true));
$('#include').addEventListener('change', e => setInclude(e.target.checked));
$('#send-note').addEventListener('input', e => saveDraft({ send: e.target.value, mode: sendMode }));
// Ctrl+Enter sends from the box.
$('#send-note').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#send-form').requestSubmit($('#send-go')); } });

(async () => {
  [S.tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  S.page = pageOf(S.tab);
  $('#include').checked = await getInclude();
  await load();
  await restoreDrafts();
})();
