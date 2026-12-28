// Pocket for Chrome 0.10.2: Pocket in Gmail.
// Chrome runs this in Gmail (https://mail.google.com) only after the owner turned it on in the extension's Options.
// What it shows:
//   - on a conversation that is in the owner's Pocket Inbox, its status there (New, In Pocket, Working, Done, or Adding
//     while it is on its way): a coloured word, first on the left, in the list and beside an open conversation's
//     subject. A press opens that item in Pocket.
//   - on a conversation that is not there and does not carry the Pocket Inbox label, Add to Pocket Inbox: at the far
//     right of the row's own buttons, and after the labels of an open conversation. The shortcut adds the ticked rows, else the open conversation, else the row the
//     pointer is on.
//   - Stop showing me these, beside Add: the owner picks one of the conversation's senders, and Pocket's inbox watcher
//     makes a Gmail filter so that sender's mail skips the inbox.
// What it reads from Gmail's page: the id of a conversation (an attribute Gmail puts on its row and on its subject) and
// the mailbox address in the tab's title, and whether one of the labels Gmail shows on it is the Pocket Inbox label
// (0.10.2; looked at here, never sent). When the owner presses Stop showing me these, and only then, the addresses of
// that one conversation's senders, to show them the choice. No subject and no text of an email, ever. What it reads goes
// to the extension's worker, which talks to the owner's own Pocket with this browser's token; the token never comes here.
// What it is told: which of this mailbox's conversations are in Pocket and the status word of each. No title or text.
// What it changes on Gmail's page: elements of its own, each a closed box Gmail's page cannot read: one on top of the page
// (the notice and the sender choice), a status in a row's subject line, its buttons at the end of the row's own, and two
// beside an open conversation's subject. It never presses or changes Gmail's own controls. If Gmail's page is not what
// this expects, its elements do not appear and nothing else happens.
(() => {
  'use strict';
  if (window.top !== window) return;
  const HOST_ID = 'pocket-for-chrome-gmail', OPEN_ID = 'pocket-for-chrome-gmail-open', ACT_ID = 'pocket-for-chrome-gmail-actions', ROW_ID = 'pocket-for-chrome-gmail-row';
  const PILL = 'data-pocket-for-chrome-status';
  for (const id of [HOST_ID, OPEN_ID, ACT_ID, ROW_ID]) document.getElementById(id)?.remove(); // an earlier copy's, left when the extension was updated
  for (const n of document.querySelectorAll(`[${PILL}]`)) n.remove();

  const THREAD = '[data-legacy-thread-id],[data-thread-id]';
  const HEX = /^[0-9a-f]{12,20}$/, ENTRY = /^[0-9a-f]{12}$/;
  const ADDRESS = /^[a-z0-9_][a-z0-9._+-]{0,63}@[a-z0-9](?:[a-z0-9.-]{0,180}[a-z0-9])?\.[a-z]{2,24}$/i;
  const MAX = 20, ROW_MAX = 140, ACT_W = 36, SENDERS = 3, SLOW_MS = 60_000, FAST_MS = 8000, FAST_FOR = 5 * 60_000, LOCAL_MS = 10 * 60_000;
  const NAME = 'Add to Pocket Inbox', STOP = 'Stop showing me these';
  // A conversation's status in Pocket: the word shown, and what a screen reader and the tooltip say.
  const STATES = {
    adding: { word: 'Adding', say: 'On its way to your Pocket Inbox' },
    new: { word: 'New', say: 'In your Pocket Inbox, not read there yet' },
    open: { word: 'In Pocket', say: 'In your Pocket Inbox' },
    working: { word: 'Working', say: 'In your Pocket Inbox, with a conversation started on it' },
    done: { word: 'Done', say: 'Finished in Pocket' },
  };
  const pending = new Set();      // conversation ids being sent now
  const local = new Map();        // id -> when this page sent it: shown as Adding until Pocket's own answer has it
  const asked = new Map();        // sender -> the newest result Pocket had for it when this page asked
  let status = { known: false, on: true, label: 'Pocket Inbox', filter: false, filterLabel: 'Pocket Filtered', threads: new Map(), adding: new Set(), muted: [] };
  let dead = false, hovered = null, raf = 0, hideT = 0, toastT = 0, moT = 0, pollT = 0, fastUntil = 0, popFor = null;

  const alive = () => { try { return !dead && Boolean(chrome.runtime?.id) && host.isConnected; } catch { return false; } };

  // ---- reading Gmail's page: conversation ids; a conversation's senders only when Stop showing me these is pressed ----
  const hexOf = perm => { const m = /thread-f:(\d+)$/.exec(perm || ''); try { return m ? BigInt(m[1]).toString(16) : ''; } catch { return ''; } };
  const pick = (node, sel) => (node.matches?.(sel) ? node : node.querySelector?.(sel));
  function idIn(node) {
    let id = pick(node, '[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || '';
    if (!HEX.test(id)) {
      const b = pick(node, '[data-thread-id],[data-thread-perm-id]');
      id = hexOf(b?.getAttribute('data-thread-id') || b?.getAttribute('data-thread-perm-id'));
    }
    return HEX.test(id) ? id : '';
  }
  const shown = el => Boolean(el && el.isConnected && el.getClientRects().length);
  const SUBJECT = 'h2[data-legacy-thread-id],h2[data-thread-perm-id]';
  // A row of the conversation list. (An open conversation sits in a table too: its row holds the subject heading.)
  function listRow(node) {
    const tr = node?.closest?.('tr');
    return tr && tr.querySelector(THREAD) && !tr.querySelector(SUBJECT) ? tr : null;
  }
  function openSubject() {
    for (const h of document.querySelectorAll(SUBJECT)) if (shown(h) && idIn(h)) return h;
    return null;
  }
  function tickedIds() {
    const rows = [...document.querySelectorAll('tr [role="checkbox"][aria-checked="true"]')].map(b => listRow(b)).filter(shown);
    return [...new Set(rows.map(idIn).filter(Boolean))];
  }
  // The mailbox is the last address in the tab's title ("<subject> - <mailbox> - Gmail"): a subject can hold an address too.
  const account = () => { const all = document.title.match(/[^\s@<>"()]+@[^\s@<>"()]+\.[a-z]{2,24}/gi); return all ? all[all.length - 1] : ''; };
  // Gmail names each sender with an `email` attribute. In a row every one is a sender; in an open conversation the senders
  // are in the messages' headings (the people it was sent to are named elsewhere).
  function sendersIn(nodes) {
    const me = account().toLowerCase(), out = [];
    for (const n of nodes) {
      const a = (n.getAttribute('email') || '').trim().toLowerCase();
      if (a.length <= 254 && ADDRESS.test(a) && a !== me && !out.includes(a)) out.push(a);
    }
    return out.slice(0, SENDERS);
  }
  function openSenders(h) {
    for (let n = h.parentElement, i = 0; n && i < 10; n = n.parentElement, i++) {
      const hit = n.querySelectorAll('h3 [email]');
      if (hit.length) return sendersIn(hit);
    }
    return [];
  }

  // 0.10.2: does Gmail show the Pocket Inbox label on this conversation? A Gmail filter can put it on mail as it arrives, or
  // the owner by hand, minutes before the watcher's next check puts the conversation on the list. Only the labels are
  // looked at: in a row they stand before the subject, in an open conversation after it. The name is a label's own text
  // or its name or title. (Below, `status.label` is the name the watcher gave it.)
  function isLabel(n) {
    const own = [...n.childNodes].filter(c => c.nodeType === 3).map(c => c.data).join('').trim();
    return (own === status.label || n.getAttribute('name') === status.label || n.getAttribute('title') === status.label) && shown(n);
  }
  function labelled(subject, box, side) {
    if (!status.label || !subject || !box) return false;
    return [...box.querySelectorAll('*')].some(n => subject.compareDocumentPosition(n) === side && isLabel(n));
  }
  const rowLabelled = row => { const t = subjectIn(row); return labelled(t, t?.closest('td'), Node.DOCUMENT_POSITION_PRECEDING); };
  const openLabelled = h => labelled(h, h.parentElement, Node.DOCUMENT_POSITION_FOLLOWING);

  // ---- colours taken from the page, so the buttons sit in any Gmail theme ----
  function rgbOf(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(color || '');
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  // The colour behind an element: the first painted background going up, laid over white or black when it is see-through.
  function surfaceOf(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgbOf(getComputedStyle(n).backgroundColor);
      if (!c || c.a < 0.05) continue;
      if (c.a >= 0.98) return c;
      const under = lum(c) < 0.4 ? 0 : 255, mix = v => Math.round(v * c.a + under * (1 - c.a));
      return { r: mix(c.r), g: mix(c.g), b: mix(c.b), a: 1 };
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? { r: 31, g: 31, b: 31, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  }
  const css = c => `rgb(${c.r}, ${c.g}, ${c.b})`;
  const darkAt = el => lum(surfaceOf(el)) < 0.4;

  // ---- this script's own elements ----
  // One sheet for every box. .t carries the colours: ink is Gmail's own icon grey; clay is Pocket's accent (Add, and a
  // status that is the owner's to read); blue is work in hand; green is finished. Each status also says its word.
  const SHEET = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .t { --ink: #444746; --clay: #b5502f; --on-clay: #ffffff; --clay-ink: #9a3f22; --blue: #0b57d0; --green: #146c2e; display: contents; }
    .t[data-dark] { --ink: #c4c7c5; --clay: #e58a6a; --on-clay: #1f1f1f; --clay-ink: #f0a184; --blue: #a8c7fa; --green: #6dd58c; }
    button { margin: 0; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
    svg { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

    .pill, .chip { --c: var(--ink); display: inline-flex; align-items: center; border: 0; background: color-mix(in srgb, var(--c) 10%, transparent); color: var(--c); font-weight: 500; letter-spacing: 0.01em; white-space: nowrap; transition: box-shadow 120ms ease-out; }
    .pill { gap: 3px; height: 18px; padding: 0 7px 0 4px; border-radius: 9px; font-size: 11px; line-height: 18px; }
    .pill svg { width: 12px; height: 12px; stroke-width: 2.4; }
    .chip { gap: 6px; height: 28px; padding: 0 12px 0 7px; border-radius: 14px; font-size: 12px; line-height: 1; }
    .chip svg { width: 18px; height: 18px; }
    .chip:focus-visible { outline-offset: 2px; }
    [data-state="open"] { --c: var(--clay-ink); }
    [data-state="working"] { --c: var(--blue); }
    [data-state="done"] { --c: var(--green); }
    [data-state="adding"] { background: transparent; box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 40%, transparent); }
    .pill:hover, .chip:hover { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--c) 55%, transparent); } /* a ring, not a deeper tint: that takes the word under 4.5:1 on Gmail's tinted rows */
    [data-state="new"], [data-state="new"]:hover { background: var(--clay); color: var(--on-clay); }
    [data-state="new"]:hover { filter: brightness(0.94); box-shadow: none; } /* darker, not lighter: white on a lighter clay is under 4.5:1 */

    .do { background: transparent; box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 30%, transparent); }
    .do:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    .do:active { background: color-mix(in srgb, currentColor 14%, transparent); }
    .do.add { --c: var(--clay-ink); }
    .do + .do { margin-left: 8px; }
    [data-busy] svg { opacity: 0.45; }

    .acts { display: flex; align-items: center; }
    .act { display: flex; align-items: center; justify-content: center; width: ${ACT_W}px; height: var(--h, 36px); padding: 0; border: 0; background: transparent; color: var(--ink); }
    .act.add { color: var(--clay-ink); }
    .act .dot { display: flex; align-items: center; justify-content: center; width: var(--dot, 32px); height: var(--dot, 32px); border-radius: 50%; transition: background-color 120ms ease-out; }
    .act:hover .dot { background: color-mix(in srgb, currentColor 12%, transparent); }
    .act:active .dot { background: color-mix(in srgb, currentColor 20%, transparent); }
    .patch { position: fixed; display: none; background: var(--bg); pointer-events: auto; }
    .patch[data-on] { display: flex; }

    .pop { position: fixed; display: none; flex-direction: column; gap: 10px; width: 336px; max-width: calc(100vw - 24px); padding: 16px; border-radius: 8px; background: var(--pop-bg); color: var(--pop-ink); font-size: 13px; line-height: 18px; letter-spacing: 0.01em; box-shadow: 0 4px 8px 3px rgba(0, 0, 0, 0.15), 0 1px 3px rgba(0, 0, 0, 0.3); pointer-events: auto; }
    .pop[data-on] { display: flex; }
    .pop:focus { outline: none; }
    .pop h2 { margin: 0; font-size: 14px; font-weight: 500; line-height: 20px; }
    .pop p { margin: 0; color: var(--pop-dim); }
    .pop .who { display: flex; flex-direction: column; gap: 6px; }
    .pop .pick { min-height: 36px; padding: 8px 14px; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 18px; background: transparent; color: inherit; font-size: 13px; line-height: 18px; text-align: left; overflow-wrap: anywhere; }
    .pop .pick b { font-weight: 500; }
    .pop .pick:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    .pop .foot { display: flex; justify-content: flex-end; }
    .pop .cancel { min-height: 36px; padding: 0 14px; border: 0; border-radius: 18px; background: transparent; color: var(--pop-act); font-size: 13px; font-weight: 500; }
    .pop .cancel:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
    .pop button:focus-visible { outline-offset: 2px; }

    .toast { position: fixed; left: 50%; bottom: 24px; display: flex; align-items: center; min-height: 48px; max-width: min(640px, calc(100vw - 32px)); padding: 6px 6px 6px 16px; border-radius: 4px; background: var(--toast-bg); color: var(--toast-ink); font-size: 14px; line-height: 20px; letter-spacing: 0.01em; box-shadow: 0 3px 5px -1px rgba(0, 0, 0, 0.2), 0 6px 10px rgba(0, 0, 0, 0.14), 0 1px 18px rgba(0, 0, 0, 0.12); opacity: 0; visibility: hidden; transform: translate(-50%, 8px); pointer-events: none; transition: opacity 150ms cubic-bezier(0.2, 0, 0, 1), transform 150ms cubic-bezier(0.2, 0, 0, 1), visibility 0s 150ms; }
    .toast[data-on] { opacity: 1; visibility: visible; transform: translate(-50%, 0); pointer-events: auto; transition-delay: 0s; }
    .toast .text { padding: 8px 10px 8px 0; overflow-wrap: anywhere; }
    .toast button { flex: none; min-height: 36px; padding: 0 12px; border: 0; border-radius: 4px; background: transparent; color: var(--toast-act); font-size: 14px; font-weight: 500; line-height: 20px; }
    .toast button:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
    .toast .x { display: flex; align-items: center; justify-content: center; width: 36px; padding: 0; color: var(--toast-ink); }
    .toast .x svg { width: 18px; height: 18px; }
    @media (prefers-reduced-motion: reduce) { .toast, .act .dot, .pill, .chip { transition: none; } .toast { transform: translate(-50%, 0); } }
  `;
  let sheet = null;
  try { sheet = new CSSStyleSheet(); sheet.replaceSync(SHEET); } catch { sheet = null; }
  const SVG = 'http://www.w3.org/2000/svg';
  function glyph(paths) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }
  const MARK = ['M6 7l6 5-6 5', 'M13.5 17H19'], CHECK = ['M5 12.5l4.5 4.5L19 7.5'], CROSS = ['M7 7l10 10', 'M17 7L7 17']; // Pocket's prompt mark; finished; close
  const EYE_OFF = ['M4 4l16 16', 'M9.9 5.2A9.6 9.6 0 0 1 12 5c5.2 0 8.6 4.2 9.5 7-.4 1.2-1.3 2.7-2.6 4', 'M6.3 7.1C4.3 8.5 3 10.5 2.5 12c.9 2.8 4.3 7 9.5 7 1.6 0 3-.4 4.2-1', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'];
  const make = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; };
  const button = (cls, ...kids) => { const b = make('button', cls, ...kids); b.type = 'button'; return b; };
  // A closed box on an element of this script's, holding one .t (the colours) around what is given.
  function rooted(el, ...kids) {
    const root = el.attachShadow({ mode: 'closed' }), t = make('div', 't', ...kids);
    if (sheet) { try { root.adoptedStyleSheets = [sheet]; } catch { sheet = null; } }
    if (!sheet) { const st = document.createElement('style'); st.textContent = SHEET; root.append(st); }
    root.append(t);
    return t;
  }
  const font = getComputedStyle(document.body).fontFamily || '"Google Sans", Roboto, Helvetica, Arial, sans-serif';
  const quiet = ev => { ev.preventDefault(); ev.stopPropagation(); };
  // Gmail's own keys and row clicks stay out of this script's elements.
  const fence = el => { for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress']) el.addEventListener(type, ev => ev.stopPropagation()); };

  // On top of the page: the notice, the sender choice, and the row buttons where Gmail's row has no place for them.
  const host = make('div');
  host.id = HOST_ID;
  host.style.cssText = `position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483000; pointer-events: none; font-family: ${font};`;
  // The row's two buttons, made twice: once to sit at the end of Gmail's own row buttons, once on top of the page.
  function rowActs() {
    const stop = button('act stop', make('span', 'dot', glyph(EYE_OFF))), add = button('act add', make('span', 'dot', glyph(MARK)));
    stop.title = STOP; stop.setAttribute('aria-label', STOP);
    // The id is read from the row at the press, with its senders: Gmail may have redrawn the row as another conversation.
    stop.addEventListener('click', ev => { quiet(ev); const id = rowNow(); if (id) askStop(id, sendersIn(hovered.row.querySelectorAll('[email]')), stop); });
    add.addEventListener('click', ev => { quiet(ev); const id = rowNow(); if (id) send([id]); });
    return { stop, add, box: make('div', 'acts', stop, add) };
  }
  const patch = rowActs();
  patch.box.className = 'acts patch';
  patch.box.addEventListener('mouseleave', () => hideSoon());
  const toastText = make('span', 'text'), toastOpen = button('act-open', 'Open Pocket'), toastX = button('x', glyph(CROSS));
  toastX.setAttribute('aria-label', 'Close');
  const toastEl = make('div', 'toast', toastText, toastOpen, toastX);
  toastEl.setAttribute('role', 'status');
  const popTitle = make('h2', '', STOP), popText = make('p', ''), popWho = make('div', 'who'), popCancel = button('cancel', 'Cancel');
  const pop = make('div', 'pop', popTitle, popText, popWho, make('div', 'foot', popCancel));
  pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', STOP); pop.tabIndex = -1;
  const topT = rooted(host, patch.box, pop, toastEl);
  fence(patch.box); fence(pop); fence(toastEl);
  document.documentElement.append(host);

  // At the end of the row's own buttons (Archive, Delete, Mark as unread, Snooze): Stop showing me these, then Add.
  // (Gmail's row buttons are a list, so this is a list item; a list item cannot hold a closed box, so a span in it does.)
  const rowHost = make('li'), rowBox = make('span');
  rowHost.id = ROW_ID;
  rowHost.style.cssText = `display: flex; flex: none; align-items: center; margin: 0; padding: 0; list-style: none; font-family: ${font};`;
  rowBox.style.cssText = 'display: flex; align-items: center;';
  rowHost.append(rowBox);
  const inline = rowActs(), rowT = rooted(rowBox, inline.box);
  fence(rowHost);

  // Beside an open conversation's subject: the status first; Add and Stop showing me these after Gmail's labels.
  const openHost = make('span');
  openHost.id = OPEN_ID;
  openHost.style.cssText = 'display: inline-block; margin: 0 8px 0 10px; vertical-align: middle; font-size: 12px; line-height: 1;';
  const openIcon = make('span', ''), openWord = make('span', ''), openChip = button('chip', openIcon, openWord);
  openIcon.style.display = 'contents';
  const openT = rooted(openHost, openChip);
  const actHost = make('span');
  actHost.id = ACT_ID;
  actHost.style.cssText = 'display: inline-block; margin: 0 0 0 10px; vertical-align: middle; font-size: 12px; line-height: 1; white-space: nowrap;';
  const addLabel = make('span', '', NAME), addChip = button('chip do add', glyph(MARK), addLabel), stopChip = button('chip do stop', glyph(EYE_OFF), make('span', '', STOP));
  const actT = rooted(actHost, stopChip, addChip); // the same order as on a row: Add is the last thing on the right
  fence(openHost); fence(actHost);

  // ---- what Pocket says about this mailbox's conversations ----
  function stateOf(id) {
    if (pending.has(id)) return 'sending';
    const t = status.threads.get(id);
    if (t && t.state !== 'done') return t.state;
    if (status.adding.has(id) || local.has(id)) return 'adding';
    return t ? 'done' : '';
  }
  // Add is offered where the conversation is not on the list: never sent, or finished there (adding it again asks again).
  // Not where it carries the label already: the watcher puts it on the list at its next check, so there is nothing to add.
  const canAdd = (s, hasLabel) => status.on && (s === 'sending' || ((s === '' || s === 'done') && !hasLabel()));
  const sayOf = s => `${STATES[s].say}. Open it in Pocket.`;
  const pathOf = id => { const e = status.threads.get(id)?.id; return ENTRY.test(e || '') ? '/#/inbox/' + e : '/#/inbox'; };
  function openInPocket(id) {
    try { chrome.runtime.sendMessage({ type: 'gmailOpen', path: pathOf(id) }).catch(() => {}); } catch { }
  }
  const lastResult = from => status.muted.find(r => r.from === from)?.at || '';
  async function refresh() {
    clearTimeout(pollT);
    if (!alive()) return teardown();
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'gmailStatus', account: account() }); } catch { res = null; }
    if (dead) return;
    const v = res?.ok ? res.value : null;
    if (v && v.known) {
      const threads = new Map();
      for (const [id, t] of Object.entries(v.threads || {})) if (HEX.test(id) && t && Object.hasOwn(STATES, t.state) && t.state !== 'adding') threads.set(id, { state: t.state, id: ENTRY.test(t.id || '') ? t.id : '' });
      status = { known: true, on: v.on === true, label: String(v.label || 'Pocket Inbox').slice(0, 60), filter: v.filter === true, filterLabel: String(v.filterLabel || 'Pocket Filtered').slice(0, 60), threads,
        adding: new Set([].concat(v.adding || []).filter(id => HEX.test(id))), muted: [].concat(v.muted || []).filter(r => r && typeof r.from === 'string' && typeof r.at === 'string') };
      const now = Date.now();
      for (const [id, at] of local) if (now - at > LOCAL_MS || (threads.has(id) && threads.get(id).state !== 'done')) local.delete(id);
      // What the watcher did with a sender this page asked about.
      for (const [from, before] of asked) {
        const r = status.muted.find(x => x.from === from);
        if (!r || r.at === before) continue;
        asked.delete(from);
        if (r.ok) toast({ tone: 'ok', text: `Mail from ${from} now skips your inbox.${r.moved > 0 ? ` ${r.moved} moved to ${status.filterLabel}.` : ''}${r.why ? ' ' + r.why : ''}` });
        else toast({ tone: 'err', text: `Pocket did not stop mail from ${from}. ${r.why || 'Try again.'}` });
      }
    }
    paintAll();
    plan();
  }
  function plan() {
    clearTimeout(pollT);
    if (dead || document.visibilityState !== 'visible') return;
    const fast = Date.now() < fastUntil && (local.size || asked.size || status.adding.size);
    pollT = setTimeout(refresh, fast ? FAST_MS : SLOW_MS);
  }
  const hurry = () => { fastUntil = Date.now() + FAST_FOR; refresh(); };
  const onVisible = () => { if (document.visibilityState === 'visible') refresh(); else clearTimeout(pollT); };

  // ---- the status on a row ----
  const pills = new WeakMap(); // a pill's element -> its parts
  function makePill() {
    const el = make('span');
    el.setAttribute(PILL, '');
    el.style.cssText = `display: inline-flex; flex: none; align-items: center; margin: 0 6px 0 0; vertical-align: middle; font-family: ${font}; font-size: 11px; line-height: 18px; font-weight: 400;`;
    const icon = make('span', ''), word = make('span', ''), btn = button('pill', icon, word);
    icon.style.display = 'contents';
    const t = rooted(el, btn);
    fence(el);
    btn.addEventListener('click', ev => { quiet(ev); const id = el.dataset.thread; if (id) openInPocket(id); });
    pills.set(el, { t, btn, icon, word });
    return el;
  }
  function setStatus(parts, s) {
    if (parts.btn.dataset.state === s) return;
    parts.btn.dataset.state = s;
    parts.icon.replaceChildren(glyph(s === 'done' ? CHECK : MARK));
    parts.word.textContent = STATES[s].word;
    parts.btn.title = sayOf(s); parts.btn.setAttribute('aria-label', `${STATES[s].word}: ${sayOf(s)}`);
  }
  // Whether something in a row can be seen there: it has a box inside the row's, and nothing above it hides or clips it.
  function seenIn(el, row) {
    const box = row.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right <= box.left || r.left >= box.right || r.bottom <= box.top || r.top >= box.bottom) return false;
    for (let n = el; n && n !== row; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (c.display === 'none' || c.visibility === 'hidden' || c.opacity === '0' || c.clipPath !== 'none') return false;
      if (c.clip !== 'auto' && (c.position === 'absolute' || c.position === 'fixed')) return false;
      if (c.overflowX !== 'visible' || c.overflowY !== 'visible') { const b = n.getBoundingClientRect(); if (b.width < 2 || b.height < 2) return false; }
    }
    return true;
  }
  // Gmail writes a row's subject twice, each with the conversation's id: in a summary for screen readers that is kept out
  // of sight, and in the line that shows. The status goes with the one that shows (the one in the row's link, if it
  // cannot be told by looking).
  function subjectIn(row) {
    let best = null, most = -1;
    for (const t of row.querySelectorAll(THREAD)) {
      const n = (seenIn(t, row) ? 2 : 0) + (t.closest('[role="link"]') ? 1 : 0);
      if (n > most) { best = t; most = n; }
    }
    return best;
  }
  // The subject's line in a row: going up from the subject, the first element that holds more than the subject alone.
  function lineOf(t) {
    const cell = t.closest('td') || t.parentElement;
    let n = t;
    while (n.parentElement && n.parentElement !== cell && n.parentElement.childElementCount < 2) n = n.parentElement;
    return n.parentElement || cell;
  }
  // First on the subject's line, before the row's own labels; beside the subject itself if the start of that line is out
  // of sight.
  function putPill(el, row) {
    const t = subjectIn(row);
    if (!t) return false;
    const line = lineOf(t);
    line.insertBefore(el, line.firstElementChild);
    if (shown(row) && !seenIn(el, row)) t.parentElement.insertBefore(el, t);
    return true;
  }
  function paintRows() {
    const kept = new Set();
    if (status.threads.size || status.adding.size || local.size) {
      const rows = new Set();
      for (const t of document.querySelectorAll(THREAD)) {
        const row = listRow(t);
        if (!row || rows.has(row)) continue;
        rows.add(row);
        const id = idIn(row), s = id ? stateOf(id) : '';
        if (!Object.hasOwn(STATES, s)) continue;
        let el = row.querySelector(`[${PILL}]`);
        if (!el) { el = makePill(); if (!putPill(el, row)) continue; }
        const parts = pills.get(el);
        if (!parts) continue;
        if (el.dataset.thread !== id) el.dataset.thread = id;
        setStatus(parts, s);
        parts.t.toggleAttribute('data-dark', darkAt(row));
        kept.add(el);
      }
    }
    for (const el of document.querySelectorAll(`[${PILL}]`)) if (!kept.has(el)) el.remove();
  }

  // ---- the row the pointer is on ----
  function hide() { clearTimeout(hideT); cancelAnimationFrame(raf); hovered = null; patch.box.removeAttribute('data-on'); rowHost.remove(); }
  const hideSoon = () => { clearTimeout(hideT); hideT = setTimeout(() => { if (!popFor) hide(); }, 160); }; // time to travel from the row to the button
  function dress(ui, s, add, stop, h) {
    ui.add.hidden = !add; ui.stop.hidden = !stop;
    ui.add.toggleAttribute('data-busy', s === 'sending');
    const name = s === 'sending' ? 'Adding to Pocket Inbox' : s === 'done' ? 'Add to Pocket Inbox again' : NAME;
    ui.add.title = name; ui.add.setAttribute('aria-label', name);
    ui.box.style.setProperty('--h', h + 'px'); ui.box.style.setProperty('--dot', Math.max(20, Math.min(32, h)) + 'px');
  }
  const widthOf = el => el.getBoundingClientRect().width;
  // Is this element drawn where it is, with nothing over it (a cell that cuts off what no longer fits, say)?
  function onTop(el) {
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) return false;
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return !!at && el.contains(at);
  }
  // Is this element where it should be: wide enough, inside the row, and on top where it is drawn?
  function seen(el, r, want) {
    const b = el.getBoundingClientRect();
    if (b.width < want - 1 || b.height < 16 || b.right > r.right + 2 || b.left < r.left) return false;
    return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
  }
  function place(row) {
    if (!hovered || hovered.row !== row || !row.isConnected) return;
    const r = row.getBoundingClientRect();
    if (r.width < 320 || r.height < 18 || r.height > ROW_MAX) return hide();
    const s = stateOf(hovered.id), add = canAdd(s, () => rowLabelled(row)), stop = status.filter;
    if (!add && !stop) { patch.box.removeAttribute('data-on'); rowHost.remove(); return; }
    const dark = darkAt(row), h = Math.min(36, Math.round(r.height) - 2), want = ACT_W * (Number(add) + Number(stop));
    // Gmail's own row buttons (Archive, Delete, Mark as unread, Snooze): these go at their far right end.
    const bars = [...row.querySelectorAll('[role="toolbar"]')], bar = bars.find(shown) || bars[0] || null;
    if (bar) {
      rowT.toggleAttribute('data-dark', dark);
      dress(inline, s, add, stop, h);
      let fits = true;
      if (rowHost.parentElement !== bar || bar.lastElementChild !== rowHost) {
        rowHost.remove();
        const own = [...bar.children], was = own.map(widthOf), had = own.map(onTop); // Gmail's own buttons must keep their size and stay in view beside these
        bar.append(rowHost);
        fits = own.every((c, i) => widthOf(c) >= was[i] - 1 && (!had[i] || onTop(c)));
      }
      if (fits && seen(rowHost, r, want)) { patch.box.removeAttribute('data-on'); return; }
      rowHost.remove(); // Gmail's row has no room for them there: on top of the page instead
    }
    // On top of the page: left of the row's own buttons when they can be found, else at the row's right end.
    const b = bar && shown(bar) ? bar.getBoundingClientRect() : null;
    const left = Math.max(r.left + 120, Math.round(b && b.left > r.left + r.width / 2 ? b.left - want - 2 : r.right - want - 12));
    topT.toggleAttribute('data-dark', dark);
    dress(patch, s, add, stop, Math.round(r.height) - 2); // a pixel short at the top and bottom: the row's own hover outline stays whole
    patch.box.style.left = left + 'px'; patch.box.style.top = Math.round(r.top) + 1 + 'px'; patch.box.style.setProperty('--bg', css(surfaceOf(row)));
    patch.box.setAttribute('data-on', '');
  }
  // The conversation the row under the pointer shows now ('' when it shows none any more).
  function rowNow() {
    if (!hovered) return '';
    const id = hovered.row.isConnected ? idIn(hovered.row) : '';
    if (!id) { hide(); return ''; }
    if (id !== hovered.id) { hovered.id = id; closePop(); }
    return id;
  }
  function show(row) {
    const id = idIn(row);
    if (!id) return hide();
    clearTimeout(hideT);
    hovered = { row, id };
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => place(row));
  }
  function onOver(ev) {
    if (!alive()) return teardown();
    if (ev.target === host || rowHost.contains(ev.target)) return void clearTimeout(hideT); // on the buttons themselves
    const row = listRow(ev.target);
    if (row) { clearTimeout(hideT); if (!hovered || hovered.row !== row) show(row); } else if (hovered) hideSoon();
  }
  const onOut = ev => { if (!ev.relatedTarget && hovered) hideSoon(); }; // the pointer left the window
  const onMove = () => { closePop(); if (hovered) hide(); };

  // ---- the open conversation ----
  function placeOpen() {
    const h = openSubject();
    if (!h) { openHost.remove(); actHost.remove(); delete openHost.dataset.thread; delete actHost.dataset.thread; return; }
    const id = idIn(h), s = stateOf(id), dark = darkAt(h);
    if (Object.hasOwn(STATES, s)) { // the status, first: straight after the subject, before Gmail's labels
      if (h.nextElementSibling !== openHost) h.after(openHost);
      if (openHost.dataset.thread !== id) openHost.dataset.thread = id;
      if (openChip.dataset.state !== s) {
        openChip.dataset.state = s;
        openIcon.replaceChildren(glyph(s === 'done' ? CHECK : MARK));
        openWord.textContent = s === 'open' ? 'In Pocket' : s === 'adding' ? 'Adding to Pocket' : `In Pocket: ${STATES[s].word}`;
        openChip.title = sayOf(s);
      }
      openT.toggleAttribute('data-dark', dark);
    } else { openHost.remove(); delete openHost.dataset.thread; }
    const add = canAdd(s, () => openLabelled(h)), stop = status.filter, line = h.parentElement;
    if ((add || stop) && line) { // Stop showing me these, then Add: after Gmail's labels, at the end of the subject's line
      if (actHost.parentElement !== line || line.lastElementChild !== actHost) line.append(actHost);
      if (actHost.dataset.thread !== id) actHost.dataset.thread = id;
      addChip.hidden = !add; stopChip.hidden = !stop;
      addChip.toggleAttribute('data-busy', s === 'sending');
      const name = s === 'sending' ? 'Adding to Pocket Inbox' : s === 'done' ? 'Add to Pocket Inbox again' : NAME;
      if (addChip.dataset.name !== name) { addChip.dataset.name = name; addLabel.textContent = name; }
      actT.toggleAttribute('data-dark', dark);
    } else { actHost.remove(); delete actHost.dataset.thread; }
  }
  function paintAll() {
    if (dead) return;
    paintRows(); placeOpen();
    if (hovered) place(hovered.row);
  }
  const watch = new MutationObserver(() => { if (!moT) moT = setTimeout(() => { moT = 0; if (alive()) { paintRows(); placeOpen(); if (hovered && rowNow()) place(hovered.row); } else teardown(); }, 250); });

  // ---- the notice ----
  function hideToast() { clearTimeout(toastT); toastEl.removeAttribute('data-on'); }
  function toast({ tone = 'ok', text = '', path = '' }) {
    clearTimeout(toastT);
    const dark = darkAt(document.body); // the notice is the page's inverse, as Gmail's own is
    toastEl.style.setProperty('--toast-bg', dark ? '#e3e3e3' : '#2f2f2f'); toastEl.style.setProperty('--toast-ink', dark ? '#1f1f1f' : '#f2f2f2');
    toastEl.style.setProperty('--toast-act', dark ? '#9a3f22' : '#efa081');
    toastEl.dataset.tone = tone === 'err' ? 'err' : 'ok';
    toastEl.setAttribute('aria-live', tone === 'err' ? 'assertive' : 'polite');
    toastText.textContent = String(text).slice(0, 400);
    toastOpen.hidden = !path; toastOpen.dataset.path = path || '';
    toastEl.setAttribute('data-on', '');
    toastT = setTimeout(hideToast, tone === 'err' ? 10_000 : 6000);
  }
  const GONE = 'Pocket for Chrome was updated or turned off. Reload this Gmail tab to use Pocket here.';
  // The worker did not answer as expected: say why, and leave the page if the extension is gone.
  function failed(res) {
    let there = false; try { there = Boolean(chrome.runtime?.id); } catch { there = false; }
    toast({ tone: 'err', text: there ? (res?.error ? String(res.error) : 'Pocket for Chrome did not answer. Try again.') : GONE });
    if (!there) teardown({ keepToast: true });
  }

  // ---- Add to Pocket Inbox ----
  async function send(ids) {
    ids = ids.filter(id => HEX.test(id) && !pending.has(id));
    if (!ids.length) return;
    if (!alive()) { toast({ tone: 'err', text: GONE }); return teardown({ keepToast: true }); }
    for (const id of ids) pending.add(id);
    paintAll();
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'gmailSend', threads: ids, account: account() }); } catch { res = null; }
    for (const id of ids) pending.delete(id);
    if (!res?.ok || !res.value) { paintAll(); return failed(res); }
    for (const id of [].concat(res.value.sent || [])) if (HEX.test(id)) local.set(id, Date.now());
    paintAll();
    toast(res.value);
    hurry();
  }
  function sendCurrent() {
    const ticked = tickedIds();
    if (ticked.length > MAX) return toast({ tone: 'err', text: `${ticked.length} conversations are ticked. Add up to ${MAX} at a time.` });
    const open = openSubject();
    const ids = ticked.length ? ticked : open ? [idIn(open)] : hovered ? [hovered.id] : [];
    if (!ids.length) return toast({ tone: 'err', text: 'Open a conversation, tick one or point at one, then add it to your Pocket Inbox.' });
    send(ids);
  }

  // ---- Stop showing me these ----
  function closePop() {
    if (!popFor) return;
    popFor = null;
    pop.removeAttribute('data-on');
    document.removeEventListener('mousedown', onAway, true);
    document.removeEventListener('keydown', onEsc, true);
  }
  const onAway = ev => { if (ev.target !== host) closePop(); };
  const onEsc = ev => { if (ev.key === 'Escape') { quiet(ev); closePop(); } };
  // The owner chooses which sender: nothing is asked of Pocket until they press one.
  function askStop(thread, senders, anchor) {
    closePop();
    if (!HEX.test(thread)) return;
    if (!alive()) { toast({ tone: 'err', text: GONE }); return teardown({ keepToast: true }); }
    if (!senders.length) return toast({ tone: 'err', text: 'Pocket could not read who sent this on Gmail\'s page. Open the email and try from there.' });
    const dark = darkAt(document.body);
    pop.style.setProperty('--pop-bg', dark ? '#2d2f31' : '#ffffff'); pop.style.setProperty('--pop-ink', dark ? '#e3e3e3' : '#1f1f1f');
    pop.style.setProperty('--pop-dim', dark ? '#c4c7c5' : '#444746'); pop.style.setProperty('--pop-act', dark ? '#a8c7fa' : '#0b57d0');
    popText.textContent = `Mail from the sender you choose skips your inbox from now on. It is marked read and kept under the label ${status.filterLabel}, and what is in your inbox from them now moves there too.`;
    popWho.replaceChildren(...senders.map(from => {
      const b = button('pick', 'Stop mail from ', make('b', '', from));
      b.addEventListener('click', ev => { quiet(ev); stopShowing(thread, from); });
      return b;
    }));
    popFor = thread;
    pop.setAttribute('data-on', '');
    const a = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const left = Math.max(12, Math.min(Math.round(a.right - w), window.innerWidth - w - 12));
    const top = a.bottom + 6 + h > window.innerHeight - 12 ? Math.max(12, Math.round(a.top - h - 6)) : Math.round(a.bottom + 6);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    document.addEventListener('mousedown', onAway, true);
    document.addEventListener('keydown', onEsc, true);
    pop.focus({ preventScroll: true }); // on the box, not on a sender: a key still held from opening it chooses nothing
  }
  async function stopShowing(thread, from) {
    closePop();
    if (!alive()) { toast({ tone: 'err', text: GONE }); return teardown({ keepToast: true }); }
    asked.set(from, lastResult(from));
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'gmailMute', thread, from, account: account() }); } catch { res = null; }
    if (!res?.ok || !res.value) { asked.delete(from); return failed(res); }
    if (res.value.tone === 'err') asked.delete(from);
    toast(res.value);
    hurry();
  }

  openChip.addEventListener('click', ev => { quiet(ev); const id = openHost.dataset.thread; if (id) openInPocket(id); });
  // The open conversation is read at the press, its id and its senders from the same heading.
  addChip.addEventListener('click', ev => { quiet(ev); const h = openSubject(), id = h ? idIn(h) : ''; if (id) send([id]); });
  stopChip.addEventListener('click', ev => { quiet(ev); const h = openSubject(), id = h ? idIn(h) : ''; if (id) askStop(id, openSenders(h), stopChip); });
  popCancel.addEventListener('click', ev => { quiet(ev); closePop(); });
  toastX.addEventListener('click', ev => { quiet(ev); hideToast(); });
  toastOpen.addEventListener('click', ev => {
    quiet(ev);
    try { chrome.runtime.sendMessage({ type: 'gmailOpen', path: toastOpen.dataset.path || '' }).catch(() => {}); } catch { }
    hideToast();
  });
  toastEl.addEventListener('mouseenter', () => clearTimeout(toastT));
  toastEl.addEventListener('mouseleave', () => { clearTimeout(toastT); toastT = setTimeout(hideToast, 3000); });

  // From the worker: the shortcut was pressed in this tab, or the owner turned this off in Options.
  const onMessage = (msg, sender, reply) => {
    if (sender?.id !== chrome.runtime.id || (msg?.type !== 'pocketGmailSend' && msg?.type !== 'pocketGmailOff')) return false;
    reply({ ok: true });
    if (msg.type === 'pocketGmailOff') teardown();
    else if (alive()) sendCurrent();
    return false;
  };

  function teardown({ keepToast = false } = {}) {
    if (dead) return;
    dead = true;
    closePop();
    hide();
    clearTimeout(moT); clearTimeout(pollT);
    watch.disconnect();
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('mouseout', onOut, true);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove, true);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { }
    openHost.remove(); actHost.remove(); rowHost.remove();
    for (const el of document.querySelectorAll(`[${PILL}]`)) el.remove();
    if (keepToast) setTimeout(() => host.remove(), 10_500); else host.remove();
  }

  document.addEventListener('mouseover', onOver, { capture: true, passive: true });
  document.addEventListener('mouseout', onOut, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('scroll', onMove, { capture: true, passive: true });
  window.addEventListener('resize', onMove, { capture: true, passive: true });
  chrome.runtime.onMessage.addListener(onMessage);
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-legacy-thread-id', 'data-thread-id', 'data-thread-perm-id'] }); // rows come and go, and Gmail reuses a row for another conversation
  placeOpen();
  refresh();
})();
