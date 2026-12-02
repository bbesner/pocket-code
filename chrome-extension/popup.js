// The toolbar popup: Pocket's status, (0.3.0) lending this tab to a conversation, Send this page (or add it to the
// conversation open in Pocket), and a quick note that becomes a task. Every link into Pocket, and every start card, opens where Pocket already is (the installed
// app's window first). The popup reads the status fresh each time it opens; the badge follows on its own
// (background.js draws it from the copy this read leaves in session storage).
import { getPocket, getInclude, setInclude, fetchStatus, peekStatus, sendToPocket, attachToConversation, conversationTitle, openInPocket, openConversation, statusModel, noteAsTask, pageOf, pocketUrl, problemText, call } from './lib/pocket.js';
import { ATTACH_KEY, ASKS_KEY, MOVED_KEY, TAB_NOTE_KEY, BLOCK_WORDS, hostOf, sitePattern, blockedFor, attachOfTab, getNever, sessionGet } from './lib/tabs.js';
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


// ---- This tab (0.3.0): lend it to a conversation in Pocket ----
// Its states, as approved in the mock: a conversation asking for this tab (or a copy, or the tab list), the offer for the
// conversation open in Pocket, waiting on Chrome's prompt, in use, stopped (the tab left its site), never-touch, Pocket's
// own site, paused, and no conversation open. Allowing asks Chrome for this tab's site (or for `tabs`) as the very first
// thing the click does; Chrome may close this popup while its prompt shows, so the worker is told first and finishes it.
const T = { attach: null, detail: null, ask: null, moved: null, note: null, never: [], waiting: false };

async function lookTab() {
  const id = S.tab?.id;
  T.attach = Number.isInteger(id) ? await attachOfTab(id) : null;
  const asks = Object.values(await sessionGet(ASKS_KEY)).sort((a, b) => b.at - a.at);
  T.ask = asks.find(r => r.tabId === id) || asks.find(r => r.kind === 'list') || null;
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
  const ids = asks.filter(r => r.tabId === id || r.markTab === id).map(r => r.id);
  if (ids.length) chrome.runtime.sendMessage({ type: 'popupOpened', requestIds: ids }).catch(() => {});
}

const blockOf = () => (S.tab && S.pocket ? blockedFor(S.tab.url, { pocketBase: S.pocket.base, never: T.never }) : 'page');

function allow(kind, extra = {}) {
  const token = crypto.randomUUID();
  const pattern = kind === 'list' ? '' : sitePattern(S.tab.url);
  const allowing = { kind, token, tabId: kind === 'list' ? null : S.tab.id, site: kind === 'list' ? '' : hostOf(S.tab.url), pattern, ...extra };
  const noted = chrome.runtime.sendMessage({ type: 'allowing', allowing }).catch(() => {});
  // The first thing the click does: Chrome drops the click's permission to ask after an await.
  const asked = kind === 'list' ? chrome.permissions.request({ permissions: ['tabs'] }) : chrome.permissions.request({ origins: [pattern] });
  T.waiting = { kind, site: allowing.site };
  renderTab();
  asked.then(async ok => {
    await noted;
    if (!ok) {
      await chrome.runtime.sendMessage({ type: 'declined', requestId: extra.requestId || null }).catch(() => {});
      T.waiting = false; await lookTab();
      T.note = { text: kind === 'list' ? 'Not allowed. Pocket still can’t list your tabs.' : 'Not allowed in Chrome, so nothing was lent.', tone: 'err' };
      return renderTab();
    }
    await chrome.runtime.sendMessage({ type: 'allowed', token }).catch(() => {});
    T.waiting = false; await lookTab(); renderTab();
  }, async err => {
    T.waiting = false; T.note = { text: 'Chrome could not ask: ' + (err?.message || err), tone: 'err' }; renderTab();
  });
}

async function notNow(requestId) {
  await chrome.runtime.sendMessage({ type: 'declined', requestId }).catch(() => {});
  await lookTab(); renderTab();
}
async function takeBack() {
  if (T.attach) await chrome.runtime.sendMessage({ type: 'takeBack', attachId: T.attach.id }).catch(() => {});
  if (T.moved) await chrome.runtime.sendMessage({ type: 'clearMoved', tabId: S.tab.id }).catch(() => {});
  await lookTab(); renderTab();
}

const whenOf = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const pageLine = () => el('p', { class: 'page-line' }, el('span', { class: 't', title: S.tab?.title || '' }, S.tab?.title || S.page?.url || ''), el('span', { class: 'h' }, hostOf(S.tab?.url || '')));
const head = (title, ...acts) => el('div', { class: 'block-head' }, el('h2', {}, title), ...acts);
const help = (...kids) => el('p', { class: 'help' }, ...kids);
const b = text => el('b', {}, text);

