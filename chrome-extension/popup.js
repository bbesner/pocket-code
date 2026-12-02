// The toolbar popup: Pocket's status; what Pocket is using in this Chrome, what a conversation asks for and what can be
// lent to the one open in Pocket (0.3.0 a tab, 0.4.0 all of Chrome and the agent browser); Send this page (or add it to
// the conversation open in Pocket); and a quick note that becomes a task. Every link into Pocket, and every start card, opens where Pocket already is (the installed
// app's window first). The popup reads the status fresh each time it opens; the badge follows on its own
// (background.js draws it from the copy this read leaves in session storage).
import { getPocket, getInclude, setInclude, fetchStatus, peekStatus, sendToPocket, attachToConversation, conversationTitle, openInPocket, openConversation, statusModel, noteAsTask, pageOf, pocketUrl, problemText, call } from './lib/pocket.js';
import { ATTACH_KEY, ASKS_KEY, MOVED_KEY, TAB_NOTE_KEY, BLOCK_WORDS, LOOK_WORDS, ALL, hostOf, sitePattern, blockedFor, onSiteList, attachOfTab, wideAttaches, getNever, getLook, sessionGet } from './lib/tabs.js';
import { capturePage, missedAfter, missedNote } from './lib/capture.js';
import { el, icon } from './lib/dom.js';

const $ = sel => document.querySelector(sel);
const DRAFTS = 'pocketDrafts'; // what you typed, kept in session storage (memory only) while the popup is closed
// chat: the conversation open in Pocket, { tabId, windowId, session, title }; null when none; undefined not looked yet.
const S = { pocket: null, tab: null, page: null, result: undefined, chat: undefined };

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
      text: 'Pair this browser with your Pocket Code to see what is waiting and send pages to it.',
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
      unpaired: 'Its pairing was removed in Pocket, or the token was replaced. Pair it again in Pocket, then paste the new token in Options.',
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

// ---- Send this page ----

function renderSend() {
  const b = blockOf();
  const ok = Boolean(S.result?.ok) && b !== 'never' && b !== 'own';
  $('#send').hidden = !ok;
  $('#note').hidden = !S.result?.ok;
  if (!ok) return;
  const page = S.page;
  $('#send-toggle').hidden = !page;
  $('#include-row').hidden = !page;
  if (!page) {
    $('#page-title').textContent = 'This page cannot be sent';
    $('#page-host').textContent = 'Only web pages (http or https) can be sent to Pocket.';
    $('#send-form').hidden = true;
    $('#attach').hidden = $('#attach-none').hidden = true;
    return;
  }
  $('#page-title').textContent = page.title || page.url;
  $('#page-title').title = page.title || '';
  $('#page-host').textContent = new URL(page.url).host;
  // Not looked yet: neither, so nothing jumps when the answer comes.
  $('#attach').hidden = !S.chat;
  $('#attach-none').hidden = S.chat !== null;
  if (S.chat) { $('#attach-title').textContent = S.chat.title; $('#attach-title').title = S.chat.title; }
}

// The conversation open in Pocket, and its title from Pocket. Pocket not knowing it (404) is the same as none open;
// any other trouble shows neither (the status above says what is wrong).
async function lookChat() {
  const open = await openConversation(S.pocket.base);
  if (!open) return (S.chat = null);
  const res = await conversationTitle(open.session);
  if (res.ok) return (S.chat = { ...open, title: String(res.data.title || 'Untitled conversation') });
  S.chat = res.reason === 'no_conversation' ? null : undefined;
}

function toggleSend(open = $('#send-form').hidden) {
  $('#send-form').hidden = !open;
  $('#send-toggle').setAttribute('aria-expanded', String(open));
  $('#send-toggle').textContent = open ? 'Cancel' : 'Send';
  if (open) { $('#send-state').textContent = ''; $('#send-note').focus(); }
}

const say = (node, cls, ...kids) => { node.className = 'line-state' + (cls ? ' ' + cls : ''); node.replaceChildren(...kids); };
const added = (note = '') => [`Added to your Pocket tasks. ${note ? note + ' ' : ''}`, link('/#/tasks', '', 'Open Tasks')];

// Everything in Send this page waits while a send is out, the checkbox included.
const busy = on => $('#send').querySelectorAll('button, input').forEach(c => (c.disabled = on));

