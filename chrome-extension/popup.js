// The toolbar popup: Pocket's status, Send this page (or add it to the conversation open in Pocket), and a quick note
// that becomes a task. Every link into Pocket, and every start card, opens where Pocket already is (the installed
// app's window first). The popup reads the status fresh each time it opens; the badge follows on its own
// (background.js draws it from the copy this read leaves in session storage).
import { getPocket, getInclude, setInclude, fetchStatus, peekStatus, sendToPocket, attachToConversation, conversationTitle, openInPocket, openConversation, statusModel, noteAsTask, pageOf, pocketUrl, problemText } from './lib/pocket.js';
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
  const ok = Boolean(S.result?.ok);
  $('#send').hidden = !ok;
  $('#note').hidden = !ok;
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
  if (S.result?.ok && S.page) { await lookChat(); renderSend(); }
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