function renderTab() {
  const box = $('#tab');
  const ok = Boolean(S.result?.ok);
  box.hidden = !ok || !S.tab;
  if (box.hidden) return;
  const site = hostOf(S.tab.url || ''), blocked = blockOf(), paused = Boolean(S.result.data.paused);
  const kids = [];
  const primary = (text, onclick) => el('button', { class: 'primary', type: 'button', onclick, disabled: T.waiting ? true : null }, text);
  const chip = (text, onclick) => el('button', { class: 'chip', type: 'button', onclick }, text);
  if (T.waiting) {
    kids.push(head(T.waiting.kind === 'list' ? 'Your tab list' : 'Use this tab'), ...(T.waiting.kind === 'list' ? [] : [pageLine()]),
      el('div', { class: 'acts-row' }, primary(T.waiting.kind === 'copy' ? 'Attach a copy' : T.waiting.kind === 'list' ? 'Allow' : 'Let it use this tab'),
        el('span', { class: 'line-state' }, T.waiting.kind === 'list' ? 'Allow it in Chrome’s prompt…' : `Allow ${T.waiting.site} in Chrome’s prompt…`)));
  } else if (T.attach) {
    const d = T.detail?.attach, conv = T.detail?.conversation;
    const title = conv?.title || T.attach.conversation || 'A conversation';
    kids.push(head('Pocket is using this tab', chip('Take it back', takeBack)),
      el('p', { class: 'who-line' }, el('span', { class: 'mark on', 'aria-hidden': 'true' }),
        S.pocket ? link('/#/chat/' + encodeURIComponent(T.attach.session), '', title) : el('span', {}, title)),
      el('p', { class: 'facts' }, [T.attach.site, 'since ' + whenOf(d?.since || T.attach.since), d ? `${d.actions} action${d.actions === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')));
    if (d?.last) kids.push(el('p', { class: 'last' }, 'Last: ' + d.last));
    if (paused) kids.push(help('Pocket is paused, so the conversation can’t use it until you resume.'));
  } else if (T.ask && (T.ask.kind === 'list' || T.ask.tabId === S.tab.id)) {
    const r = T.ask, who = r.conversation || 'A conversation';
    if (r.kind === 'list') {
      kids.push(head(`${who} asks to list your open tabs`),
        help('Chrome calls this “Read your browsing history.” Pocket sees your tabs’ titles and sites only while its Chrome tabs list is open, and keeps none of them.'),
        el('div', { class: 'acts-row' }, primary('Allow', () => allow('list', { requestId: r.id, session: r.session, conversation: r.conversation })), chip('Not now', () => notNow(r.id))));
    } else if (blocked) {
      kids.push(head(`${who} asks for this tab`), pageLine(), help(BLOCK_WORDS[blocked]), el('div', { class: 'acts-row' }, chip('Not now', () => notNow(r.id))));
    } else {
      const copy = r.kind === 'copy';
      kids.push(head(copy ? `${who} asks for a copy of this page` : `${who} asks to use this tab`), pageLine(),
        help(copy ? `Its text and a screenshot go into the message box in Pocket, unsent. Chrome asks you to allow ${site} for the moment it takes.`
          : `It can read this page and click in it until you take it back. Chrome asks you to allow ${site} next.`),
        el('div', { class: 'acts-row' }, primary(copy ? 'Attach a copy' : 'Let it use this tab', () => allow(r.kind, { requestId: r.id, session: r.session, conversation: r.conversation })), chip('Not now', () => notNow(r.id))));
    }
  } else if (T.moved) {
    const m = T.moved, who = m.conversation || 'The conversation';
    kids.push(head('Stopped', chip('Take it back', takeBack)), pageLine());
    if (blocked) kids.push(help(`This tab left ${m.site}, so ${who} can’t use it here.`));
    else kids.push(help(`This tab left ${m.site}, so ${who} can’t use it here. Let it use this site too, or take it back.`),
      el('div', { class: 'acts-row' }, primary('Let it use this tab', () => allow('use', { session: m.session, conversation: m.conversation }))));
  } else if (blocked === 'page') {
    box.hidden = true; return;
  } else if (blocked === 'own') {
    kids.push(head('Use this tab'), help(BLOCK_WORDS.own));
  } else if (blocked === 'never') {
    kids.push(head('Use this tab'), pageLine(), help(`Pocket can’t use this tab. ${site} is on your never-touch list, which you can change in `, el('a', { href: '#', onclick: e => { e.preventDefault(); openOptions(); } }, 'Options'), '.'));
  } else if (paused) {
    kids.push(head('Use this tab'), pageLine(), help('Pocket is paused. Resume it in Pocket before a conversation can use a tab.'));
  } else if (S.chat) {
    kids.push(head('Use this tab'), pageLine(),
      help('Lets ', b(S.chat.title), `, the conversation open in Pocket, read this page and click in it until you take it back. Chrome asks you to allow ${site} first.`),
      el('div', { class: 'acts-row' }, primary('Let it use this tab', () => allow('use', { session: S.chat.session, conversation: S.chat.title }))));
  } else if (S.chat === null) {
    kids.push(head('Use this tab'), pageLine(), help('Open a conversation in Pocket to let it use this tab.'));
  } else {
    box.hidden = true; return;
  }
  if (T.note && !T.waiting) kids.push(el('p', { class: 'line-state' + (T.note.tone === 'ok' ? ' ok' : ' err'), role: 'status' }, T.note.text));
  box.replaceChildren(...kids);
}

// The worker finishes an allow (or Pocket ends a tab) while the popup is open: show it.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (!(area === 'local' && ATTACH_KEY in changes) && !(area === 'session' && (ASKS_KEY in changes || MOVED_KEY in changes || TAB_NOTE_KEY in changes))) return;
  await lookTab(); renderTab();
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
  renderTab();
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
  if (S.result?.ok) { await lookTab(); renderTab(); }
  if (S.result?.ok && S.page) { await lookChat(); renderTab(); renderSend(); }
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