// The page, read for sending: its text and screenshot when the checkbox is ticked. `then` is what the line says
// once the reading is done.
async function readForSend(state, then) {
  const include = $('#include').checked;
  say(state, '', include ? 'Reading the page…' : then);
  const captured = await capturePage(S.tab, { include, page: { title: S.page.title, url: S.page.url } });
  if (include) say(state, '', then);
  return captured;
}

// The popup closes as Pocket comes forward, so what did not go is said on the badge.
const flashMissed = (kind, missed) => (missed.length ? chrome.runtime.sendMessage({ type: 'flash', kind, missed }).catch(() => {}) : null);

async function sendPage(e) {
  e.preventDefault();
  const kind = e.submitter?.value === 'task' ? 'task' : 'start';
  const state = $('#send-state');
  busy(true);
  const captured = await readForSend(state, 'Sending to Pocket…');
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

// ---- Add to open conversation ----
// The page goes into that conversation's message box in Pocket, as files; you press send there. The Pocket tab is
// brought forward as it is (its address is not touched).
async function attachPage() {
  const chat = S.chat, state = $('#send-state');
  if (!chat) return;
  busy(true);
  const captured = await readForSend(state, 'Adding…');
  const res = await attachToConversation(chat.session, captured.page);
  busy(false);
  if (!res.ok) return say(state, 'err', res.message);
  await flashMissed('attach', missedAfter(captured.missed, captured.page, res));
  try {
    await chrome.tabs.update(chat.tabId, { active: true });
    await chrome.windows.update(chat.windowId, { focused: true }).catch(() => {});
  } catch {
    // The tab was closed meanwhile: the page is in the conversation all the same.
    await openInPocket(S.pocket.base, res.url);
  }
  window.close();
}


// ---- Lending Chrome: a tab (0.3.0), all of Chrome and the agent browser (0.4.0) ----
// Three blocks, in the order the owner needs them:
//   #live  what Pocket is using now (all of Chrome, an agent browser, this tab), each with the way to end it and the last
//          things it did there. A lent tab that left its site ("Stopped") sits here too.
//   #ask   a conversation asking for something, and the click that is waiting on Chrome's prompt.
//   #lend  what can be lent to the conversation open in Pocket: this tab, all of Chrome, an agent browser.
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
      T.note = { text: kind === 'list' ? 'Not allowed. Pocket still can’t list your tabs.' : 'Not allowed in Chrome, so nothing was lent.', tone: 'err' };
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
// Take back one thing (a lent tab, all of Chrome, an agent browser), a tab that stopped, or everything.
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

// What the popup calls the three things that can be lent. `go` is also what Pocket tells the owner to click here.
const THING = {
  use: { name: 'This tab', go: 'Let it use this tab' },
  chrome: { name: 'All of Chrome', ask: 'asks to use all of Chrome', go: 'Let it use all of Chrome', using: 'Using all of Chrome', stop: 'Take it back',
    what: 'Every tab in your ordinary windows, signed in as you. Never your block list.',
    asked: 'It can read, click and type in every tab of your ordinary windows, and open new ones, until you take it back or complete the conversation. Never your block list.' },
  agent: { name: 'An agent browser', ask: 'asks for an agent browser', go: 'Start an agent browser', using: 'Agent browser open', stop: 'Close it',
    what: 'A private window with none of your logins.',
    asked: 'A private window on this computer with none of your logins, for the conversation to work in. It closes when you take it back or complete the conversation.' },
};
const NEED_INCOGNITO = 'Switch on Allow in Incognito first, in Chrome’s settings.';

// ---- #live: what Pocket is using now ----

// The last things it did, newest first: when, what, on which site. Never a page's text.
function logList(log) {
  const rows = (log || []).slice(-3).reverse();
  if (!rows.length) return null;
  return el('ul', { class: 'log', 'aria-label': 'What it did last' }, ...rows.map(l => el('li', {},
    el('span', { class: 'at' }, whenOf(l.at)), el('span', { class: 'did', title: l.did }, l.did), l.site && !l.did.includes(l.site) && el('span', { class: 'on', title: l.site }, l.site))));
}
function liveItem({ title, stop, onStop, on = true, session, name, facts = [], log, kids = [] }) {
  const who = name && (S.pocket && session ? link('/#/chat/' + encodeURIComponent(session), '', el('span', { class: 'label', title: name }, name), icon('chevron')) : el('span', { class: 'label' }, name));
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
      else if (blocked === 'never') kids.push(help('This tab is on your block list, so Pocket can’t use it.'));
      else if (blocked === 'own') kids.push(help('This tab is Pocket’s own site, which it can’t use.'));
      else if (!blocked && onSiteList(S.tab.url, W.look)) kids.push(help(LOOK_WORDS));
    }
    items.push(liveItem({ title: w.using, stop: w.stop, onStop: () => takeBack(a), session: a.session, name: a.detail?.conversation?.title || a.conversation || 'A conversation',
      facts: ['Since ' + whenOf(d?.since || a.since), d && actions(d.actions), d?.site && 'now on ' + d.site], log: a.detail?.log, kids }));
  }
  if (T.attach) {
    const d = T.detail?.attach;
    items.push(liveItem({ title: 'Using this tab', stop: 'Take it back', onStop: () => takeBack(T.attach), session: T.attach.session,
      name: T.detail?.conversation?.title || T.attach.conversation || 'A conversation',
      facts: [T.attach.site, 'since ' + whenOf(d?.since || T.attach.since), d && actions(d.actions)], log: T.detail?.log,
      kids: paused ? [help('Pocket is paused, so the conversation can’t use it until you resume.')] : [] }));
  } else if (T.moved && !T.waiting) {
    const m = T.moved, who = m.conversation || 'The conversation', blocked = blockOf();
    items.push(liveItem({ title: `Stopped: this tab left ${m.site}`, stop: 'Take it back', onStop: () => takeBack(null), on: false, kids: [
      help(blocked ? `${who} can’t use it here.` : `${who} can’t use it here. Let it use this site too, or take it back.`),
      !blocked && el('div', { class: 'acts-row' }, primary(THING.use.go, () => allow('use', { session: m.session, conversation: m.conversation }))) ] }));
  }
  if (W.list.length + (T.attach ? 1 : 0) > 1) items.push(el('div', { class: 'acts-row' }, chip('Take everything back', takeAll)));
  box.hidden = !items.length;
  box.replaceChildren(...items);
}

// ---- #ask: a conversation asking, or the click waiting on Chrome's prompt ----

function renderAsk() {
  const box = $('#ask');
  const kids = [];
  const say = (who, words) => el('h2', { class: 'say' }, b(who || 'A conversation'), ' ' + words);
  const acts = (r, go, text) => el('div', { class: 'acts-row' }, go && primary(text, go), chip('Not now', () => notNow(r.id)));
  const from = r => ({ requestId: r.id, session: r.session, conversation: r.conversation });
  if (T.waiting) {
    const k = T.waiting.kind;
    kids.push(head(k === 'list' ? 'Your tab list' : k === 'copy' ? 'A copy of this page' : THING[k].name), (k === 'use' || k === 'copy') && pageLine(),
      el('p', { class: 'line-state', role: 'status' }, T.waiting.site ? `Allow ${T.waiting.site} in Chrome’s prompt…` : 'Allow it in Chrome’s prompt…'));
  } else {
    if (W.ask) {
      const r = W.ask, w = THING[r.kind];
      kids.push(say(r.conversation, w.ask), help(w.asked));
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
        kids.push(say(r.conversation, 'asks for this tab'), pageLine(), help(BLOCK_WORDS[blocked]), acts(r));
      } else {
        const copy = r.kind === 'copy';
        kids.push(say(r.conversation, copy ? 'asks for a copy of this page' : 'asks to use this tab'), pageLine(),
          help(copy ? `Its text and a screenshot go into the message box in Pocket, unsent.${W.all ? '' : ` Chrome asks you to allow ${site} for the moment it takes.`}`
            : `It can read this page and click in it until you take it back.${W.all ? '' : ` Chrome asks you to allow ${site} next.`}`),
          acts(r, () => allow(r.kind, from(r)), copy ? 'Attach a copy' : THING.use.go));
      }
    }
  }
  box.hidden = !kids.some(Boolean);
  box.replaceChildren(...kids.filter(Boolean));
}

// ---- #lend: what can be lent to the conversation open in Pocket ----

function renderLend() {
  const box = $('#lend');
  const paused = Boolean(S.result.data.paused), chat = S.chat;
  const kids = [];
  const row = (id, title, desc, btn) => el('div', { class: 'lend-row', id },
    el('div', { class: 'lend-what' }, el('span', { class: 't' }, title), el('span', { class: 'd' }, ...[].concat(desc))), btn);
  if (T.waiting) {
    box.hidden = true; return;
  } else if (paused) {
    kids.push(head('Lend Chrome'), help('Pocket is paused. Resume it in Pocket before a conversation can use Chrome.'));
  } else if (chat === null) {
    // Said only when nothing else is: an ask or something in use needs no hint about lending more.
    if ($('#live').hidden && $('#ask').hidden) kids.push(head('Lend Chrome'), help('Open a conversation in Pocket to lend it this tab, all of Chrome or an agent browser.'));
  } else if (chat) {
    const to = { session: chat.session, conversation: chat.title };
    const has = mode => W.list.some(a => a.mode === mode);
    const holds = W.list.some(a => a.session === chat.session) || T.attach?.session === chat.session;
    const rows = [];
    // This tab: not while it is lent or stopped (that is in #live), and not while this conversation has all of Chrome, which covers it.
    if (S.tab && !T.attach && !T.moved && !W.list.some(a => a.mode === 'chrome' && a.session === chat.session)) {
      const site = hostOf(S.tab.url || ''), blocked = blockOf();
      const go = () => chip('Lend', () => allow('use', to), { 'aria-label': `Lend this tab to ${chat.title}` });
      if (blocked === 'page') rows.push(row('lend-tab', THING.use.name, 'Not a web page, so it can’t be lent.'));
      else if (blocked === 'own') rows.push(row('lend-tab', THING.use.name, 'Pocket can’t use its own site or its sign-in page.'));
      else if (blocked === 'never') rows.push(row('lend-tab', THING.use.name, ['On your block list, which you can change in ', optionsLink('Options'), '.']));
      else if (onSiteList(S.tab.url, W.look)) rows.push(row('lend-tab', THING.use.name, `${site} only, and only to read: it is on your look-only list.`, go()));
      else rows.push(row('lend-tab', THING.use.name, `${site} only. It stops if the tab goes to another site.`, go()));
    }
    if (!has('chrome')) rows.push(row('lend-chrome', THING.chrome.name, THING.chrome.what, chip('Lend', () => allow('chrome', to), { 'aria-label': `Lend all of Chrome to ${chat.title}` })));
    if (!has('agent')) {
      rows.push(W.incognito ? row('lend-agent', THING.agent.name, THING.agent.what, chip('Start', () => allow('agent', to), { 'aria-label': `Start an agent browser for ${chat.title}` }))
        : row('lend-agent', THING.agent.name, THING.agent.what + ' Switch on Allow in Incognito first.', chip('Set up', openChromeSettings, { 'aria-label': 'Set up: open Chrome’s settings for Pocket for Chrome' })));
    }
    if (rows.length) {
      kids.push(el('h2', { class: 'lend-h', title: chat.title }, 'Lend to ', b(chat.title)), ...rows,
        help(holds ? 'Lending something else takes back what this conversation has now.'
          : 'Lent until you take it back or complete the conversation.'));
    }
  }
  box.hidden = !kids.length;
  box.replaceChildren(...kids);
}

function renderChrome() {
  const ok = Boolean(S.result?.ok);
  for (const id of ['#live', '#ask', '#lend']) $(id).hidden = !ok;
  if (!ok) return;
  renderLive(); renderAsk(); renderLend();
  // What the last click said goes under whatever is showing.
  if (T.note && !T.waiting) {
    const box = ['#lend', '#ask', '#live'].map($).find(n => !n.hidden);
    box?.append(el('p', { class: 'line-state' + (T.note.tone === 'ok' ? ' ok' : ' err'), role: 'status' }, T.note.text));
  }
}

// The worker finishes an allow (or Pocket ends a tab) while the popup is open: show it.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (!(area === 'local' && ATTACH_KEY in changes) && !(area === 'session' && (ASKS_KEY in changes || MOVED_KEY in changes || TAB_NOTE_KEY in changes))) return;
  await lookTab(); renderChrome();
});

// ---- Quick note ----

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
  $('#who').title = S.pocket ? `Paired with ${S.pocket.base}` : '';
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
$('#attach-add').addEventListener('click', attachPage);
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
